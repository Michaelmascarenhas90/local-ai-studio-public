import { z } from "zod";
import { FAST_SAMPLING, VIDEO_MODES } from "./tuning.js";

export const MEDIA_PROMPT_MAX = 16_000;
export const MEDIA_NEGATIVE_PROMPT_MAX = 8_000;
export const IMAGE_MAX_PIXELS = 1024 * 1024;
/** Área máxima de vídeo (a mesma de 768×768); permite 960×544, mais próximo do 1280×704 nativo do Wan 5B. */
export const VIDEO_MAX_PIXELS = 768 * 768;
export const VIDEO_MAX_DIMENSION = 960;
export const STORY_FPS = 30;
export const STORY_MAX_SCENES = 20;
export const SCENE_SECONDS_MAX = 3;

const dimension = (max: number) => z.number().int().min(256).max(max).refine((n) => n % 16 === 0);
const imageDimension = z.number().int().min(512).max(1_728).refine((n) => n % 16 === 0, "A dimensão deve ser múltipla de 16.");
const mediaBase = z.object({
  profile: z.enum(["custom", "anime", "adventure", "realistic"]).default("custom"),
  translatePrompt: z.boolean().default(false),
  translationModel: z.string().trim().min(1).max(200).default("qwen2.5-coder:7b"),
  prompt: z.string().trim().min(3).max(MEDIA_PROMPT_MAX, `O prompt deve ter no máximo ${MEDIA_PROMPT_MAX.toLocaleString("pt-BR")} caracteres.`),
  negativePrompt: z.string().trim().max(MEDIA_NEGATIVE_PROMPT_MAX, `O prompt negativo deve ter no máximo ${MEDIA_NEGATIVE_PROMPT_MAX.toLocaleString("pt-BR")} caracteres.`).default(""),
  // Mínimo 2: modelos destilados (ex.: FastWan) geram em 3–4 passos com CFG 1.
  steps: z.number().int().min(2).max(60), cfg: z.number().min(1).max(10),
  seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export const REFERENCE_IMAGE_MAX_BYTES = 12 * 1024 * 1024;
const referenceImageUpload = z.object({
  name: z.string().trim().min(1).max(255),
  contentBase64: z.string().min(1).max(Math.ceil(REFERENCE_IMAGE_MAX_BYTES * 4 / 3) + 16),
});

/** Cena do roteiro. Textos simples são aceitos para manter compatível o histórico antigo (cenas de 1 s). */
const sceneSchema = z.preprocess(
  (value) => typeof value === "string" ? { action: value } : value,
  z.object({
    action: z.string().trim().min(3).max(2_000),
    seconds: z.number().int().min(1).max(SCENE_SECONDS_MAX, `Cada cena pode ter no máximo ${SCENE_SECONDS_MAX} segundos.`).default(1),
  }),
);
export type Scene = z.infer<typeof sceneSchema>;

const rawInputSchema = z.discriminatedUnion("kind", [
  mediaBase.extend({
    kind: z.literal("image"), width: imageDimension, height: imageDimension,
    referenceImage: referenceImageUpload.optional(),
    referenceImageId: z.string().uuid().optional(),
    referenceImageName: z.string().trim().min(1).max(255).optional(),
    identityStrength: z.enum(["soft", "balanced", "strong"]).default("balanced"),
  }),
  /** `speedMode`: Rápido (FastWan + RIFE), Qualidade (EasyCache) ou Original; sem o campo, Original (comportamento anterior). */
  mediaBase.extend({ kind: z.literal("video"), speedMode: z.enum(VIDEO_MODES).default("original"), referenceRunId: z.string().uuid().optional(), characterId: z.string().uuid().optional(), scenes: z.array(sceneSchema).max(STORY_MAX_SCENES).default([]), width: dimension(VIDEO_MAX_DIMENSION), height: dimension(VIDEO_MAX_DIMENSION), frames: z.number().int().min(17).max(81).refine((n) => (n - 1) % 4 === 0), fps: z.number().int().min(8).max(30) }),
  z.object({ kind: z.literal("text"), prompt: z.string().trim().min(2).max(8_000), model: z.string().trim().min(1).max(200), systemPrompt: z.string().trim().max(2_000).default("Responda em português brasileiro, com clareza e precisão."), temperature: z.number().min(0).max(2).default(0.7) }),
  /** Tarefas da ficha de personagem (análise, giro 360° para vistas, corpo inteiro): passam pela mesma fila da GPU. */
  z.object({ kind: z.literal("character"), characterId: z.string().uuid(), task: z.enum(["analyze", "views", "body", "verify"]), onlyMissing: z.boolean().default(false), prompt: z.string().trim().min(1).max(200), seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(42) }),
  z.object({ kind: z.literal("report"), prompt: z.string().trim().min(3).max(8_000), model: z.string().trim().min(1).max(200), data: z.string().max(40_000).default(""), temperature: z.number().min(0).max(1).default(0.2), files: z.array(z.object({ name: z.string().min(1).max(255), contentBase64: z.string().min(1).max(28_000_000) })).max(10).default([]), attachmentNames: z.array(z.string()).default([]) }),
]);

export const inputSchema = rawInputSchema.superRefine((input, context) => {
  if (input.kind === "video" && input.width * input.height > VIDEO_MAX_PIXELS) context.addIssue({ code: "custom", path: ["width"], message: "O vídeo deve ter no máximo 589.824 pixels (ex.: 960 × 544 ou 768 × 768) para proteger a VRAM." });
  if (input.kind !== "image") return;
  if (input.referenceImage && input.referenceImageId) context.addIssue({ code: "custom", path: ["referenceImage"], message: "Envie uma nova referência ou reutilize uma anterior, não ambas." });
  if (input.width * input.height > IMAGE_MAX_PIXELS) context.addIssue({ code: "custom", path: ["width"], message: "A imagem deve ter no máximo 1.048.576 pixels. Use um dos presets SDXL." });
  const aspect = Math.max(input.width / input.height, input.height / input.width);
  if (aspect > 3) context.addIssue({ code: "custom", path: ["width"], message: "A proporção máxima permitida é 3:1." });
}).transform((input) => {
  if (input.kind !== "video") return input;
  // O modelo destilado do modo Rápido só funciona com os passos e o CFG para os quais foi treinado.
  const sampling = input.speedMode === "fast" ? FAST_SAMPLING : {};
  return { ...input, ...sampling, ...(input.scenes.length ? { fps: STORY_FPS } : {}) };
});

export type RunInput = z.infer<typeof inputSchema>;
export type VideoRunInput = Extract<RunInput, { kind: "video" }>;
export type CharacterRunInput = Extract<RunInput, { kind: "character" }>;
