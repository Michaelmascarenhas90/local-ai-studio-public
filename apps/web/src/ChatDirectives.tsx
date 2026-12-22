import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

type Directive = {
  id: string;
  name: string;
  content: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

type Draft = { id?: string; name: string; content: string; enabled: boolean };
const emptyDraft = (): Draft => ({ name: "", content: "", enabled: true });

export default function ChatDirectives({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [directives, setDirectives] = useState<Directive[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    setLoading(true); setError(undefined);
    try {
      const response = await fetch("/api/chat-directives");
      const data = await response.json() as { directives?: Directive[]; error?: string };
      if (!response.ok) throw new Error(data.error ?? "Não foi possível carregar as diretrizes.");
      setDirectives(data.directives ?? []);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível carregar as diretrizes.");
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { dialog.current?.showModal(); void load(); }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    setSaving(true); setError(undefined);
    try {
      const response = await fetch(draft.id ? `/api/chat-directives/${draft.id}` : "/api/chat-directives", {
        method: draft.id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: draft.name, content: draft.content, enabled: draft.enabled }),
      });
      const data = await response.json() as Directive & { error?: string; message?: string };
      if (!response.ok) throw new Error(data.message ?? data.error ?? "Não foi possível salvar a diretriz.");
      setDraft(undefined); await load();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível salvar a diretriz.");
    } finally { setSaving(false); }
  }

  async function toggle(directive: Directive) {
    setError(undefined);
    const response = await fetch(`/api/chat-directives/${directive.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ enabled: !directive.enabled }) });
    if (!response.ok) { setError("Não foi possível atualizar a diretriz."); return; }
    const updated = await response.json() as Directive;
    setDirectives((current) => current.map((item) => item.id === updated.id ? updated : item));
  }

  return <dialog ref={dialog} className="directives-dialog" onClose={onClose} onCancel={(event) => { if (saving) event.preventDefault(); }}>
    <header><div><h2>Minhas diretrizes gerais</h2><p>As diretrizes ativas complementam o perfil fixo selecionado e são aplicadas em todas as conversas.</p></div><button type="button" className="dialog-close" aria-label="Fechar" onClick={() => dialog.current?.close()} disabled={saving}>×</button></header>
    {error && <p className="error" role="alert">{error}</p>}
    {draft ? <form className="directive-form" onSubmit={save}>
      <label>Nome<input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} minLength={2} maxLength={80} required placeholder="Ex.: Respostas objetivas" /></label>
      <label>Diretriz<textarea value={draft.content} onChange={(event) => setDraft({ ...draft, content: event.target.value })} minLength={3} maxLength={8_000} rows={7} required placeholder="Ex.: Responda em português, comece pela conclusão e use exemplos curtos." /><small>{draft.content.length.toLocaleString("pt-BR")} / 8.000 caracteres</small></label>
      <label className="directive-enabled"><input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />Aplicar esta diretriz às conversas</label>
      <div className="directive-form-actions"><button type="button" className="secondary" onClick={() => setDraft(undefined)} disabled={saving}>Cancelar</button><button className="primary" disabled={saving}>{saving ? "Salvando…" : "Salvar diretriz"}</button></div>
    </form> : <>
      <div className="directives-toolbar"><span>{directives.filter((directive) => directive.enabled).length} ativa(s) de {directives.length}</span><button type="button" className="primary" onClick={() => setDraft(emptyDraft())}>+ Nova diretriz</button></div>
      {loading ? <p className="muted">Carregando diretrizes…</p> : directives.length === 0 ? <div className="directives-empty"><strong>Nenhuma diretriz criada</strong><p>Crie preferências de tom, formato ou contexto que o chat deve seguir.</p></div> : <ul className="directives-list">{directives.map((directive) => <li key={directive.id} className={directive.enabled ? "" : "disabled"}>
        <div><strong>{directive.name}</strong><p>{directive.content}</p><small>Atualizada em {new Date(directive.updatedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</small></div>
        <div className="directive-actions"><label title={directive.enabled ? "Diretriz ativa" : "Diretriz inativa"}><input type="checkbox" checked={directive.enabled} onChange={() => void toggle(directive)} /><span>{directive.enabled ? "Ativa" : "Inativa"}</span></label><button type="button" className="secondary" onClick={() => setDraft({ id: directive.id, name: directive.name, content: directive.content, enabled: directive.enabled })}>Editar</button></div>
      </li>)}</ul>}
    </>}
  </dialog>;
}
