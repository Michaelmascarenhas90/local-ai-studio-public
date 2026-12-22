import { aiRoot } from "./local-paths.js";
/**
 * Modos de geração de vídeo (Wan 2.2 TI2V 5B). Cada modo é um conjunto de ajustes aplicado ao
 * workflow-base em `~/ai/workflows` sem editá-lo.
 */
import { access } from "node:fs/promises";
import { join } from "node:path";

export const WEIGHT_DTYPES = ["default", "fp8_e4m3fn", "fp8_e4m3fn_fast", "fp8_e5m2"] as const;
export type WeightDtype = typeof WEIGHT_DTYPES[number];

export type VideoTuning = {
  /** `weight_dtype` do UNETLoader. fp8 reduz os pesos do Wan 5B de ~10 GB para ~5 GB (menos RAM). */
  weightDtype: WeightDtype;
  /** Limiar do nó EasyCache (reaproveita passos parecidos); ausente = desligado. */
  easyCache?: number;
  /** LoRA aplicado ao Wan (ex.: destilação FastWan de poucos passos), em `~/ai/models/loras`. */
  lora?: { name: string; strength: number };
  /** Sampler/scheduler no lugar dos do workflow-base (modelos destilados pedem euler). */
  sampler?: string; scheduler?: string;
  /** Gera menos quadros e completa com RIFE: 2 = metade dos quadros gerados. */
  interpolate?: number;
};

export const VIDEO_MODES = ["fast", "quality", "original"] as const;
export type VideoMode = typeof VIDEO_MODES[number];

export const FASTWAN_LORA = "Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors";
/** O modo Rápido usa um modelo destilado: passos e CFG são fixos (outros valores degradam o vídeo). */
export const FAST_SAMPLING = { steps: 4, cfg: 1 } as const;

export const MODE_TUNING: Record<VideoMode, VideoTuning> = {
  fast: { weightDtype: "fp8_e4m3fn", lora: { name: FASTWAN_LORA, strength: 1 }, sampler: "euler", scheduler: "simple", interpolate: 2 },
  quality: { weightDtype: "fp8_e4m3fn", easyCache: 0.2 },
  original: { weightDtype: "default" },
};

export const MODE_LABELS: Record<VideoMode, string> = { fast: "Rápido", quality: "Qualidade", original: "Original" };

/** Flags do ComfyUI gerenciado. SageAttention vale para todos os modos (atenção ~10% mais rápida). */
export function comfyExtraArgs(env: NodeJS.ProcessEnv = process.env): string {
  return env.COMFY_EXTRA_ARGS?.trim() ?? "--use-sage-attention";
}

/** Ajustes de um modo, com as variáveis `COMFY_*` de ambiente sobrescrevendo (para experimentos). */
export function tuningFor(mode: VideoMode, env: NodeJS.ProcessEnv = process.env): VideoTuning {
  return { ...MODE_TUNING[mode], ...videoTuningFromEnv(env) };
}

/** Só os ajustes definidos no ambiente; vazio quando nenhum está definido. */
export function videoTuningFromEnv(env: NodeJS.ProcessEnv = process.env): Partial<VideoTuning> {
  const dtype = env.COMFY_WAN_WEIGHT_DTYPE?.trim();
  if (dtype && !WEIGHT_DTYPES.includes(dtype as WeightDtype)) throw new Error(`COMFY_WAN_WEIGHT_DTYPE inválido: ${dtype}. Use ${WEIGHT_DTYPES.join(", ")}.`);
  const cache = env.COMFY_VIDEO_EASYCACHE?.trim();
  const threshold = cache ? Number(cache) : undefined;
  if (threshold !== undefined && !(threshold > 0 && threshold <= 3)) throw new Error(`COMFY_VIDEO_EASYCACHE inválido: ${cache}. Use um limiar entre 0 e 3 (ex.: 0.2).`);
  const lora = env.COMFY_VIDEO_LORA?.trim();
  const strength = env.COMFY_VIDEO_LORA_STRENGTH?.trim() ? Number(env.COMFY_VIDEO_LORA_STRENGTH) : 1;
  if (lora && !(strength > 0 && strength <= 2)) throw new Error(`COMFY_VIDEO_LORA_STRENGTH inválido: ${env.COMFY_VIDEO_LORA_STRENGTH}. Use um valor entre 0 e 2.`);
  const name = /^[\w.-]+$/;
  const sampler = env.COMFY_VIDEO_SAMPLER?.trim(); const scheduler = env.COMFY_VIDEO_SCHEDULER?.trim();
  for (const [key, value] of [["COMFY_VIDEO_LORA", lora], ["COMFY_VIDEO_SAMPLER", sampler], ["COMFY_VIDEO_SCHEDULER", scheduler]] as const) {
    if (value && !name.test(value)) throw new Error(`${key} inválido: ${value}.`);
  }
  const interpolateText = env.COMFY_VIDEO_INTERPOLATE?.trim();
  const interpolate = interpolateText ? Number(interpolateText) : undefined;
  if (interpolate !== undefined && !(Number.isInteger(interpolate) && interpolate >= 2 && interpolate <= 4)) throw new Error(`COMFY_VIDEO_INTERPOLATE inválido: ${interpolateText}. Use 2, 3 ou 4.`);
  return {
    ...(dtype ? { weightDtype: dtype as WeightDtype } : {}),
    ...(threshold !== undefined ? { easyCache: threshold } : {}),
    ...(lora ? { lora: { name: lora, strength } } : {}),
    ...(sampler ? { sampler } : {}), ...(scheduler ? { scheduler } : {}),
    ...(interpolate ? { interpolate } : {}),
  };
}

/**
 * O modo Rápido depende de arquivos fora do Git: o LoRA FastWan e o custom node de interpolação
 * (ComfyUI-Frame-Interpolation, com `ckpts/rife/rife47.pth`). Sem eles, o ComfyUI recusaria o workflow.
 */
export async function missingForFastMode(env: NodeJS.ProcessEnv = process.env): Promise<string[]> {
  const models = env.COMFY_MODELS_DIR ?? join(aiRoot, "models");
  const nodes = env.COMFY_CUSTOM_NODES_DIR ?? join(aiRoot, "apps/ComfyUI/custom_nodes");
  const required = [
    { label: `LoRA ${FASTWAN_LORA}`, path: join(models, "loras", FASTWAN_LORA) },
    { label: "custom node ComfyUI-Frame-Interpolation com rife47.pth", path: join(nodes, "ComfyUI-Frame-Interpolation", "ckpts", "rife", "rife47.pth") },
  ];
  const missing = await Promise.all(required.map(async ({ label, path }) => access(path).then(() => undefined, () => label)));
  return missing.filter((label): label is string => Boolean(label));
}

/** Linha legível para métricas e histórico: identifica com que ajustes cada execução rodou. */
export function describeTuning(tuning: VideoTuning, launchArgs = comfyExtraArgs()): string {
  return [
    `pesos ${tuning.weightDtype === "default" ? "fp16" : tuning.weightDtype}`,
    tuning.easyCache !== undefined ? `EasyCache ${tuning.easyCache}` : "sem EasyCache",
    ...(tuning.lora ? [`LoRA ${tuning.lora.name} (${tuning.lora.strength})`] : []),
    ...(tuning.sampler ? [`sampler ${tuning.sampler}${tuning.scheduler ? `/${tuning.scheduler}` : ""}`] : []),
    ...(tuning.interpolate ? [`interpolação RIFE ×${tuning.interpolate}`] : []),
    launchArgs ? `ComfyUI ${launchArgs}` : "ComfyUI sem flags extras",
  ].join(", ");
}

export function formatPhases(phases: Record<string, number> | undefined): string {
  if (!phases) return "";
  return Object.entries(phases).filter(([, seconds]) => seconds >= 0.1).sort((a, b) => b[1] - a[1]).map(([label, seconds]) => `${label} ${seconds.toFixed(1)} s`).join(", ");
}
