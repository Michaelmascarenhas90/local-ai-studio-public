import { readFile } from "node:fs/promises";
import type { VideoTuning } from "./tuning.js";

export type MediaInput = { prompt: string; negativePrompt: string; width: number; height: number; steps: number; cfg: number; seed: number };
export type VideoInput = MediaInput & { kind: "video"; frames: number; fps: number };
export type ImageInput = MediaInput & { kind: "image" };
export type IdentityStrength = "soft" | "balanced" | "strong";
export type ImageWorkflowOptions = { referenceImage?: string; identityStrength?: IdentityStrength };
type WorkflowNode = { class_type: string; inputs: Record<string, unknown> };
export type Workflow = Record<string, WorkflowNode>;

/** Fase legível de cada nó e qual nó reporta os passos de amostragem (base do progresso). */
export type NodePhases = { sampler: string; afterSampler: readonly string[]; labels: Record<string, string> };
export const VIDEO_PHASES: NodePhases = {
  sampler: "8",
  afterSampler: ["9", "10", "11", "13", "14", "17", "18"],
  labels: { "1": "carregando modelo", "2": "carregando codificador de texto", "3": "carregando VAE", "4": "preparando modelo", "5": "codificando prompt", "6": "codificando prompt negativo", "7": "preparando quadro inicial", "8": "amostragem", "9": "decodificando quadros", "10": "montando vídeo", "11": "salvando vídeo", "12": "carregando imagem inicial", "13": "separando quadro final", "14": "salvando quadro final", "15": "preparando EasyCache", "16": "aplicando LoRA", "17": "interpolando quadros", "18": "ajustando quadros interpolados" },
};
export const IMAGE_PHASES: NodePhases = {
  sampler: "3",
  afterSampler: ["8", "9"],
  labels: { "3": "amostragem", "4": "carregando modelo", "5": "preparando latente", "6": "codificando prompt", "7": "codificando prompt negativo", "8": "decodificando imagem", "9": "salvando imagem", "10": "carregando referência", "11": "carregando identidade", "12": "aplicando identidade" },
};

export type VideoWorkflowOptions = {
  /** Imagem do diretório de entrada do ComfyUI ou caminho anotado (`pasta/arquivo.png [output]`). */
  startImage?: string;
  filenamePrefix?: string;
  /** Salva em PNG, sem perda, o quadro `index` decodificado, para iniciar a próxima cena. */
  lastFrame?: { index: number; filenamePrefix: string };
  /** Ajustes de desempenho (precisão dos pesos, EasyCache). Ausente = workflow-base intacto. */
  tuning?: VideoTuning;
};

export async function createVideoWorkflow(workflowPath: string, input: VideoInput, runId: string, options: VideoWorkflowOptions = {}): Promise<Workflow> {
  const workflow = await loadWorkflow(workflowPath);
  requireNode(workflow, "5", "CLIPTextEncode").inputs.text = input.prompt;
  requireNode(workflow, "6", "CLIPTextEncode").inputs.text = input.negativePrompt;
  const latent = requireNode(workflow, "7", "Wan22ImageToVideoLatent");
  const interpolate = options.tuning?.interpolate;
  Object.assign(latent.inputs, { width: input.width, height: input.height, length: interpolate ? sourceFrames(input.frames, interpolate) : input.frames });
  if (options.startImage) {
    workflow["12"] = { class_type: "LoadImage", inputs: { image: options.startImage } };
    latent.inputs.start_image = ["12", 0];
  }
  const sampler = requireNode(workflow, "8", "KSampler");
  applySampler(sampler, input);
  let frames: [string, number] = ["9", 0];
  if (options.tuning) {
    const tuning = options.tuning;
    requireNode(workflow, "1", "UNETLoader").inputs.weight_dtype = tuning.weightDtype;
    if (tuning.lora) {
      const shift = requireNode(workflow, "4", "ModelSamplingSD3");
      workflow["16"] = { class_type: "LoraLoaderModelOnly", inputs: { model: shift.inputs.model, lora_name: tuning.lora.name, strength_model: tuning.lora.strength } };
      shift.inputs.model = ["16", 0];
    }
    if (tuning.easyCache !== undefined) {
      workflow["15"] = { class_type: "EasyCache", inputs: { model: sampler.inputs.model, reuse_threshold: tuning.easyCache, start_percent: 0.15, end_percent: 0.95, verbose: false } };
      sampler.inputs.model = ["15", 0];
    }
    if (tuning.sampler) Object.assign(sampler.inputs, { sampler_name: tuning.sampler, ...(tuning.scheduler ? { scheduler: tuning.scheduler } : {}) });
    if (interpolate) {
      requireNode(workflow, "9", "VAEDecode");
      workflow["17"] = { class_type: "RIFE VFI", inputs: { ckpt_name: "rife47.pth", frames: ["9", 0], clear_cache_after_n_frames: 10, multiplier: interpolate, fast_mode: true, ensemble: true, scale_factor: 1, dtype: "float32", torch_compile: false, batch_size: 1 } };
      // Gera um pouco a mais para respeitar o passo de 4 quadros do Wan e corta na contagem pedida.
      workflow["18"] = { class_type: "ImageFromBatch", inputs: { image: ["17", 0], batch_index: 0, length: input.frames } };
      frames = ["18", 0];
    }
  }
  const video = requireNode(workflow, "10", "CreateVideo");
  video.inputs.fps = input.fps;
  video.inputs.images = frames;
  requireNode(workflow, "11", "SaveVideo").inputs.filename_prefix = options.filenamePrefix ?? `local-ai-studio/video_${runId}`;
  if (options.lastFrame) {
    requireNode(workflow, "9", "VAEDecode");
    workflow["13"] = { class_type: "ImageFromBatch", inputs: { image: frames, batch_index: options.lastFrame.index, length: 1 } };
    workflow["14"] = { class_type: "SaveImage", inputs: { images: ["13", 0], filename_prefix: options.lastFrame.filenamePrefix } };
  }
  return workflow;
}

/**
 * Quadros que o Wan precisa gerar para que a interpolação (×`multiplier`) chegue a `frames`:
 * n quadros viram (n − 1)·m + 1, e o Wan só aceita contagens 4k + 1.
 */
export function sourceFrames(frames: number, multiplier: number): number {
  const needed = Math.ceil((frames - 1) / multiplier) + 1;
  return Math.ceil((needed - 1) / 4) * 4 + 1;
}

export async function createImageWorkflow(workflowPath: string, input: ImageInput, runId: string, options: ImageWorkflowOptions = {}): Promise<Workflow> {
  const workflow = await loadWorkflow(workflowPath);
  applySampler(requireNode(workflow, "3", "KSampler"), input);
  Object.assign(requireNode(workflow, "5", "EmptyLatentImage").inputs, { width: input.width, height: input.height });
  requireNode(workflow, "6", "CLIPTextEncode").inputs.text = input.prompt;
  requireNode(workflow, "7", "CLIPTextEncode").inputs.text = input.negativePrompt;
  requireNode(workflow, "9", "SaveImage").inputs.filename_prefix = `local-ai-studio/image_${runId}`;
  if (options.referenceImage) {
    const strength = options.identityStrength ?? "balanced";
    const tuning = {
      soft: { lora: 0.2, weight: 0.35, face: 0.5 },
      balanced: { lora: 0.3, weight: 0.5, face: 0.75 },
      strong: { lora: 0.4, weight: 0.65, face: 1 },
    }[strength];
    workflow["10"] = { class_type: "LoadImage", inputs: { image: options.referenceImage } };
    workflow["11"] = { class_type: "IPAdapterUnifiedLoaderFaceID", inputs: { model: ["4", 0], preset: "FACEID PLUS V2", lora_strength: tuning.lora, provider: "CPU" } };
    workflow["12"] = { class_type: "IPAdapterFaceID", inputs: { model: ["11", 0], ipadapter: ["11", 1], image: ["10", 0], weight: tuning.weight, weight_faceidv2: tuning.face, weight_type: "linear", combine_embeds: "concat", start_at: 0, end_at: 1, embeds_scaling: "V only" } };
    requireNode(workflow, "3", "KSampler").inputs.model = ["12", 0];
  }
  return workflow;
}

export const OUTPAINT_PHASES: NodePhases = {
  sampler: "8",
  afterSampler: ["9", "10"],
  labels: { "1": "carregando modelo", "2": "carregando imagem", "3": "redimensionando", "4": "estendendo a imagem", "5": "preparando área a completar", "6": "codificando prompt", "7": "codificando prompt negativo", "8": "amostragem", "9": "decodificando imagem", "10": "salvando imagem" },
};

/**
 * Outpainting com o mesmo checkpoint SDXL do workflow de imagem: completa a área nova abaixo
 * da imagem (corpo inteiro), preservando a parte original.
 */
export async function createOutpaintWorkflow(imageWorkflowPath: string, input: { image: string; scaledWidth: number; scaledHeight: number; bottom: number; prompt: string; negativePrompt: string; seed: number; steps: number; cfg: number; filenamePrefix: string }): Promise<Workflow> {
  const checkpoint = requireNode(await loadWorkflow(imageWorkflowPath), "4", "CheckpointLoaderSimple").inputs.ckpt_name;
  return {
    "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: checkpoint } },
    "2": { class_type: "LoadImage", inputs: { image: input.image } },
    "3": { class_type: "ImageScale", inputs: { image: ["2", 0], upscale_method: "bicubic", width: input.scaledWidth, height: input.scaledHeight, crop: "disabled" } },
    "4": { class_type: "ImagePadForOutpaint", inputs: { image: ["3", 0], left: 0, top: 0, right: 0, bottom: input.bottom, feathering: 48 } },
    "5": { class_type: "VAEEncodeForInpaint", inputs: { pixels: ["4", 0], vae: ["1", 2], mask: ["4", 1], grow_mask_by: 16 } },
    "6": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: input.prompt } },
    "7": { class_type: "CLIPTextEncode", inputs: { clip: ["1", 1], text: input.negativePrompt } },
    "8": { class_type: "KSampler", inputs: { model: ["1", 0], seed: input.seed, steps: input.steps, cfg: input.cfg, sampler_name: "dpmpp_2m", scheduler: "karras", positive: ["6", 0], negative: ["7", 0], latent_image: ["5", 0], denoise: 1 } },
    "9": { class_type: "VAEDecode", inputs: { samples: ["8", 0], vae: ["1", 2] } },
    "10": { class_type: "SaveImage", inputs: { images: ["9", 0], filename_prefix: input.filenamePrefix } },
  };
}

async function loadWorkflow(path: string): Promise<Workflow> { return JSON.parse(await readFile(path, "utf8")) as Workflow; }
function applySampler(node: WorkflowNode, input: MediaInput): void { Object.assign(node.inputs, { seed: input.seed, steps: input.steps, cfg: input.cfg }); }
function requireNode(workflow: Workflow, id: string, classType: string): WorkflowNode {
  const node = workflow[id];
  if (!node || node.class_type !== classType) throw new Error(`Workflow inválido: nó ${id}/${classType} não encontrado.`);
  return node;
}
