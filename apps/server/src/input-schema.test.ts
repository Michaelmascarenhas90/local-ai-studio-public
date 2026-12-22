import assert from "node:assert/strict";
import test from "node:test";
import { inputSchema, MEDIA_NEGATIVE_PROMPT_MAX, MEDIA_PROMPT_MAX, REFERENCE_IMAGE_MAX_BYTES } from "./input-schema.js";

const imageInput = (prompt: string, negativePrompt = "", width = 1024, height = 1024) => ({
  kind: "image" as const,
  prompt,
  negativePrompt,
  width,
  height,
  steps: 20,
  cfg: 7,
  seed: 42,
});

test("aceita prompts detalhados de mídia", () => {
  const parsed = inputSchema.safeParse(imageInput("p".repeat(5_000), "n".repeat(4_000)));
  assert.equal(parsed.success, true);
});

test("aceita os limites exatos e recusa cargas maiores", () => {
  assert.equal(inputSchema.safeParse(imageInput("p".repeat(MEDIA_PROMPT_MAX), "n".repeat(MEDIA_NEGATIVE_PROMPT_MAX))).success, true);
  assert.equal(inputSchema.safeParse(imageInput("p".repeat(MEDIA_PROMPT_MAX + 1))).success, false);
  assert.equal(inputSchema.safeParse(imageInput("prompt válido", "n".repeat(MEDIA_NEGATIVE_PROMPT_MAX + 1))).success, false);
});

test("aceita retrato SDXL para corpo inteiro", () => {
  assert.equal(inputSchema.safeParse(imageInput("adulto de corpo inteiro", "", 832, 1216)).success, true);
  assert.equal(inputSchema.safeParse(imageInput("retrato vertical equilibrado", "", 768, 1344)).success, true);
  assert.equal(inputSchema.safeParse(imageInput("retrato vertical", "", 704, 1408)).success, true);
});

test("recusa imagem acima do orçamento de pixels ou proporção 3:1", () => {
  assert.equal(inputSchema.safeParse(imageInput("pixels demais", "", 1216, 1216)).success, false);
  assert.equal(inputSchema.safeParse(imageInput("estreita demais", "", 512, 1728)).success, false);
});

test("valida referência de identidade e aplica fidelidade equilibrada por padrão", () => {
  const upload = { name: "pessoa.jpg", contentBase64: "YQ==" };
  const parsed = inputSchema.parse({ ...imageInput("retrato"), referenceImage: upload });
  assert.equal(parsed.kind === "image" && parsed.identityStrength, "balanced");
  assert.equal(inputSchema.safeParse({ ...imageInput("retrato"), referenceImage: upload, referenceImageId: "5dfdfe6a-bd85-40ed-951a-2534a552adbd" }).success, false);
  assert.equal(inputSchema.safeParse({ ...imageInput("retrato"), identityStrength: "maximum" }).success, false);
  assert.equal(inputSchema.safeParse({ ...imageInput("retrato"), referenceImage: { ...upload, contentBase64: "a".repeat(Math.ceil(REFERENCE_IMAGE_MAX_BYTES * 4 / 3) + 17) } }).success, false);
});

test("aceita 60 passos e até 20 cenas, recusa excesso e cenas vazias", () => {
  const input = { ...imageInput("cenário comum"), kind: "video", width: 352, height: 640, frames: 17, fps: 16, steps: 60, scenes: Array(20).fill("Um barco se move.") };
  assert.equal(inputSchema.safeParse(input).success, true);
  assert.equal(inputSchema.safeParse({ ...input, steps: 61 }).success, false);
  assert.equal(inputSchema.safeParse({ ...input, scenes: Array(21).fill("cena") }).success, false);
  assert.equal(inputSchema.safeParse({ ...input, scenes: [" "] }).success, false);
});

test("roteiro: aceita cenas de 1 a 3 s, converte texto antigo e fixa 30 fps", () => {
  const base = { ...imageInput("cenário comum"), kind: "video", width: 640, height: 352, frames: 33, fps: 16, steps: 20 };
  const parsed = inputSchema.parse({ ...base, scenes: ["Cena antiga em texto", { action: "Acena", seconds: 3 }] });
  assert.equal(parsed.kind === "video" && parsed.fps, 30);
  assert.deepEqual(parsed.kind === "video" && parsed.scenes, [{ action: "Cena antiga em texto", seconds: 1 }, { action: "Acena", seconds: 3 }]);
  assert.equal(inputSchema.safeParse({ ...base, scenes: [{ action: "Longa demais", seconds: 4 }] }).success, false);
  const single = inputSchema.parse({ ...base, scenes: [] });
  assert.equal(single.kind === "video" && single.fps, 16);
});

test("vídeo aceita 960×544 e 544×960, mas recusa área acima de 768×768", () => {
  const video = (width: number, height: number) => ({ ...imageInput("cenário"), kind: "video", width, height, frames: 33, fps: 16 });
  assert.equal(inputSchema.safeParse(video(960, 544)).success, true);
  assert.equal(inputSchema.safeParse(video(544, 960)).success, true);
  assert.equal(inputSchema.safeParse(video(768, 768)).success, true);
  assert.equal(inputSchema.safeParse(video(960, 768)).success, false);
  assert.equal(inputSchema.safeParse(video(976, 352)).success, false);
});
