import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { IdentityReference, View } from "./vision.js";

const exec = promisify(execFile);

export type ViewSource = "image" | "upload" | "generated" | "outpaint";
/** `file`: caminho relativo ao diretório de saída do ComfyUI (servido por `/api/characters/:id/views/:view`). */
/** `check`: última conferência da vista pelo juiz (✓/⚠ na ficha). */
export type CharacterViewFile = { file: string; source: ViewSource; createdAt: string; check?: { ok: boolean; summary: string; checkedAt: string } };
export type Character = {
  id: string; name: string; baseRunId?: string; createdAt: string; updatedAt: string;
  /** Aparência em inglês descrita pelo modelo de visão; entra no prompt de todas as cenas. */
  description?: string;
  /** Cenário da imagem base (só para gerar as outras vistas no mesmo lugar). */
  setting?: string;
  fullBody?: boolean; analyzedAt?: string;
  /** Cores da roupa e do cabelo extraídas da frente: referência objetiva de identidade para o juiz. */
  reference?: IdentityReference;
  views: Partial<Record<View, CharacterViewFile>>;
};

export const newCharacterSchema = z.object({ name: z.string().trim().min(1).max(80), baseRunId: z.string().uuid() });
export const updateCharacterSchema = z.object({ name: z.string().trim().min(1).max(80).optional(), description: z.string().trim().min(10).max(1_200).optional() });
export const uploadViewSchema = z.object({ contentBase64: z.string().min(1).max(28_000_000) });

/** Personagens em arquivos separados (`<id>.json`, modo 600), gravados de forma atômica e em série. */
export class CharacterStore {
  private readonly characters = new Map<string, Character>();
  private writes = new Map<string, Promise<void>>();
  constructor(private readonly directory: string) {}

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const file of await readdir(this.directory)) {
      if (!file.endsWith(".json")) continue;
      try { const character = JSON.parse(await readFile(join(this.directory, file), "utf8")) as Character; this.characters.set(character.id, character); }
      catch (error) { console.error(`Personagem ilegível ignorado: ${file}`, error); }
    }
  }

  list(): Character[] { return [...this.characters.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)); }
  get(id: string): Character | undefined { return this.characters.get(id); }

  async create(name: string, baseRunId: string): Promise<Character> {
    const now = new Date().toISOString();
    const character: Character = { id: randomUUID(), name, baseRunId, createdAt: now, updatedAt: now, views: {} };
    this.characters.set(character.id, character);
    await this.save(character);
    return character;
  }

  async save(character: Character): Promise<void> {
    character.updatedAt = new Date().toISOString();
    const file = join(this.directory, `${character.id}.json`);
    const next = (this.writes.get(character.id) ?? Promise.resolve()).then(async () => {
      await writeFile(`${file}.tmp`, `${JSON.stringify(character, null, 2)}\n`, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    }).catch((error) => console.error("Falha ao salvar o personagem:", error));
    this.writes.set(character.id, next);
    return next;
  }

  async delete(id: string): Promise<Character | undefined> {
    const character = this.characters.get(id);
    if (!character) return undefined;
    this.characters.delete(id);
    await this.writes.get(id);
    this.writes.delete(id);
    await rm(join(this.directory, `${id}.json`), { force: true });
    return character;
  }
}

/** Pasta das imagens do personagem, relativa ao diretório de saída. */
export function characterFolder(id: string): string { return `local-ai-studio/characters/${id}`; }

/** Nome novo a cada versão: evita cache do navegador ao substituir uma vista. */
export function viewFileName(view: View, extension = "png"): string { return `${view}_${Date.now()}.${extension}`; }

/** Converte qualquer imagem anexada em PNG (valida que é imagem e remove metadados). */
export async function normalizeUpload(bytes: Buffer, output: string): Promise<void> {
  const temp = `${output}.upload`;
  await writeFile(temp, bytes, { mode: 0o600 });
  try {
    await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", temp, "-frames:v", "1", "-vf", "scale='if(gt(iw,ih),min(1536,iw),-2)':'if(gt(iw,ih),-2,min(1536,ih))'", "-map_metadata", "-1", "-y", output], { timeout: 30_000, maxBuffer: 1024 * 1024 });
  } catch { throw new Error("O arquivo anexado não é uma imagem válida."); }
  finally { await rm(temp, { force: true }); }
}

/** Dimensões de uma imagem (ou vídeo) via ffprobe. */
export async function mediaSize(file: string): Promise<{ width: number; height: number }> {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", file], { timeout: 15_000 });
  const [width, height] = stdout.trim().split("x").map(Number);
  if (!width || !height) throw new Error("Não foi possível ler as dimensões da imagem.");
  return { width, height };
}

/** Miniatura PNG em base64 (lado maior ≤ `maxSide`), para o modelo de visão gastar pouca VRAM. Aceita vídeo + índice de quadro. */
export async function thumbnailBase64(file: string, maxSide = 448, frame?: number): Promise<string> {
  const select = frame === undefined ? [] : [`select=eq(n\\,${frame})`];
  const filter = [...select, `scale='if(gt(iw,ih),min(${maxSide},iw),-2)':'if(gt(iw,ih),-2,min(${maxSide},ih))'`].join(",");
  const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vf", filter, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"], { encoding: "buffer", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.toString("base64");
}

/** Extrai um quadro do vídeo em PNG, na resolução original. */
export async function extractFrame(video: string, frame: number, output: string): Promise<void> {
  await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", video, "-vf", `select=eq(n\\,${frame})`, "-frames:v", "1", "-y", output], { timeout: 30_000, maxBuffer: 1024 * 1024 });
}

/** Vistas no SDXL na mesma orientação da imagem base (cortes por vista recortam menos). */
export function viewImageSize(width: number, height: number): { width: number; height: number } {
  return width >= height ? { width: 1344, height: 768 } : { width: 768, height: 1344 };
}

/**
 * Outpainting para corpo inteiro: escala a imagem para a largura do retrato SDXL 704×1408 e estende
 * para baixo. Retorna `undefined` quando a imagem já ocupa quase toda a altura (nada a estender).
 */
export function outpaintPlan(width: number, height: number): { scaledWidth: number; scaledHeight: number; bottom: number } | undefined {
  const scaledWidth = 704;
  const scaledHeight = Math.min(1408, Math.round(height * scaledWidth / width / 8) * 8);
  const bottom = 1408 - scaledHeight;
  return bottom < 256 ? undefined : { scaledWidth, scaledHeight, bottom };
}

/** Espelha a imagem na horizontal: um perfil vira o perfil do lado oposto, com o mesmo personagem. */
export async function mirrorImage(source: string, output: string): Promise<void> {
  await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", source, "-vf", "hflip", "-frames:v", "1", "-y", output], { timeout: 30_000, maxBuffer: 1024 * 1024 });
}

/** Lados múltiplos de 28 (patch do qwen2.5vl): o modelo devolve coordenadas exatamente nessa grade. */
export function visionSize(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const snap = (value: number) => Math.max(56, Math.floor(value * scale / 28) * 28);
  return { width: snap(width), height: snap(height) };
}

/** Imagem (ou região dela) redimensionada para o modelo de visão, em PNG base64. */
export async function visionImage(file: string, target: { width: number; height: number }, region?: { x: number; y: number; width: number; height: number }): Promise<string> {
  const filters = [...(region ? [`crop=${region.width}:${region.height}:${region.x}:${region.y}`] : []), `scale=${target.width}:${target.height}:flags=lanczos`];
  const { stdout } = await exec("ffmpeg", ["-nostdin", "-v", "error", "-i", file, "-vf", filters.join(","), "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"], { encoding: "buffer", timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return stdout.toString("base64");
}
