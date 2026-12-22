import { useEffect, useRef, useState } from "react";

export function TrashIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v5m4-5v5" /></svg>;
}

export default function ConfirmDelete({ label, onCancel, onConfirm }: { label: string; onCancel: () => void; onConfirm: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="confirm-delete" onCancel={(event) => { if (busy) event.preventDefault(); else onCancel(); }} onClose={onCancel}>
    <h2>Excluir registro?</h2>
    <p>{label}</p>
    <p>O registro será removido do histórico.</p>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="confirm-actions"><button type="button" className="secondary" onClick={onCancel} disabled={busy}>Cancelar</button><button type="button" className="danger" onClick={() => { setBusy(true); setError(undefined); void onConfirm().catch((failure) => setError(failure instanceof Error ? failure.message : "Não foi possível excluir o registro.")).finally(() => setBusy(false)); }} disabled={busy}>{busy ? "Excluindo…" : "Excluir"}</button></div>
  </dialog>;
}
