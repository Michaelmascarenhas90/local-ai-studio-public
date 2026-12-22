import { ChangeEvent, ClipboardEvent, DragEvent, FormEvent, lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { StoryDraft } from "./Chat";
import CharacterPanel from "./Characters";
import ConfirmDelete, { TrashIcon } from "./ConfirmDelete";
import { PAGE_SIZE, useInfiniteScroll, useRunHistory } from "./useRunHistory";

// Markdown e destaque de código só carregam ao abrir o chat.
const Chat = lazy(() => import("./Chat"));

type Kind = "text" | "image" | "video" | "report";
type Health = { comfy: { online: boolean; autoStart: boolean }; ollama: { online: boolean; models: Array<{ name: string; size: number; capabilities?: string[] }> }; modes: Record<Kind, boolean>; vision: boolean; videoModes?: { fast: { available: boolean; missing: string[] } }; hardware?: { temperatureC?: number; cpuTemperatureC?: number; fanMinRpm?: number; fanMaxRpm?: number; ramAvailableMiB?: number; thermalProfile?: string; fanMode?: "auto" | "max" } };
type OllamaModelInfo = { name: string; capabilities?: string[] };
type SpeedMode = "fast" | "quality" | "original";
type IdentityStrength = "soft" | "balanced" | "strong";
type Input = { kind: Kind; speedMode: SpeedMode; prompt: string; negativePrompt: string; width: number; height: number; frames: number; fps: number; steps: number; cfg: number; seed: number; model: string; systemPrompt: string; temperature: number; data: string };
type SceneDraft = { action: string; seconds: number };
type SceneCheck = { facing: string; faceVisible: boolean; sameCharacter: number; deformation: number; issues: string; attempt: number; acceptable: boolean };
type StoryScene = SceneDraft & { effectiveAction?: string; status: "pending" | "running" | "completed" | "error" | "interrupted"; elapsedSeconds?: number; error?: string; requiredView?: string; startedFrom?: string; qualityAttempts?: number; check?: SceneCheck; checkError?: string };
type Story = { scenes: StoryScene[]; completedScenes: number; totalSeconds: number; partial: boolean; resumable: boolean; etaSeconds?: number };
type Run = { id: string; status: "queued" | "running" | "completed" | "error" | "interrupted"; progress: number; currentNode?: string; input: Omit<Input, "kind"> & { kind: Kind | "character"; characterId?: string; referenceImageId?: string; referenceImageName?: string; identityStrength?: IdentityStrength }; createdAt: string; elapsedSeconds?: number; error?: string; outputs: Array<{ filename: string; metadata?: { duration?: number; width?: number; height?: number } }>; textOutput?: string; gpuReleased?: boolean; effectivePrompt?: string; effectiveNegativePrompt?: string; story?: Story };

const SPEED_MODES: Array<{ id: SpeedMode; name: string; caption: string }> = [
  { id: "fast", name: "Rápido · FastWan", caption: "Modelo destilado em 4 passos e quadros intermediários por interpolação. Passos e CFG são fixos." },
  { id: "quality", name: "Qualidade · Wan 2.2 com cache", caption: "Modelo original com todos os passos, reaproveitando os que quase não mudam." },
  { id: "original", name: "Original · Wan 2.2 completo", caption: "Modelo original sem atalhos. O mais lento; use para comparar ou quando a fidelidade máxima importar." },
];
const FAST_SAMPLING = { steps: 4, cfg: 1 };

const mediaProfiles = [
  { value: "custom", label: "Personalizado" },
  { value: "anime", label: "Anime" },
  { value: "adventure", label: "Aventura" },
  { value: "realistic", label: "Fotografia realista" },
];

const defaults: Input = {
  kind: "video", speedMode: "fast", prompt: "",
  negativePrompt: "",
  width: 640, height: 352, frames: 33, fps: 16, steps: 20, cfg: 5, seed: 42,
  model: "", systemPrompt: "Responda em português brasileiro, com clareza, precisão e exemplos quando forem úteis.", temperature: 0.7, data: "",
};
const ACCEPTED_FILES = [".csv", ".tsv", ".txt", ".md", ".xlsx", ".pdf", ".png", ".jpg", ".jpeg"];
const MAX_FILES = 10; const MAX_FILE_BYTES = 20 * 1024 * 1024; const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 12 * 1024 * 1024;
const MEDIA_PROMPT_MAX = 16_000; const MEDIA_NEGATIVE_PROMPT_MAX = 8_000;
const IMAGE_PRESETS = [
  { value: "768x1344", label: "Corpo inteiro equilibrado · 768 × 1344" },
  { value: "704x1408", label: "Corpo inteiro alto · 704 × 1408" },
  { value: "832x1216", label: "Retrato vertical · 832 × 1216" },
  { value: "896x1152", label: "Retrato · 896 × 1152" },
  { value: "1024x1024", label: "Quadrado · 1024 × 1024" },
  { value: "1152x896", label: "Paisagem · 1152 × 896" },
  { value: "1344x768", label: "Cinematográfico · 1344 × 768" },
] as const;
const extensionOf = (name: string) => name.slice(name.lastIndexOf(".")).toLowerCase();
const isTextModel = (model: { capabilities?: string[] }) => !model.capabilities?.includes("vision");
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error(`Não foi possível ler ${file.name}.`));
    reader.readAsDataURL(file);
  });
}
const labels = { queued: "Na fila", running: "Gerando", completed: "Concluído", error: "Erro", interrupted: "Interrompido" };
const facingLabels: Record<string, string> = { front: "frente", back: "costas", left: "perfil → esquerda", right: "perfil → direita", any: "qualquer" };
const sceneLabels = { pending: "pendente", running: "gerando", completed: "concluída", error: "erro", interrupted: "interrompida" };
const STORY_FPS = 30; const SCENE_SECONDS = [1, 2, 3]; const MAX_SCENES = 20;
const emptyScene = (): SceneDraft => ({ action: "", seconds: 2 });
/** O histórico antigo guardava cenas como texto de 1 s. */
const toSceneDraft = (scene: string | SceneDraft): SceneDraft => typeof scene === "string" ? { action: scene, seconds: 1 } : scene;
const sceneStart = (scenes: SceneDraft[], index: number) => scenes.slice(0, index).reduce((sum, scene) => sum + scene.seconds, 0);
function formatEta(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export default function App() {
  const [input, setInput] = useState(defaults);
  const [health, setHealth] = useState<Health>();
  const history = useRunHistory<Run>(input.kind === "video" ? ["video", "character"] : [input.kind]);
  const { runs } = history;
  const [imageRuns, setImageRuns] = useState<Run[]>([]);
  const [selectedIds, setSelectedIds] = useState<Partial<Record<Kind, string>>>({});
  const selectRun = (id: string | undefined) => setSelectedIds((current) => ({ ...current, [input.kind]: id }));
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string>();
  const [attachments, setAttachments] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [profile, setProfile] = useState("custom");
  const [randomizeImageSeed, setRandomizeImageSeed] = useState(true);
  const [translatePrompt, setTranslatePrompt] = useState(false);
  const [storyMode, setStoryMode] = useState(false);
  const [scenes, setScenes] = useState<SceneDraft[]>(() => [emptyScene(), emptyScene()]);
  const [referenceRunId, setReferenceRunId] = useState("");
  const [identityFile, setIdentityFile] = useState<File>();
  const [identityReferenceId, setIdentityReferenceId] = useState("");
  const [identityReferenceName, setIdentityReferenceName] = useState("");
  const [identityStrength, setIdentityStrength] = useState<IdentityStrength>("balanced");
  const [identityPreview, setIdentityPreview] = useState("");
  const [characterId, setCharacterId] = useState("");
  const [hiddenSections, setHiddenSections] = useState<Partial<Record<Kind, boolean>>>(() => {
    try { return JSON.parse(window.sessionStorage.getItem("hidden-sections") ?? "{}") as Partial<Record<Kind, boolean>>; } catch { return {}; }
  });
  const privatePreview = Boolean(hiddenSections[input.kind]);
  const togglePreview = () => setHiddenSections((current) => ({ ...current, [input.kind]: !current[input.kind] }));
  useEffect(() => { window.sessionStorage.setItem("hidden-sections", JSON.stringify(hiddenSections)); }, [hiddenSections]);
  useEffect(() => {
    if (!identityFile) { setIdentityPreview(identityReferenceId ? `/api/image-references/${identityReferenceId}` : ""); return; }
    const preview = URL.createObjectURL(identityFile); setIdentityPreview(preview);
    return () => URL.revokeObjectURL(preview);
  }, [identityFile, identityReferenceId]);
  const [deleteTarget, setDeleteTarget] = useState<Run>();

  const isVideo = input.kind === "video";
  const { refresh: refreshHistory, loadMore } = history;
  const refresh = useCallback(async () => {
    try {
      // Só a janela já carregada do histórico; imagens concluídas apenas quando a aba Vídeo precisa delas.
      const [healthResponse, imagesResponse] = await Promise.all([
        fetch("/api/health"),
        isVideo ? fetch("/api/runs?limit=100&kind=image&status=completed") : Promise.resolve(undefined),
        refreshHistory(),
      ]);
      if (healthResponse.ok) {
        const nextHealth = await healthResponse.json() as Health; setHealth(nextHealth);
        const defaultModel = nextHealth.ollama.models.find(isTextModel);
        setInput((current) => current.model || !defaultModel ? current : { ...current, model: defaultModel.name });
      }
      if (imagesResponse?.ok) setImageRuns(((await imagesResponse.json()) as { items: Run[] }).items.filter((run) => run.outputs.length > 0));
    } catch { setHealth(undefined); }
  }, [isVideo, refreshHistory]);

  const hasActiveRun = history.active > 0;
  const { container: historyBox, sentinel: historyEnd } = useInfiniteScroll(loadMore, history.hasMore, runs.length);
  useEffect(() => { void refresh(); const timer = window.setInterval(() => void refresh(), hasActiveRun ? 2000 : 10000); return () => clearInterval(timer); }, [refresh, hasActiveRun]);
  const selected = useMemo(() => runs.find((run) => run.id === selectedIds[input.kind]) ?? runs[0], [runs, selectedIds, input.kind]);
  const duration = input.kind === "video" ? storyMode ? String(sceneStart(scenes, scenes.length)) : (input.frames / input.fps).toFixed(2) : undefined;
  const needsOllama = input.kind === "text" || input.kind === "report";
  const modeReady = !needsOllama || Boolean(health?.modes.text);

  function chooseKind(kind: Kind) {
    setInput((current) => ({ ...current, kind, prompt: kind === "report" && current.prompt === defaults.prompt ? "" : current.prompt, width: kind === "image" ? 1024 : current.width === 1024 ? 640 : current.width, height: kind === "image" ? 1024 : current.height === 1024 ? 352 : current.height, cfg: kind === "image" ? 7 : 5 }));
  }
  function numberField(key: keyof Input, value: string) { setInput((current) => ({ ...current, [key]: Number(value) })); }
  function chooseImagePreset(value: string) {
    const [width, height] = value.split("x").map(Number);
    if (width && height) setInput((current) => ({ ...current, width, height }));
  }
  function reuseRun(run: Run) {
    if (run.input.kind === "character") return;
    // Execuções anteriores aos modos rodaram no Original.
    setInput({ ...defaults, ...run.input, kind: run.input.kind, speedMode: (run.input as Partial<Input>).speedMode ?? "original" });
    const media = run.input as Input & { profile?: string; translatePrompt?: boolean; translationModel?: string };
    setProfile(mediaProfiles.find(({ value }) => value === media.profile)?.value ?? "custom");
    setTranslatePrompt(media.translatePrompt ?? false);
    if (media.translationModel) setInput((current) => ({ ...current, model: media.translationModel! }));
    const video = run.input as Input & { scenes?: Array<string | SceneDraft>; referenceRunId?: string };
    setStoryMode(Boolean(video.scenes?.length));
    setScenes(video.scenes?.length ? video.scenes.map(toSceneDraft) : [emptyScene(), emptyScene()]);
    setReferenceRunId(video.referenceRunId ?? "");
    setCharacterId(run.input.characterId ?? "");
    setIdentityFile(undefined);
    setIdentityReferenceId(run.input.referenceImageId ?? "");
    setIdentityReferenceName(run.input.referenceImageName ?? "");
    setIdentityStrength(run.input.identityStrength ?? "balanced");
    setAttachments([]);
    setMessage("Prompt e parâmetros recuperados do histórico. Revise antes de gerar novamente.");
    document.getElementById("generator-form")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function addFiles(files: File[]) {
    const next = [...attachments];
    for (const file of files) {
      const name = file.name;
      if (!ACCEPTED_FILES.includes(extensionOf(name))) { setMessage(`"${name}" não é aceito. Use ${ACCEPTED_FILES.join(", ")}. Salve .xls como .xlsx.`); continue; }
      if (file.size > MAX_FILE_BYTES) { setMessage(`"${name}" excede 20 MB.`); continue; }
      if (next.length >= MAX_FILES) { setMessage(`O limite é de ${MAX_FILES} anexos.`); break; }
      if (next.reduce((total, item) => total + item.size, file.size) > MAX_TOTAL_BYTES) { setMessage("Os anexos excedem o limite total de 40 MB."); break; }
      if (!next.some((item) => item.name === name && item.size === file.size)) next.push(file);
    }
    setAttachments(next);
  }
  function chooseFiles(event: ChangeEvent<HTMLInputElement>) { setMessage(undefined); addFiles([...(event.target.files ?? [])]); event.target.value = ""; }
  function dropFiles(event: DragEvent) { event.preventDefault(); setDragging(false); setMessage(undefined); addFiles([...event.dataTransfer.files]); }
  function pasteFiles(event: ClipboardEvent) {
    const files = [...event.clipboardData.files].map((file) => file.name === "image.png" ? new File([file], `imagem-colada-${Date.now()}.png`, { type: file.type }) : file);
    if (files.length) { event.preventDefault(); setMessage(undefined); addFiles(files); }
  }

  function chooseIdentity(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]; event.target.value = "";
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) && ![".png", ".jpg", ".jpeg", ".webp"].includes(extensionOf(file.name))) { setMessage("A referência deve ser PNG, JPG ou WebP."); return; }
    if (file.size > MAX_REFERENCE_BYTES) { setMessage("A imagem de referência deve ter no máximo 12 MB."); return; }
    setIdentityFile(file); setIdentityReferenceId(""); setIdentityReferenceName(file.name); setMessage(undefined);
  }
  function clearIdentity() { setIdentityFile(undefined); setIdentityReferenceId(""); setIdentityReferenceName(""); }

  async function submit(event: FormEvent) {
    event.preventDefault(); setSubmitting(true); setMessage(undefined);
    try {
    let imageSeed = input.seed;
    if (input.kind === "image" && randomizeImageSeed) {
      do { imageSeed = crypto.getRandomValues(new Uint32Array(1))[0]!; } while (imageSeed === input.seed);
    }
    const files = input.kind === "report" ? await Promise.all(attachments.map(async (file) => ({ name: file.name, contentBase64: await toBase64(file) }))) : [];
    const referenceImage = input.kind === "image" && identityFile ? { name: identityFile.name, contentBase64: await toBase64(identityFile) } : undefined;
    const payload = input.kind === "report"
      ? { kind: "report", prompt: input.prompt, model: input.model, data: input.data, files }
      : input.kind === "text"
      ? { kind: "text", prompt: input.prompt, model: input.model, systemPrompt: input.systemPrompt, temperature: input.temperature }
      : input.kind === "image"
        ? { kind: "image", prompt: input.prompt, negativePrompt: input.negativePrompt, width: input.width, height: input.height, steps: input.steps, cfg: input.cfg, seed: imageSeed, referenceImage, referenceImageId: referenceImage ? undefined : identityReferenceId || undefined, identityStrength }
        : { kind: "video", prompt: input.prompt, negativePrompt: input.negativePrompt, width: input.width, height: input.height, frames: input.frames, fps: storyMode ? STORY_FPS : input.fps, speedMode: input.speedMode, ...(input.speedMode === "fast" ? FAST_SAMPLING : { steps: input.steps, cfg: input.cfg }), seed: input.seed };
      const response = await fetch("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(needsOllama ? payload : { ...payload, ...(input.kind === "video" ? { scenes: storyMode ? scenes : [], referenceRunId: characterId ? undefined : referenceRunId || undefined, characterId: characterId || undefined } : {}), profile, translatePrompt, translationModel: input.model || "qwen2.5-coder:7b" }) });
      const data = await response.json() as Run & { error?: string; message?: string }; if (!response.ok) throw new Error(data.message ?? data.error ?? "Falha ao iniciar.");
      if (data.input.kind === "image") setInput((current) => ({ ...current, seed: data.input.seed }));
      selectRun(data.id); setAttachments([]);
      if (data.input.kind === "image") { setIdentityFile(undefined); setIdentityReferenceId(data.input.referenceImageId ?? ""); setIdentityReferenceName(data.input.referenceImageName ?? identityReferenceName); }
      setMessage("Execução iniciada. O serviço será liberado ao terminar."); await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "Erro inesperado."); } finally { setSubmitting(false); }
  }

  /** Leva o roteiro planejado no chat para a aba Vídeo, já em modo roteiro e em resolução HD. */
  function sendToStoryboard(draft: StoryDraft) {
    setInput((current) => ({ ...current, kind: "video", prompt: draft.prompt, negativePrompt: draft.negativePrompt ?? current.negativePrompt, width: 960, height: 544, cfg: 5 }));
    setStoryMode(true); setScenes(draft.scenes);
    setMessage(`Roteiro importado do chat: ${draft.scenes.length} cenas, ${sceneStart(draft.scenes, draft.scenes.length)} s. Escolha uma referência (opcional), revise e gere.`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function resumeRun(run: Run) {
    const response = await fetch(`/api/runs/${run.id}/resume`, { method: "POST" });
    const data = await response.json() as { error?: string };
    setMessage(response.ok ? "Roteiro retomado a partir da primeira cena pendente." : data.error ?? "Falha ao retomar.");
    await refresh();
  }
  function updateScene(index: number, patch: Partial<SceneDraft>) { setScenes(scenes.map((scene, i) => i === index ? { ...scene, ...patch } : scene)); }

  async function removeRun(run: Run) {
    const response = await fetch(`/api/runs/${run.id}`, { method: "DELETE" });
    if (!response.ok) { const data = await response.json() as { error?: string }; throw new Error(data.error ?? "Falha ao excluir."); }
    setDeleteTarget(undefined);
    history.remove(run.id);
    setSelectedIds((current) => current[input.kind] === run.id ? { ...current, [input.kind]: undefined } : current);
    setMessage(undefined); await refresh();
  }

  return <main>
    <header className="topbar"><div><span className="eyebrow">HELIOS 300 · LOCAL INFERENCE</span><h1>Local AI Studio</h1></div><div className={`health ${health ? "online" : "offline"}`}><span />{health ? "Backend local online" : "Backend offline"}{health?.hardware?.temperatureC !== undefined && <small className="hardware">GPU {health.hardware.temperatureC} °C{health.hardware.cpuTemperatureC !== undefined ? ` · CPU ${health.hardware.cpuTemperatureC} °C` : ""}{health.hardware.fanMaxRpm !== undefined ? ` · ventoinhas ${health.hardware.fanMinRpm}–${health.hardware.fanMaxRpm} RPM` : ""}{health.hardware.ramAvailableMiB !== undefined ? ` · RAM livre ${(health.hardware.ramAvailableMiB / 1024).toFixed(1)} GB` : ""}{health.hardware.thermalProfile ? ` · perfil ${health.hardware.thermalProfile}` : ""}{health.hardware.fanMode ? ` · ventoinhas ${health.hardware.fanMode === "max" ? "no máximo" : "automáticas"}` : ""}</small>}</div></header>
    <nav className="modes" aria-label="Tipo de geração">
      {(["text", "image", "video", "report"] as Kind[]).map((kind) => <button key={kind} className={input.kind === kind ? "active" : ""} onClick={() => chooseKind(kind)}><b>{kind === "text" ? "Chat" : kind === "image" ? "Imagem" : kind === "video" ? "Vídeo" : "Relatório"}</b><small>{kind === "text" ? "Ollama" : kind === "image" ? "SDXL" : kind === "video" ? "Wan 2.2" : "Planilha e painel"}</small>{(kind === "text" || kind === "report") && !health?.modes.text && <i>indisponível</i>}</button>)}
    </nav>
    <section className={`workspace ${input.kind === "text" ? "chat-mode" : ""}`}>
      {input.kind === "text" ? <Suspense fallback={<section className="panel"><p className="muted">Carregando o chat…</p></section>}><Chat models={(health?.ollama.models ?? []) as OllamaModelInfo[]} hidden={privatePreview} onSendToStoryboard={sendToStoryboard} /></Suspense> : <>
      <form id="generator-form" className="panel generator" onSubmit={submit}>
        <div className="section-heading"><div><span className="step">01</span><h2>{input.kind === "report" ? "Gere um relatório empresarial" : `Crie ${input.kind === "image" ? "uma imagem" : "um vídeo"}`}</h2></div><span className="model">{needsOllama ? "OLLAMA" : input.kind === "image" ? "SDXL 1.0" : "WAN 2.2 · 5B"}</span></div>
        {input.kind === "report" ? <div className={`composer ${dragging ? "dragging" : ""}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={dropFiles}>
          <textarea aria-label="Pedido do relatório" value={input.prompt} onChange={(e) => setInput({ ...input, prompt: e.target.value })} onPaste={pasteFiles} rows={6} placeholder="Ex.: Junte as vendas com o cadastro de clientes e mostre receita por segmento e evolução mensal." />
          {attachments.length > 0 && <ul className="attachments">{attachments.map((file) => <li key={`${file.name}-${file.size}`}><span>{file.name}</span><button type="button" aria-label={`Remover ${file.name}`} onClick={() => setAttachments(attachments.filter((item) => item !== file))}>×</button></li>)}</ul>}
          <div className="composer-bar"><label className="attach">+ Anexar<input type="file" multiple accept={ACCEPTED_FILES.join(",")} onChange={chooseFiles} /></label><small>Planilha, CSV, PDF, imagem ou texto. Arraste ou cole aqui.</small></div>
        </div> : <label>Prompt em português brasileiro<textarea value={input.prompt} onChange={(e) => setInput({ ...input, prompt: e.target.value })} rows={7} maxLength={MEDIA_PROMPT_MAX} /><small className="character-count">{input.prompt.length.toLocaleString("pt-BR")} / {MEDIA_PROMPT_MAX.toLocaleString("pt-BR")} caracteres</small></label>}
        {input.kind === "report" ? <>
          <details className="paste-data"><summary>Colar dados em CSV</summary><textarea aria-label="Dados em CSV" value={input.data} onChange={(e) => setInput({ ...input, data: e.target.value })} rows={6} placeholder={"mes;regiao;receita;custo\njan;Sul;120000;81000\nfev;Sul;132000;84000"} /></details>
          <label>Modelo<select value={input.model} onChange={(e) => setInput({ ...input, model: e.target.value })}><option value="">Selecione</option>{health?.ollama.models.filter(isTextModel).map((model) => <option key={model.name}>{model.name}</option>)}</select></label>
          <p className="notice">{attachments.length || input.data.trim() ? "Os números do relatório são calculados a partir dos seus dados. Dados lidos de imagem saem marcados para conferência." : "Sem anexos, o modelo inventa valores de exemplo e o relatório sai marcado como ilustrativo."}</p>
          {attachments.some((file) => [".png", ".jpg", ".jpeg"].includes(extensionOf(file.name))) && health && !health.vision && <p className="notice">Nenhum modelo com visão instalado no Ollama: imagens não poderão ser lidas.</p>}
        </> : <>
          {input.kind === "image" && <fieldset className="identity-reference"><legend>Identidade de referência (opcional)</legend>
            <div className="identity-reference-row">{identityPreview ? <img src={identityPreview} alt="Prévia da pessoa de referência" /> : <div className="identity-placeholder">Nenhuma foto</div>}<div><label className="attach">{identityPreview ? "Trocar foto" : "+ Anexar foto"}<input type="file" accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" onChange={chooseIdentity} /></label>{identityPreview && <button type="button" className="reference-remove" onClick={clearIdentity}>Remover</button>}<small>{identityReferenceName || "Use uma foto nítida, frontal, com uma única pessoa e o rosto bem iluminado."}</small></div></div>
            {identityPreview && <label>Fidelidade da identidade<select value={identityStrength} onChange={(event) => setIdentityStrength(event.target.value as IdentityStrength)}><option value="soft">Suave · mais liberdade para estilo e composição</option><option value="balanced">Equilibrada · recomendada</option><option value="strong">Forte · prioriza semelhança facial</option></select><small className="field-hint">A referência orienta a identidade; o prompt e o perfil de geração continuam definindo cena, roupa, iluminação e estilo. A semelhança não é uma garantia biométrica.</small></label>}
          </fieldset>}
          {input.kind === "video" && <>
            <CharacterPanel imageRuns={imageRuns} selectedId={characterId} onSelect={setCharacterId} hidden={privatePreview} videoPortrait={input.height > input.width} />
            {!characterId && <><label>Imagem de referência<select value={referenceRunId} onChange={(e) => setReferenceRunId(e.target.value)}><option value="">Sem referência (texto para vídeo)</option>{imageRuns.map((run) => <option key={run.id} value={run.id}>{new Date(run.createdAt).toLocaleString("pt-BR")} · {privatePreview ? "Imagem" : run.input.prompt.slice(0, 60)}</option>)}</select></label>
            {referenceRunId && <p className="notice">{storyMode ? "A imagem inicia a primeira cena; as seguintes continuam do último quadro da cena anterior." : "A imagem inicia o clipe."} Ela é recortada no centro para a proporção do vídeo (margens geram artefatos no Wan); gere a referência numa proporção próxima, como 1344 × 768 para 640 × 352. A identidade tende a se manter, mas não é garantida.</p>}</>}
            {characterId && <p className="notice">{storyMode ? "Com personagem, o roteiro planeja a vista de cada cena, corta para a frente, costas ou laterais quando a ação pede, e confere cada cena com o modelo de visão (refaz até 3 vezes se o personagem mudar ou deformar). Leva mais tempo, com pausas para liberar a GPU." : "O clipe parte da imagem de frente do personagem."}</p>}
            <fieldset className="speed-modes"><legend>Modelo de geração</legend>{SPEED_MODES.map((mode) => {
              const unavailable = mode.id === "fast" && health?.videoModes && !health.videoModes.fast.available;
              return <label key={mode.id} className={`speed-mode${input.speedMode === mode.id ? " selected" : ""}${unavailable ? " unavailable" : ""}`}><input type="radio" name="speedMode" value={mode.id} checked={input.speedMode === mode.id} disabled={Boolean(unavailable)} onChange={() => setInput((current) => ({ ...current, speedMode: mode.id }))} /><span><strong>{mode.name}</strong><small>{unavailable ? `Indisponível: falta ${health!.videoModes!.fast.missing.join("; ")}.` : mode.caption}</small></span></label>;
            })}</fieldset>
            <label>Modo do vídeo<select value={storyMode ? "story" : "single"} onChange={(e) => setStoryMode(e.target.value === "story")}><option value="single">Clipe único</option><option value="story">Roteiro · até {MAX_SCENES} cenas de 1 a 3 s, 30 fps</option></select></label>
            {storyMode && <fieldset className="story-scenes"><legend>Roteiro</legend><p>Use o prompt principal para o cenário e o personagem; ele é enviado uma vez e vale para todas as cenas. Em cada cena, descreva só a ação. Cada cena continua do último quadro da anterior, com a mesma seed, para manter a continuidade.</p>{scenes.map((scene, index) => <div key={index}><label>Cena {index + 1} · {sceneStart(scenes, index)}s–{sceneStart(scenes, index + 1)}s<textarea required minLength={3} maxLength={2000} rows={3} value={scene.action} onChange={(e) => updateScene(index, { action: e.target.value })} placeholder="Ex.: A personagem acena lentamente, câmera fixa." /></label><div className="scene-actions"><label>Duração<select value={scene.seconds} onChange={(e) => updateScene(index, { seconds: Number(e.target.value) })}>{SCENE_SECONDS.map((seconds) => <option key={seconds} value={seconds}>{seconds} s</option>)}</select></label><button type="button" className="secondary" disabled={scenes.length === 1} onClick={() => setScenes(scenes.filter((_, i) => i !== index))}>Remover cena {index + 1}</button></div></div>)}<button type="button" className="secondary" disabled={scenes.length >= MAX_SCENES} onClick={() => setScenes([...scenes, emptyScene()])}>Adicionar cena ({scenes.length}/{MAX_SCENES})</button></fieldset>}
          </>}
          <label>Perfil de geração<select value={profile} onChange={(e) => { setProfile(e.target.value); setTranslatePrompt(e.target.value !== "custom"); }}>{mediaProfiles.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>Tradução do pedido<select value={String(translatePrompt)} onChange={(e) => setTranslatePrompt(e.target.value === "true")}><option value="false">Usar texto original</option><option value="true">Traduzir para inglês com modelo local</option></select></label>
          {translatePrompt && <label>Modelo tradutor<select value={input.model} onChange={(e) => setInput({ ...input, model: e.target.value })}><option value="">qwen2.5-coder:7b</option>{health?.ollama.models.filter(isTextModel).map((model) => <option key={model.name}>{model.name}</option>)}</select></label>}
          {input.kind === "video" && <label>Enquadramento do vídeo<select value={`${input.width}x${input.height}`} onChange={(e) => chooseImagePreset(e.target.value)}><option value="640x352">Paisagem · 640 × 352</option><option value="960x544">Paisagem HD · 960 × 544 (recomendado para roteiro)</option><option value="352x640">Corpo inteiro vertical · 352 × 640</option><option value="544x960">Vertical HD · 544 × 960 (recomendado para roteiro)</option><option value="432x768">Vertical maior · 432 × 768</option><option value="512x512">Quadrado · 512 × 512</option>{!["640x352", "960x544", "352x640", "544x960", "432x768", "512x512"].includes(`${input.width}x${input.height}`) && <option value={`${input.width}x${input.height}`}>Personalizado · {input.width} × {input.height}</option>}</select><small className="field-hint">Descreva a pessoa da cabeça aos pés, com os pés visíveis, e o movimento desejado.{storyMode && input.width * input.height < 960 * 544 ? " No roteiro, prefira 960 × 544 ou 544 × 960: em resoluções baixas o Wan 5B pode gerar faixas de artefatos que se propagam entre as cenas." : ""}</small></label>}
          <label>Prompt negativo<textarea className="compact" value={input.negativePrompt} onChange={(e) => setInput({ ...input, negativePrompt: e.target.value })} rows={3} maxLength={MEDIA_NEGATIVE_PROMPT_MAX} /><small className="character-count">{input.negativePrompt.length.toLocaleString("pt-BR")} / {MEDIA_NEGATIVE_PROMPT_MAX.toLocaleString("pt-BR")} caracteres</small></label>
          {input.kind === "image" && <label>Enquadramento<select value={IMAGE_PRESETS.some((preset) => preset.value === `${input.width}x${input.height}`) ? `${input.width}x${input.height}` : "custom"} onChange={(e) => chooseImagePreset(e.target.value)}>{IMAGE_PRESETS.map((preset) => <option key={preset.value} value={preset.value}>{preset.label}</option>)}<option value="custom" disabled>Personalizado</option></select><small className="field-hint">Para corpo inteiro, experimente 768×1344 e comece com “one person, full-body head-to-toe long shot, both feet visible”.</small></label>}
          {input.kind === "image" && input.prompt.length > 1_000 && <p className="notice">Prompt longo: o ComfyUI o processa em blocos, mas muitos detalhes podem competir com o enquadramento. Para corpo inteiro, teste primeiro uma versão compacta de até aproximadamente 700 caracteres.</p>}
          <div className="field-grid">
            <label>Largura<input type="number" min={input.kind === "image" ? 512 : 256} max={input.kind === "image" ? 1728 : 960} step="16" value={input.width} onChange={(e) => numberField("width", e.target.value)} /></label>
            <label>Altura<input type="number" min={input.kind === "image" ? 512 : 256} max={input.kind === "image" ? 1728 : 960} step="16" value={input.height} onChange={(e) => numberField("height", e.target.value)} /></label>
            {input.kind === "video" && <><label>{storyMode ? "Quadros por cena: automáticos" : "Quadros"}<select disabled={storyMode} value={input.frames} onChange={(e) => numberField("frames", e.target.value)}><option value="33">33 · ~2s a 16 fps</option><option value="65">65 · ~4s a 16 fps</option><option value="81">81 · ~5s a 16 fps</option></select></label><label>{storyMode ? "FPS: fixo no roteiro" : "FPS"}<input type="number" min="8" max="30" disabled={storyMode} value={storyMode ? STORY_FPS : input.fps} onChange={(e) => numberField("fps", e.target.value)} /></label></>}
            {(() => { const fixed = input.kind === "video" && input.speedMode === "fast"; return <><label>{fixed ? "Steps: fixo no Rápido" : "Steps"}<input type="number" min="2" max="60" disabled={fixed} value={fixed ? FAST_SAMPLING.steps : input.steps} onChange={(e) => numberField("steps", e.target.value)} /></label><label>{fixed ? "CFG: fixo no Rápido" : "CFG"}<input type="number" step="0.5" disabled={fixed} value={fixed ? FAST_SAMPLING.cfg : input.cfg} onChange={(e) => numberField("cfg", e.target.value)} /></label></>; })()}
          </div>{input.kind === "image" && <label>Variação da imagem<select value={randomizeImageSeed ? "random" : "fixed"} onChange={(e) => setRandomizeImageSeed(e.target.value === "random")}><option value="random">Nova seed a cada imagem</option><option value="fixed">Seed fixa para reproduzir imagem</option></select></label>}<label>Seed<input type="number" value={input.kind === "image" && randomizeImageSeed ? "" : input.seed} placeholder={input.kind === "image" && randomizeImageSeed ? "Gerada ao iniciar" : undefined} disabled={input.kind === "image" && randomizeImageSeed} onChange={(e) => numberField("seed", e.target.value)} /></label>
          <div className="summary"><div><span>Tipo</span><strong>{input.kind === "image" ? "PNG" : "H.264 MP4"}</strong></div><div><span>Resolução</span><strong>{input.width} × {input.height}</strong></div><div><span>Duração</span><strong>{duration ? `${duration}s` : "—"}</strong></div></div>
        </>}
        {message && <p className="message">{message}</p>}<button className="primary" disabled={submitting || !modeReady}>{submitting ? "Iniciando…" : input.kind === "report" ? "Gerar relatório" : `Gerar ${input.kind === "image" ? "imagem" : "vídeo"}`}</button>
      </form>
      <section className="panel results">
        <div className="section-heading"><div><span className="step">02</span><h2>Resultado</h2></div>{selected && <span className={`status ${selected.status}`}>{labels[selected.status]}</span>}</div>
        <button type="button" className="secondary privacy-toggle" onClick={togglePreview}>{privatePreview ? "Mostrar resultado" : "Ocultar resultado"}</button>
        {privatePreview ? <p className="notice">Resultado e prompts ocultos. Clique em “Mostrar resultado” para visualizar.</p> : !selected ? <div className="empty"><div className="orb" /><h3>Nenhuma execução neste módulo</h3><p>Envie um pedido para começar.</p></div> : <>
          <div style={selected.input.kind === "video" ? { aspectRatio: `${selected.input.width} / ${selected.input.height}` } : undefined} className={`preview ${selected.input.kind === "text" ? "text-preview" : ""} ${(selected.input.kind === "image" || selected.input.kind === "report") && selected.outputs[0] ? "image-preview" : ""}`}>
            {selected.input.kind === "report" && selected.outputs[0] ? <a className="preview-image-link" href={`/api/runs/${selected.id}/outputs/0`} target="_blank" rel="noreferrer" title="Abrir painel original em nova guia"><img src={`/api/runs/${selected.id}/outputs/0`} alt="Painel do relatório" /></a> : selected.input.kind === "character" ? <div className="character-result">{selected.outputs.map((output, index) => <a key={output.filename} href={`/api/runs/${selected.id}/outputs/${index}`} target="_blank" rel="noreferrer"><img src={`/api/runs/${selected.id}/outputs/${index}`} alt={`Vista ${index + 1}`} /></a>)}{selected.textOutput ? <article>{selected.textOutput}</article> : !selected.outputs.length && <div className="rendering"><div className={`orb ${selected.status === "running" ? "active" : ""}`} /><strong>{labels[selected.status]}</strong><span>{selected.progress}% · {selected.currentNode ?? "aguardando"}</span></div>}</div> : selected.textOutput ? <article>{selected.textOutput}</article> : selected.outputs[0] ? selected.input.kind === "image" ? <a className="preview-image-link" href={`/api/runs/${selected.id}/outputs/0`} target="_blank" rel="noreferrer" title="Abrir imagem original em nova guia"><img src={`/api/runs/${selected.id}/outputs/0`} alt="Imagem gerada" /></a> : <video controls autoPlay loop muted src={`/api/runs/${selected.id}/outputs/0`} /> : <div className="rendering"><div className="orb active" /><strong>{labels[selected.status]}</strong><span>{selected.progress}% · {selected.currentNode ?? "aguardando"}</span>{selected.story?.etaSeconds !== undefined && selected.status === "running" && <small>≈ {formatEta(selected.story.etaSeconds)} restantes</small>}</div>}
          </div><div className="progress"><span style={{ width: `${selected.progress}%` }} /></div>
          {selected.status === "running" && selected.outputs[0] && selected.currentNode && <p className="field-hint">{selected.progress}% · {selected.currentNode}{selected.story?.etaSeconds !== undefined ? ` · ≈ ${formatEta(selected.story.etaSeconds)} restantes` : ""}</p>}
          {selected.story && <p className="notice">Roteiro: {selected.story.completedScenes} de {selected.story.scenes.length} cenas concluídas · {selected.story.totalSeconds} s no total{selected.story.partial ? " · vídeo parcial exibido acima" : ""}</p>}
          {(selected.input.kind === "image" || selected.input.kind === "report") && selected.outputs[0] && <div className="preview-actions"><a href={`/api/runs/${selected.id}/outputs/0`} target="_blank" rel="noreferrer">Abrir {selected.input.kind === "image" ? "imagem" : "painel"} original em nova guia</a><span>{selected.outputs[0].metadata?.width && selected.outputs[0].metadata?.height ? `${selected.outputs[0].metadata.width} × ${selected.outputs[0].metadata.height}` : selected.outputs[0].filename}</span></div>}
          <details className="prompt-details">
            <summary>Prompts usados</summary>
            {(selected.input.kind === "image" || selected.input.kind === "video") && <p>Seed usada: {selected.input.seed}</p>}
            <label>Prompt em português brasileiro<textarea readOnly value={selected.input.prompt} rows={5} /></label>
            {selected.story ? selected.story.scenes.map((scene, index) => <label key={index}>Cena {index + 1} · {scene.seconds} s · {sceneLabels[scene.status]}<textarea readOnly value={scene.effectiveAction && scene.effectiveAction !== scene.action ? `${scene.action}\n→ ${scene.effectiveAction}` : scene.action} rows={2} />{(scene.startedFrom || scene.check || scene.checkError) && <small className="scene-check">{[scene.startedFrom && `Início: ${scene.startedFrom}`, scene.requiredView && scene.requiredView !== "any" && `vista planejada: ${facingLabels[scene.requiredView]}`, scene.check && `conferência: ${facingLabels[scene.check.facing] ?? scene.check.facing}, mesmo personagem ${scene.check.sameCharacter}/10, deformação ${scene.check.deformation}/10${scene.check.acceptable ? " ✓" : " ⚠"}`, scene.qualityAttempts && scene.qualityAttempts > 1 && `${scene.qualityAttempts} versões geradas`, scene.checkError && `conferência indisponível: ${scene.checkError}`].filter(Boolean).join(" · ")}</small>}{scene.error && <small className="error">{scene.error}</small>}</label>)
              : (selected.input as Input & { scenes?: Array<string | SceneDraft> }).scenes?.map(toSceneDraft).map((scene, index) => <label key={index}>Cena {index + 1} · {scene.seconds} s<textarea readOnly value={scene.action} rows={2} /></label>)}
            {selected.effectivePrompt && <label>{selected.story ? "Cenário e personagem enviados em todas as cenas" : "Prompt efetivamente enviado ao gerador"}<textarea readOnly value={selected.effectivePrompt} rows={4} /></label>}
            {(selected.input.kind === "image" || selected.input.kind === "video") && <label>Prompt negativo<textarea readOnly className="compact" value={selected.input.negativePrompt || "Nenhum prompt negativo informado."} rows={3} /></label>}
            {selected.effectiveNegativePrompt && <label>Prompt negativo enviado ao gerador<textarea readOnly className="compact" value={selected.effectiveNegativePrompt} rows={3} /></label>}
            {selected.input.kind !== "character" && <button type="button" className="secondary" onClick={() => reuseRun(selected)}>Reutilizar no formulário</button>}
          </details>
          {selected.input.kind === "report" && selected.outputs[1] && <div className="report-output">
            <div className="report-links"><a href={`/api/runs/${selected.id}/outputs/1`} download>Baixar planilha (XLSX)</a><a href={`/api/runs/${selected.id}/outputs/0`} download>Baixar painel (PNG)</a></div>
            <article>{selected.textOutput}</article>
          </div>}
          <div className="metrics"><div><span>Tempo</span><strong>{selected.elapsedSeconds ? `${selected.elapsedSeconds}s` : "—"}</strong></div><div><span>Modo</span><strong>{selected.input.kind}</strong></div><div><span>GPU liberada</span><strong>{selected.gpuReleased ? "sim" : "—"}</strong></div></div>
          {selected.error && <p className="error">{selected.error}</p>}{(selected.status === "queued" || (selected.status === "running" && selected.input.kind !== "text" && selected.input.kind !== "report")) && <button className="danger" onClick={() => void fetch(`/api/runs/${selected.id}/interrupt`, { method: "POST" }).then(refresh)}>Interromper</button>}
          {selected.story?.resumable && (selected.status === "error" || selected.status === "interrupted") && <button className="primary" onClick={() => void resumeRun(selected)}>Retomar roteiro</button>}
        </>}
        <div className="history"><h3>Histórico de {input.kind === "image" ? "imagens" : input.kind === "video" ? "vídeos e personagens" : "relatórios"}{history.total > 0 && <small> · {runs.length} de {history.total}</small>}</h3><div className="history-list" ref={historyBox}>{runs.map((run) => <div key={run.id} className={`history-row ${run.id === selected?.id ? "selected" : ""}`}><button type="button" className="history-select" onClick={() => selectRun(run.id)}><span className={`dot ${run.status}`} /><span><strong>{privatePreview ? "Prompt oculto" : `${run.input.prompt.slice(0, 48)}${run.input.prompt.length > 48 ? "…" : ""}`}</strong><small>{run.input.kind === "character" ? "personagem" : run.input.kind === "video" ? "vídeo" : run.input.kind === "image" ? "imagem" : "relatório"} · {new Date(run.createdAt).toLocaleString("pt-BR")}</small></span><b>{run.progress}%</b></button>{!["running", "queued"].includes(run.status) && <button type="button" className="delete-icon" aria-label="Excluir registro" title="Excluir registro" onClick={() => setDeleteTarget(run)}><TrashIcon /></button>}</div>)}<div ref={historyEnd} className="history-end">{history.loadingMore ? "Carregando mais…" : history.hasMore ? "" : runs.length > PAGE_SIZE ? "Fim do histórico" : ""}</div></div></div>
      </section>
      </>}
    </section>
    {input.kind === "text" && <button type="button" className="secondary privacy-toggle chat-privacy" onClick={togglePreview}>{privatePreview ? "Mostrar resultado" : "Ocultar resultado"}</button>}
    {deleteTarget && <ConfirmDelete label={privatePreview ? "Este registro" : deleteTarget.input.prompt.slice(0, 100)} onCancel={() => setDeleteTarget(undefined)} onConfirm={() => removeRun(deleteTarget)} />}
  </main>;
}
