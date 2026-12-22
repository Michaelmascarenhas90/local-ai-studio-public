import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const API_URL = (process.env.STUDIO_API_URL ?? "http://127.0.0.1:3001").replace(/\/$/, "");
export const OUTPUT_DIR = process.env.COMFY_OUTPUT_DIR ?? join(homedir(), "ai", "outputs", "images");
/** Largura das prévias enviadas ao modelo: o PNG original pesa demais para a resposta de uma ferramenta. */
const PREVIEW_WIDTH = 768;

export type OutputFile = { filename: string; subfolder: string; type?: string; metadata?: { kind?: string; width?: number; height?: number } };
export type Run = {
  id: string;
  status: "queued" | "running" | "completed" | "error" | "interrupted";
  progress: number;
  currentNode?: string;
  input: Record<string, unknown> & { kind: string; prompt?: string };
  createdAt: string;
  elapsedSeconds?: number;
  error?: string;
  outputs: OutputFile[];
  textOutput?: string;
  effectivePrompt?: string;
  effectiveNegativePrompt?: string;
  story?: { resumable?: boolean };
};

export class StudioError extends Error {}

export async function api<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: init?.method ?? "GET",
      ...(init?.body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(init.body) } : {}),
    });
  } catch {
    throw new StudioError(`A API do Local AI Studio não respondeu em ${API_URL}. Inicie-a com \`pnpm dev\` (ou \`pnpm --filter @local-ai-studio/server dev\`) em ~/projects/local-ai-studio.`);
  }
  const text = await response.text();
  const payload = text ? safeJson(text) : null;
  if (!response.ok) {
    const record = (payload ?? {}) as { error?: string; message?: string };
    throw new StudioError([record.error, record.message].filter(Boolean).join(" ") || `A API respondeu ${response.status}.`);
  }
  return payload as T;
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

export async function fetchOutput(id: string, index: number): Promise<Buffer> {
  const response = await fetch(`${API_URL}/api/runs/${encodeURIComponent(id)}/outputs/${index}`);
  if (!response.ok) throw new StudioError(`Não foi possível ler o arquivo ${index} da execução ${id}.`);
  return Buffer.from(await response.arrayBuffer());
}

export function isTerminal(status: Run["status"]): boolean {
  return status === "completed" || status === "error" || status === "interrupted";
}

export async function waitForRun(id: string, seconds: number, onProgress?: (run: Run) => void): Promise<Run> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const current = await api<Run>(`/api/runs/${encodeURIComponent(id)}`);
    onProgress?.(current);
    if (isTerminal(current.status) || Date.now() >= deadline) return current;
    await new Promise((resolve) => setTimeout(resolve, Math.min(3000, Math.max(0, deadline - Date.now()))));
  }
}

export function outputPath(output: OutputFile): string {
  return join(OUTPUT_DIR, output.subfolder, output.filename);
}

export function isVideo(output: OutputFile): boolean {
  return output.metadata?.kind === "video" || /\.(mp4|webm|mov|gif)$/i.test(output.filename);
}

export function summarizeRun(current: Run): string {
  const lines = [`Execução ${current.id} (${current.input.kind}): ${current.status}, ${Math.round(current.progress)}%`];
  if (current.currentNode && !isTerminal(current.status)) lines.push(`Fase atual: ${current.currentNode}`);
  if (current.elapsedSeconds !== undefined) lines.push(`Tempo: ${Math.round(current.elapsedSeconds)} s`);
  if (current.error) lines.push(`Erro: ${current.error}`);
  const prompt = current.effectivePrompt ?? current.input.prompt;
  if (prompt) lines.push(`Prompt enviado: ${prompt}`);
  if (current.effectiveNegativePrompt) lines.push(`Prompt negativo: ${current.effectiveNegativePrompt}`);
  for (const output of current.outputs) lines.push(`Arquivo: ${outputPath(output)}`);
  if (current.textOutput) lines.push(`Resposta: ${current.textOutput}`);
  if (current.story?.resumable && current.status !== "completed") lines.push("O roteiro pode ser retomado pela interface (Retomar roteiro).");
  if (!isTerminal(current.status)) lines.push(`Ainda em andamento: chame get_run com id "${current.id}" e waitSeconds para acompanhar.`);
  return lines.join("\n");
}

/** Prévia em JPEG para o modelo ver o resultado. Imagem: 1 quadro; vídeo: início, meio e fim. */
export async function previews(current: Run): Promise<Buffer[]> {
  if (current.status !== "completed") return [];
  const dir = await mkdtemp(join(tmpdir(), "local-ai-studio-mcp-"));
  try {
    const frames: Buffer[] = [];
    for (const [index, output] of current.outputs.entries()) {
      const source = join(dir, `source-${index}-${output.filename}`);
      await writeFile(source, await fetchOutput(current.id, index));
      if (!isVideo(output)) {
        frames.push(await toJpeg(source, join(dir, `preview-${index}.jpg`)));
        continue;
      }
      const duration = await videoDuration(source);
      for (const [n, at] of [0.05, 0.5, 0.95].entries()) {
        frames.push(await toJpeg(source, join(dir, `preview-${index}-${n}.jpg`), duration * at));
      }
    }
    return frames;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function toJpeg(source: string, target: string, seekSeconds?: number): Promise<Buffer> {
  const seek = seekSeconds !== undefined ? ["-ss", seekSeconds.toFixed(2)] : [];
  await run("ffmpeg", ["-v", "error", "-y", ...seek, "-i", source, "-frames:v", "1", "-vf", `scale='min(${PREVIEW_WIDTH},iw)':-2`, "-q:v", "4", target]);
  return readFile(target);
}

async function videoDuration(source: string): Promise<number> {
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", source]);
  const seconds = Number(stdout.trim());
  return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}
