import { execFile } from "node:child_process";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { STORY_FPS } from "./input-schema.js";

const exec = promisify(execFile);
const FFMPEG_TIMEOUT_MS = 120_000;
const FFMPEG_BUFFER = 1024 * 1024;

/**
 * Quadros de uma cena encadeada. O quadro 0 repete a imagem inicial (referência ou último
 * quadro da cena anterior) e é descartado; mantemos os quadros 1..keep, e `keep` é o índice
 * do quadro final, que inicia a próxima cena. O Wan exige comprimento 4n+1.
 */
export function sceneFrames(seconds: number, fps = STORY_FPS): { generate: number; keep: number } {
  const keep = seconds * fps;
  return { keep, generate: Math.ceil(keep / 4) * 4 + 1 };
}

/** A ação vem antes do cenário: é ela que diferencia as cenas e não deve se diluir no texto base. */
export function buildScenePrompt(action: string, base: string): string {
  return `Action: ${action}\nSetting and characters: ${base}`;
}

/** Remove o quadro inicial repetido e fixa a duração exata da cena a 30 fps. */
export async function normalizeScene(source: string, output: string, keep: number, signal?: AbortSignal): Promise<void> {
  await exec("ffmpeg", [
    "-nostdin", "-v", "error", "-i", source, "-an",
    "-vf", `trim=start_frame=1:end_frame=${keep + 1},setpts=N/(${STORY_FPS}*TB)`,
    "-r", String(STORY_FPS), "-frames:v", String(keep),
    "-c:v", "libx264", "-crf", "17", "-preset", "medium", "-threads", "2", "-pix_fmt", "yuv420p", "-y", output,
  ], { signal, timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_BUFFER });
}

/** Concatena trechos já normalizados sem recodificar e publica o MP4 por rename (nunca incompleto). */
export async function concatScenes(files: string[], output: string, signal?: AbortSignal): Promise<void> {
  if (!files.length) throw new Error("Nenhuma cena concluída para montar.");
  const directory = await mkdtemp(join(dirname(output), ".concat-"));
  try {
    const list = join(directory, "list.txt");
    await writeFile(list, files.map((file) => `file '${file.replaceAll("'", "'\\''")}'`).join("\n"));
    const temp = join(directory, "final.mp4");
    await exec("ffmpeg", ["-nostdin", "-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", "-y", temp], { signal, timeout: FFMPEG_TIMEOUT_MS, maxBuffer: FFMPEG_BUFFER });
    signal?.throwIfAborted();
    await rename(temp, output);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Ajusta a referência ao quadro do vídeo com recorte centralizado. Margens (pretas ou desfocadas)
 * criam costuras que o Wan transforma em artefatos nas bordas, propagados pelo encadeamento.
 */
export async function fitReference(file: string, width: number, height: number): Promise<Buffer> {
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},format=rgb24`;
  const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vf", filter, "-frames:v", "1", "-threads", "2", "-f", "image2pipe", "-vcodec", "png", "pipe:1"], { encoding: "buffer", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout;
}
