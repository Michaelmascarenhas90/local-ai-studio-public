import { ChangeEvent, useCallback, useEffect, useState } from "react";

type View = "front" | "back" | "left" | "right";
type ViewFile = { file: string; source: "image" | "upload" | "generated" | "outpaint"; createdAt: string; check?: { ok: boolean; summary: string } };
export type Character = {
  id: string; name: string; description?: string; fullBody?: boolean; updatedAt: string;
  views: Partial<Record<View, ViewFile>>;
  busy: boolean; activeRun?: { id: string; status: string; progress: number; currentNode?: string; task?: string }; lastError?: string;
};
type ImageRun = { id: string; createdAt: string; input: { prompt: string } };

const VIEWS: Array<{ id: View; label: string }> = [
  { id: "front", label: "Frente" }, { id: "back", label: "Costas" }, { id: "left", label: "Perfil → esquerda" }, { id: "right", label: "Perfil → direita" },
];
const SOURCES = { image: "da aba Imagem", upload: "anexada", generated: "gerada e conferida", outpaint: "corpo gerado" };
const TASKS = { analyze: "Analisando a aparência", views: "Gerando costas e laterais", body: "Gerando corpo inteiro", verify: "Conferindo as vistas" } as Record<string, string>;
const MAX_UPLOAD = 20 * 1024 * 1024;

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1] ?? ""); reader.onerror = () => reject(new Error("Não foi possível ler a imagem.")); reader.readAsDataURL(file); });
}

/** Ficha do personagem na aba Vídeo: frente, costas e laterais usadas nos cortes e na conferência visual do roteiro. */
export default function CharacterPanel({ imageRuns, selectedId, onSelect, hidden, videoPortrait }: { imageRuns: ImageRun[]; selectedId: string; onSelect: (id: string) => void; hidden: boolean; videoPortrait: boolean }) {
  const [characters, setCharacters] = useState<Character[]>([]);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState({ name: "", baseRunId: "" });
  const [description, setDescription] = useState<string>();
  const [message, setMessage] = useState<string>();
  const selected = characters.find((character) => character.id === selectedId);
  const busy = characters.some((character) => character.busy);

  const load = useCallback(async () => {
    const response = await fetch("/api/characters").catch(() => undefined);
    if (response?.ok) setCharacters(await response.json() as Character[]);
  }, []);
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), busy ? 2_000 : 10_000); return () => clearInterval(timer); }, [load, busy]);
  useEffect(() => { setDescription(undefined); }, [selectedId]);

  async function request(path: string, method: string, body?: unknown): Promise<Character | undefined> {
    setMessage(undefined);
    const response = await fetch(path, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const data = response.status === 204 ? undefined : await response.json() as Character & { error?: string; message?: string };
    if (!response.ok) { setMessage(data?.message ?? data?.error ?? "Falha na operação."); return undefined; }
    await load();
    return data;
  }

  async function create() {
    if (!draft.baseRunId) { setMessage("Escolha uma imagem."); return; }
    const created = await request("/api/characters", "POST", { name: draft.name.trim() || "Personagem", baseRunId: draft.baseRunId });
    if (created) { onSelect(created.id); setCreating(false); setDraft({ name: "", baseRunId: "" }); }
  }
  async function attach(view: View, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file || !selected) return;
    if (!file.type.startsWith("image/")) { setMessage("Anexe um arquivo de imagem."); return; }
    if (file.size > MAX_UPLOAD) { setMessage("A imagem excede 20 MB."); return; }
    await request(`/api/characters/${selected.id}/views/${view}`, "PUT", { contentBase64: await toBase64(file) });
  }
  async function remove() {
    if (!selected || !window.confirm(`Excluir o personagem “${selected.name}” e todas as suas imagens?`)) return;
    if (await fetch(`/api/characters/${selected.id}`, { method: "DELETE" }).then((response) => response.ok)) { onSelect(""); await load(); }
    else setMessage("Não foi possível excluir: aguarde as tarefas terminarem.");
  }
  async function rename() {
    const name = selected && window.prompt("Nome do personagem:", selected.name)?.trim();
    if (name) await request(`/api/characters/${selected.id}`, "PATCH", { name });
  }

  const missingSides = selected && (["back", "left", "right"] as View[]).filter((view) => !selected.views[view]);
  return <fieldset className="character-panel">
    <legend>Personagem</legend>
    <label>Personagem do vídeo<select value={creating ? "__new" : selectedId} onChange={(e) => { if (e.target.value === "__new") { setCreating(true); onSelect(""); } else { setCreating(false); onSelect(e.target.value); } }}>
      <option value="">Sem personagem (usar imagem de referência ou só texto)</option>
      {characters.map((character) => <option key={character.id} value={character.id}>{hidden ? "Personagem" : character.name}{character.busy ? " · trabalhando…" : ""}</option>)}
      <option value="__new">+ Novo personagem a partir de uma imagem</option>
    </select></label>

    {creating && <div className="character-new">
      <label>Imagem da aba Imagem<select value={draft.baseRunId} onChange={(e) => setDraft({ ...draft, baseRunId: e.target.value })}>
        <option value="">Selecione</option>
        {imageRuns.map((run) => <option key={run.id} value={run.id}>{new Date(run.createdAt).toLocaleString("pt-BR")} · {hidden ? "Imagem" : run.input.prompt.slice(0, 60)}</option>)}
      </select></label>
      {draft.baseRunId && !hidden && <img className="character-base" src={`/api/runs/${draft.baseRunId}/outputs/0`} alt="Imagem escolhida" />}
      <label>Nome<input value={draft.name} maxLength={80} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Ex.: Personagem A" /></label>
      <p className="field-hint">De preferência com o rosto visível, de frente. A aparência é descrita automaticamente pelo modelo de visão.</p>
      <button type="button" className="secondary" onClick={() => void create()}>Criar personagem</button>
    </div>}

    {selected && <div className="character-card">
      <div className="character-head"><strong>{hidden ? "Personagem" : selected.name}</strong><span><button type="button" className="link" onClick={() => void rename()}>Renomear</button><button type="button" className="link danger-link" onClick={() => void remove()} disabled={selected.busy}>Excluir</button></span></div>
      {selected.activeRun && <p className="notice">{TASKS[selected.activeRun.task ?? ""] ?? "Na fila"} · {selected.activeRun.status === "queued" ? "aguardando a GPU" : `${selected.activeRun.progress}% · ${selected.activeRun.currentNode ?? ""}`}</p>}
      {!selected.busy && selected.lastError && <p className="error">Última tarefa falhou: {selected.lastError}</p>}
      <div className="view-grid">{VIEWS.map(({ id, label }) => {
        const view = selected.views[id];
        return <figure key={id} className={view ? "" : "empty"}>
          {view && !hidden ? <a href={`/api/characters/${selected.id}/views/${id}?v=${view.createdAt}`} target="_blank" rel="noreferrer"><img src={`/api/characters/${selected.id}/views/${id}?v=${view.createdAt}`} alt={label} /></a> : <div className="placeholder">{view ? "Oculto" : "Sem imagem"}</div>}
          <figcaption><b>{label}</b>{view && <small>{SOURCES[view.source]}</small>}{view?.check && <small className={view.check.ok ? "check-ok" : "check-warn"} title={view.check.summary}>{view.check.ok ? "✓ conferida" : `⚠ ${view.check.summary.split(", ≠ ").slice(1).join("; ") || "verifique"}`}</small>}</figcaption>
          <div className="view-actions"><label className="link">Anexar<input type="file" accept="image/*" disabled={selected.busy} onChange={(e) => void attach(id, e)} /></label>{view && id !== "front" && <button type="button" className="link danger-link" disabled={selected.busy} onClick={() => void request(`/api/characters/${selected.id}/views/${id}`, "DELETE")}>Remover</button>}</div>
        </figure>;
      })}</div>
      <div className="character-actions">
        {missingSides && missingSides.length > 0 && missingSides.length < 3
          ? <button type="button" className="secondary" disabled={selected.busy} onClick={() => void request(`/api/characters/${selected.id}/tasks`, "POST", { task: "views", onlyMissing: true })}>Gerar só as vistas que faltam</button>
          : <button type="button" className="secondary" disabled={selected.busy} onClick={() => void request(`/api/characters/${selected.id}/tasks`, "POST", { task: "views" })}>{missingSides?.length ? "Gerar costas e laterais" : "Gerar costas e laterais de novo"}</button>}
        <button type="button" className={selected.fullBody === false ? "primary" : "secondary"} disabled={selected.busy} onClick={() => void request(`/api/characters/${selected.id}/tasks`, "POST", { task: "body" })}>Gerar corpo inteiro</button>
        <button type="button" className="secondary" disabled={selected.busy} onClick={() => void request(`/api/characters/${selected.id}/tasks`, "POST", { task: "verify" })}>Conferir vistas</button>
      </div>
      {selected.fullBody === false && <p className="notice">A imagem de frente não mostra o corpo inteiro. Gere o corpo ou anexe uma imagem de corpo inteiro em “Frente”.</p>}
      {missingSides && missingSides.length > 0 && !selected.busy && <p className="field-hint">Sem {missingSides.map((view) => VIEWS.find((item) => item.id === view)!.label.toLowerCase()).join(", ")}: o roteiro só poderá cortar para as vistas que existirem. As vistas são geradas no SDXL a partir da aparência e conferidas pelo modelo de visão (direção e mesmo personagem); leva alguns minutos.</p>}
      {videoPortrait !== undefined && <p className="field-hint">Cada vista é recortada no centro para o quadro do vídeo; para vídeos {videoPortrait ? "verticais" : "horizontais"}, imagens na mesma orientação perdem menos.</p>}
      <details className="character-description"><summary>Aparência usada em todas as cenas</summary>
        <textarea className="compact" value={description ?? selected.description ?? ""} placeholder="Gerada automaticamente pela análise." onChange={(e) => setDescription(e.target.value)} rows={4} maxLength={1_200} disabled={hidden} />
        {description !== undefined && description !== selected.description && <button type="button" className="secondary" onClick={() => void request(`/api/characters/${selected.id}`, "PATCH", { description }).then(() => setDescription(undefined))}>Salvar aparência</button>}
      </details>
    </div>}
    {message && <p className="error">{message}</p>}
  </fieldset>;
}
