import { FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import remarkGfm from "remark-gfm";
import ConfirmDelete, { TrashIcon } from "./ConfirmDelete";
import ChatDirectives from "./ChatDirectives";
import "highlight.js/styles/github-dark.css";

type Model = { name: string; capabilities?: string[] };
type Stats = { promptTokens?: number; outputTokens?: number; seconds: number; tokensPerSecond?: number };
type Message = { id: string; role: "user" | "assistant"; content: string; thinking?: string; createdAt: string; model?: string; stats?: Stats; stopped?: boolean; error?: string };
type Summary = { content: string; coversUntil: string; messageCount: number };
type Conversation = { id: string; title: string; model: string; preset: string; think: boolean; numCtx: number; messages: Message[]; summary?: Summary; usage: { tokens: number; limit: number }; streaming?: boolean };
type ConversationInfo = { id: string; title: string; model: string; preset: string; updatedAt: string; messageCount: number };
type LegacyRun = { id: string; createdAt: string; input: { prompt: string; model: string }; textOutput?: string; status: string; error?: string };
type Streaming = { content: string; thinking: string };
export type StoryDraft = { prompt: string; negativePrompt?: string; scenes: Array<{ action: string; seconds: number }> };

const PREFERRED_MODEL = "qwen3:8b";

/**
 * Extrai o roteiro de um bloco de código (```roteiro, ```json ou sem linguagem) cujo JSON tenha
 * `prompt` e `scenes`, e o valida no formato aceito pela aba Vídeo. Modelos nem sempre respeitam
 * a etiqueta pedida, por isso o conteúdo decide, não o nome do bloco.
 */
function parseStory(content: string): StoryDraft | undefined {
  for (const match of content.matchAll(/```(?:roteiro|json)?[^\S\n]*\n([\s\S]*?)```/g)) {
    try {
      const data = JSON.parse(match[1]!) as Partial<StoryDraft>;
      const scenes = (Array.isArray(data.scenes) ? data.scenes : []).filter((scene) => typeof scene?.action === "string" && scene.action.trim().length >= 3)
        .map((scene) => ({ action: scene.action.trim().slice(0, 2_000), seconds: Math.min(3, Math.max(1, Math.round(Number(scene.seconds) || 2))) }));
      if (typeof data.prompt !== "string" || data.prompt.trim().length < 3 || !scenes.length) continue;
      return { prompt: data.prompt.trim(), negativePrompt: typeof data.negativePrompt === "string" ? data.negativePrompt : undefined, scenes: scenes.slice(0, 20) };
    } catch { /* bloco que não é JSON de roteiro */ }
  }
  return undefined;
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = () => { void navigator.clipboard.writeText(ref.current?.innerText ?? "").then(() => { setCopied(true); setTimeout(() => setCopied(false), 1_500); }); };
  return <div className="code-block"><button type="button" className="copy" onClick={copy}>{copied ? "Copiado" : "Copiar"}</button><pre ref={ref}>{children}</pre></div>;
}

function Markdown({ text }: { text: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { ignoreMissing: true }]]} components={{ pre: CodeBlock, a: (props) => <a {...props} target="_blank" rel="noreferrer" /> }}>{text}</ReactMarkdown></div>;
}

export default function Chat({ models, hidden, onSendToStoryboard }: { models: Model[]; hidden: boolean; onSendToStoryboard: (draft: StoryDraft) => void }) {
  const textModels = useMemo(() => models.filter((model) => !model.capabilities?.includes("vision")), [models]);
  const defaultModel = textModels.find((model) => model.name === PREFERRED_MODEL)?.name ?? textModels[0]?.name ?? "";
  const [list, setList] = useState<ConversationInfo[]>([]);
  const [legacyRuns, setLegacyRuns] = useState<LegacyRun[]>([]);
  const [legacy, setLegacy] = useState<LegacyRun>();
  const [deleteTarget, setDeleteTarget] = useState<{ kind: "conversation" | "legacy"; id: string; label: string }>();
  const [showDirectives, setShowDirectives] = useState(false);
  const [presets, setPresets] = useState<Record<string, string>>({ general: "Assistente geral" });
  const [conversation, setConversation] = useState<Conversation>();
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState<Streaming>();
  const [status, setStatus] = useState<string>();
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<string>();
  const [settings, setSettings] = useState({ model: defaultModel, preset: "general", think: false });
  const abort = useRef<AbortController>(undefined);
  const bottom = useRef<HTMLDivElement>(null);
  const thinkingCapable = (name: string) => Boolean(models.find((model) => model.name === name)?.capabilities?.includes("thinking"));

  useEffect(() => { setSettings((current) => current.model ? current : { ...current, model: defaultModel }); }, [defaultModel]);
  const loadList = useCallback(async () => {
    const response = await fetch("/api/chats");
    if (!response.ok) return;
    const data = await response.json() as { conversations: ConversationInfo[]; presets: Record<string, string> };
    setList(data.conversations); setPresets(data.presets);
  }, []);
  useEffect(() => { void loadList(); }, [loadList]);
  useEffect(() => { void fetch("/api/runs?kind=text").then(async (response) => { if (response.ok) setLegacyRuns(await response.json() as LegacyRun[]); }).catch(() => undefined); }, []);
  useEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [conversation?.messages.length, streaming?.content.length, streaming?.thinking.length]);

  async function open(id: string) {
    if (streaming) return;
    const response = await fetch(`/api/chats/${id}`);
    if (response.ok) { const data = await response.json() as Conversation; setLegacy(undefined); setConversation(data); setSettings({ model: data.model, preset: data.preset, think: data.think }); setError(undefined); setEditing(undefined); }
  }

  async function create(): Promise<Conversation | undefined> {
    if (!settings.model) { setError("Nenhum modelo de texto instalado no Ollama."); return undefined; }
    const response = await fetch("/api/chats", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(settings) });
    const data = await response.json() as Conversation & { error?: string };
    if (!response.ok) { setError(data.error ?? "Falha ao criar a conversa."); return undefined; }
    setLegacy(undefined); setConversation(data); await loadList(); return data;
  }

  async function updateSettings(patch: Partial<typeof settings>) {
    const next = { ...settings, ...patch };
    setSettings(next);
    if (!conversation) return;
    const response = await fetch(`/api/chats/${conversation.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(patch) });
    if (response.ok) { setConversation(await response.json() as Conversation); await loadList(); }
  }

  /** Envia e consome o stream SSE: raciocínio e texto chegam em pedaços até o evento `done`. */
  async function stream(body: { content?: string; editFrom?: string; regenerate?: boolean }) {
    const target = conversation ?? await create();
    if (!target) return;
    setError(undefined); setStatus(undefined); setEditing(undefined);
    const controller = new AbortController(); abort.current = controller;
    setStreaming({ content: "", thinking: "" });
    try {
      const response = await fetch(`/api/chats/${target.id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
      if (!response.ok || !response.body) { const data = await response.json().catch(() => ({})) as { error?: string; message?: string }; throw new Error(data.message ?? data.error ?? "Falha ao enviar."); }
      if (body.content) setDraft("");
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          if (!block.startsWith("data: ")) continue;
          const event = JSON.parse(block.slice(6)) as { type: string; text?: string; error?: string; conversation?: Conversation };
          if (event.conversation) setConversation(event.conversation);
          if (event.type === "status") setStatus(event.text);
          if (event.type === "start") setStatus(undefined);
          if (event.type === "thinking") setStreaming((current) => ({ content: current?.content ?? "", thinking: (current?.thinking ?? "") + event.text }));
          if (event.type === "content") setStreaming((current) => ({ thinking: current?.thinking ?? "", content: (current?.content ?? "") + event.text }));
          if (event.type === "error") setError(event.error);
        }
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Falha inesperada.");
    } finally {
      setStreaming(undefined); setStatus(undefined); abort.current = undefined;
      // Após interromper, o servidor grava a resposta parcial: recarrega a conversa.
      const refreshed = await fetch(`/api/chats/${target.id}`).then((response) => response.ok ? response.json() as Promise<Conversation> : undefined).catch(() => undefined);
      if (refreshed) setConversation(refreshed);
      await loadList();
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const content = draft.trim();
    if (!content || streaming) return;
    void stream(editing ? { content, editFrom: editing } : { content });
  }
  function onKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
    if (event.key === "Escape" && editing) { setEditing(undefined); setDraft(""); }
  }
  async function rename() {
    if (!conversation) return;
    const title = window.prompt("Novo nome da conversa:", conversation.title)?.trim();
    if (!title) return;
    await fetch(`/api/chats/${conversation.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ title }) });
    await open(conversation.id); await loadList();
  }
  async function removeConversation(id: string) {
    const response = await fetch(`/api/chats/${id}`, { method: "DELETE" });
    if (!response.ok) throw new Error(((await response.json()) as { error?: string }).error ?? "Falha ao excluir.");
    if (conversation?.id === id) setConversation(undefined);
    setDeleteTarget(undefined); await loadList();
  }
  function startNew() { if (streaming) return; setLegacy(undefined); setConversation(undefined); setDraft(""); setError(undefined); setEditing(undefined); }

  async function removeLegacy(id: string) {
    const response = await fetch(`/api/runs/${id}`, { method: "DELETE" });
    if (!response.ok) throw new Error("Não foi possível excluir esta interação.");
    setLegacyRuns((current) => current.filter((run) => run.id !== id)); if (legacy?.id === id) setLegacy(undefined);
    setDeleteTarget(undefined);
  }

  const usage = conversation?.usage;
  const usagePercent = usage ? Math.min(100, Math.round(usage.tokens / usage.limit * 100)) : 0;
  const lastAssistant = conversation?.messages.at(-1)?.role === "assistant";
  const preset = conversation?.preset ?? settings.preset;

  return <section className="panel chat">
    <aside className="chat-list">
      <button type="button" className="primary" onClick={startNew} disabled={Boolean(streaming)}>+ Nova conversa</button>
      <h3 className="chat-legacy-title">Histórico de conversas</h3>
      <ul>{list.map((item) => <li key={item.id} className={`chat-row ${item.id === conversation?.id ? "selected" : ""}`}><button type="button" className="chat-select" onClick={() => void open(item.id)} disabled={Boolean(streaming)}><strong>{hidden ? "Conversa oculta" : item.title}</strong><small>{presets[item.preset] ?? item.preset} · {item.messageCount} msg · {new Date(item.updatedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</small></button><button type="button" className="delete-icon" aria-label="Excluir conversa" title="Excluir conversa" onClick={() => setDeleteTarget({ kind: "conversation", id: item.id, label: hidden ? "Esta conversa" : item.title })} disabled={Boolean(streaming)}><TrashIcon /></button></li>)}</ul>
      {legacyRuns.length > 0 && <><h3 className="chat-legacy-title">Interações antigas</h3><ul>{legacyRuns.map((run) => <li key={run.id} className={`chat-row ${run.id === legacy?.id ? "selected" : ""}`}><button type="button" className="chat-select" onClick={() => { if (!streaming) { setConversation(undefined); setLegacy(run); setError(undefined); } }} disabled={Boolean(streaming)}><strong>{hidden ? "Interação oculta" : run.input.prompt}</strong><small>{new Date(run.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</small></button><button type="button" className="delete-icon" aria-label="Excluir interação antiga" title="Excluir interação antiga" onClick={() => setDeleteTarget({ kind: "legacy", id: run.id, label: hidden ? "Esta interação" : run.input.prompt.slice(0, 100) })} disabled={Boolean(streaming)}><TrashIcon /></button></li>)}</ul></>}
      {!list.length && !legacyRuns.length && <p className="muted">Suas conversas aparecem aqui e ficam salvas neste computador.</p>}
    </aside>
    <div className="chat-main">
      <header className="chat-header">
        <div className="chat-title"><h2>{legacy ? "Interação antiga" : conversation ? (hidden ? "Conversa oculta" : conversation.title) : "Nova conversa"}</h2>{conversation && <span><button type="button" className="link" onClick={() => void rename()}>Renomear</button></span>}</div>
        {!legacy && <div className="chat-settings">
          <label>Modelo<select value={settings.model} onChange={(e) => void updateSettings({ model: e.target.value })} disabled={Boolean(streaming)}>{textModels.map((model) => <option key={model.name} value={model.name}>{model.name}</option>)}</select></label>
          <label>Perfil<select value={settings.preset} onChange={(e) => void updateSettings({ preset: e.target.value })} disabled={Boolean(streaming)}>{Object.entries(presets).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <button type="button" className="secondary manage-directives" onClick={() => setShowDirectives(true)} disabled={Boolean(streaming)}>Diretrizes gerais</button>
          {thinkingCapable(settings.model) && <label className="toggle"><input type="checkbox" checked={settings.think} onChange={(e) => void updateSettings({ think: e.target.checked })} disabled={Boolean(streaming)} />Pensar antes de responder</label>}
        </div>}
        {usage && <div className="context-meter" title={`${usage.tokens.toLocaleString("pt-BR")} de ${usage.limit.toLocaleString("pt-BR")} tokens (estimativa)`}><span style={{ width: `${usagePercent}%` }} className={usagePercent > 75 ? "high" : ""} /><small>Contexto {usagePercent}% · {usage.tokens.toLocaleString("pt-BR")} / {usage.limit.toLocaleString("pt-BR")} tokens{conversation?.summary ? ` · ${conversation.summary.messageCount} mensagens antigas resumidas` : ""}</small></div>}
      </header>
      <div className="messages" aria-live="polite">
        {hidden ? <p className="notice">Conversa oculta. Clique em “Mostrar resultado” para visualizar.</p> : <>
          {legacy ? <><article className="bubble user"><p className="user-text">{legacy.input.prompt}</p></article><article className="bubble assistant">{legacy.textOutput ? <Markdown text={legacy.textOutput} /> : <p className="muted">{legacy.error ?? `Execução ${legacy.status}.`}</p>}<footer><small>{legacy.input.model} · registro anterior ao chat por conversas</small></footer></article></> : !conversation?.messages.length && !streaming && <div className="chat-empty"><h3>{presets[preset] ?? "Assistente"}</h3><p>Converse para tirar dúvidas, planejar um roteiro ou gerar código. Tudo roda localmente{settings.model ? ` com ${settings.model}` : ""}.</p></div>}
          {conversation?.summary && <details className="summary-note"><summary>{conversation.summary.messageCount} mensagens antigas foram resumidas para caber no contexto</summary><Markdown text={conversation.summary.content} /></details>}
          {conversation?.messages.map((message, index) => {
            const story = message.role === "assistant" ? parseStory(message.content) : undefined;
            const isLast = index === conversation.messages.length - 1;
            return <article key={message.id} className={`bubble ${message.role} ${editing === message.id ? "editing" : ""}`}>
              {message.thinking && <details className="thinking"><summary>Raciocínio</summary><p>{message.thinking}</p></details>}
              {message.role === "user" ? <p className="user-text">{message.content}</p> : <Markdown text={message.content} />}
              {message.error && <p className="error">{message.error}</p>}
              <footer>
                {message.role === "assistant" && <small>{message.model}{message.stats?.tokensPerSecond ? ` · ${message.stats.tokensPerSecond} tokens/s` : ""}{message.stats ? ` · ${message.stats.seconds} s` : ""}{message.stopped ? " · interrompida" : ""}</small>}
                {message.role === "user" && !streaming && <button type="button" className="link" onClick={() => { setEditing(message.id); setDraft(message.content); }}>Editar</button>}
                {message.role === "assistant" && <button type="button" className="link" onClick={() => void navigator.clipboard.writeText(message.content)}>Copiar</button>}
                {message.role === "assistant" && isLast && !streaming && <button type="button" className="link" onClick={() => void stream({ regenerate: true })}>Gerar outra resposta</button>}
                {story && <button type="button" className="secondary" onClick={() => onSendToStoryboard(story)}>Enviar para o Roteiro ({story.scenes.length} cenas · {story.scenes.reduce((sum, scene) => sum + scene.seconds, 0)} s)</button>}
              </footer>
            </article>;
          })}
          {streaming && <article className="bubble assistant streaming">
            {streaming.thinking && <details className="thinking" open={!streaming.content}><summary>Raciocinando…</summary><p>{streaming.thinking}</p></details>}
            {streaming.content ? <Markdown text={streaming.content} /> : !streaming.thinking && <p className="muted">{status ?? "Carregando o modelo e lendo a conversa…"}</p>}
          </article>}
          {!streaming && conversation && !lastAssistant && conversation.messages.length > 0 && <p className="muted">Sem resposta para a última mensagem. <button type="button" className="link" onClick={() => void stream({ regenerate: true })}>Responder agora</button></p>}
        </>}
        <div ref={bottom} />
      </div>
      {error && <p className="error chat-error">{error}</p>}
      {!legacy && <form className="chat-composer" onSubmit={submit}>
        {editing && <p className="muted">Editando uma mensagem: as respostas seguintes serão descartadas. <button type="button" className="link" onClick={() => { setEditing(undefined); setDraft(""); }}>Cancelar (Esc)</button></p>}
        <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} rows={3} maxLength={32_000} placeholder="Escreva sua mensagem. Enter envia, Shift+Enter quebra a linha." aria-label="Mensagem" />
        <div className="composer-bar">{streaming ? <button type="button" className="danger" onClick={() => abort.current?.abort()}>Parar resposta</button> : <button className="primary" disabled={!draft.trim() || !settings.model}>{editing ? "Reenviar editada" : "Enviar"}</button>}<small>{draft.length.toLocaleString("pt-BR")} caracteres</small></div>
      </form>}
    </div>
    {deleteTarget && <ConfirmDelete label={deleteTarget.label} onCancel={() => setDeleteTarget(undefined)} onConfirm={() => deleteTarget.kind === "conversation" ? removeConversation(deleteTarget.id) : removeLegacy(deleteTarget.id)} />}
    {showDirectives && <ChatDirectives onClose={() => setShowDirectives(false)} />}
  </section>;
}
