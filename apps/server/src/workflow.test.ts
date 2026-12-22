import { aiRoot } from "./local-paths.js";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { createImageWorkflow, createVideoWorkflow, sourceFrames } from "./workflow.js";

test("personaliza vídeo sem trocar o modelo", async () => {
  const workflow = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), {
    kind: "video", prompt: "teste positivo", negativePrompt: "teste negativo", width: 640, height: 352, frames: 65, fps: 16, steps: 20, cfg: 5, seed: 42,
  }, "run-1");
  assert.equal(workflow["7"]?.inputs.length, 65);
  assert.equal(workflow["11"]?.inputs.filename_prefix, "local-ai-studio/video_run-1");
  assert.equal(workflow["1"]?.inputs.unet_name, "wan2.2_ti2v_5B_fp16.safetensors");
});

test("personaliza imagem sem trocar o checkpoint", async () => {
  const workflow = await createImageWorkflow(join(aiRoot, "workflows/sdxl-phase05-api.json"), {
    kind: "image", prompt: "imagem de teste", negativePrompt: "texto", width: 1024, height: 1024, steps: 20, cfg: 7, seed: 43,
  }, "run-2");
  assert.equal(workflow["6"]?.inputs.text, "imagem de teste");
  assert.equal(workflow["9"]?.inputs.filename_prefix, "local-ai-studio/image_run-2");
  assert.equal(workflow["4"]?.inputs.ckpt_name, "sd_xl_base_1.0.safetensors");
});

test("aplica FaceID à imagem de referência sem substituir prompt e checkpoint", async () => {
  const workflow = await createImageWorkflow(join(aiRoot, "workflows/sdxl-phase05-api.json"), {
    kind: "image", prompt: "retrato de teste", negativePrompt: "texto", width: 832, height: 1216, steps: 24, cfg: 7, seed: 44,
  }, "face-1", { referenceImage: "local-ai-studio/referencia.png", identityStrength: "balanced" });
  assert.deepEqual(workflow["3"]?.inputs.model, ["12", 0]);
  assert.equal(workflow["10"]?.inputs.image, "local-ai-studio/referencia.png");
  assert.deepEqual(workflow["11"]?.inputs, { model: ["4", 0], preset: "FACEID PLUS V2", lora_strength: 0.3, provider: "CPU" });
  assert.equal(workflow["12"]?.inputs.weight_faceidv2, 0.75);
  assert.equal(workflow["6"]?.inputs.text, "retrato de teste");
});

test("liga a imagem inicial ao latent do Wan e aceita 60 passos", async () => {
  const workflow = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), {
    kind: "video", prompt: "objeto em movimento", negativePrompt: "texto", width: 640, height: 352, frames: 17, fps: 16, steps: 60, cfg: 5, seed: 42,
  }, "reference-test", { startImage: "local-ai-studio/reference.png" });
  assert.equal(workflow["12"]?.inputs.image, "local-ai-studio/reference.png");
  assert.deepEqual(workflow["7"]?.inputs.start_image, ["12", 0]);
  assert.equal(workflow["8"]?.inputs.steps, 60);
  assert.equal(workflow["13"], undefined);
});

test("salva o quadro final sem perda para encadear a próxima cena", async () => {
  const workflow = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), {
    kind: "video", prompt: "Action: acena", negativePrompt: "", width: 640, height: 352, frames: 61, fps: 30, steps: 20, cfg: 5, seed: 7,
  }, "story", { startImage: "local-ai-studio/story_x/frame_01_00001_.png [output]", filenamePrefix: "local-ai-studio/story_x/raw_02", lastFrame: { index: 60, filenamePrefix: "local-ai-studio/story_x/frame_02" } });
  assert.deepEqual(workflow["13"], { class_type: "ImageFromBatch", inputs: { image: ["9", 0], batch_index: 60, length: 1 } });
  assert.deepEqual(workflow["14"]?.inputs, { images: ["13", 0], filename_prefix: "local-ai-studio/story_x/frame_02" });
  assert.equal(workflow["11"]?.inputs.filename_prefix, "local-ai-studio/story_x/raw_02");
  assert.equal(workflow["10"]?.inputs.fps, 30);
});

test("aplica pesos fp8 e EasyCache só quando configurados", async () => {
  const base = { kind: "video" as const, prompt: "teste", negativePrompt: "", width: 960, height: 544, frames: 61, fps: 30, steps: 20, cfg: 5, seed: 1 };
  const plain = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), base, "plain");
  assert.equal(plain["1"]?.inputs.weight_dtype, "default");
  assert.equal(plain["15"], undefined);
  const tuned = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), base, "tuned", { tuning: { weightDtype: "fp8_e4m3fn", easyCache: 0.2 } });
  assert.equal(tuned["1"]?.inputs.weight_dtype, "fp8_e4m3fn");
  assert.deepEqual(tuned["15"]?.inputs.model, ["4", 0]);
  assert.equal(tuned["15"]?.inputs.reuse_threshold, 0.2);
  assert.deepEqual(tuned["8"]?.inputs.model, ["15", 0]);
});

test("FastWan e interpolação: LoRA antes do shift, sampler trocado, RIFE e corte na contagem pedida", async () => {
  const base = { kind: "video" as const, prompt: "teste", negativePrompt: "", width: 960, height: 544, frames: 61, fps: 30, steps: 4, cfg: 1, seed: 1 };
  const workflow = await createVideoWorkflow(join(aiRoot, "workflows/wan22-ti2v-5b-phase06-api.json"), base, "fast", {
    tuning: { weightDtype: "fp8_e4m3fn", lora: { name: "fast.safetensors", strength: 1 }, sampler: "euler", scheduler: "simple", interpolate: 2 },
    lastFrame: { index: 60, filenamePrefix: "story/frame" },
  });
  assert.deepEqual(workflow["16"]?.inputs.model, ["1", 0]);
  assert.deepEqual(workflow["4"]?.inputs.model, ["16", 0]);
  assert.equal(workflow["8"]?.inputs.sampler_name, "euler");
  assert.equal(workflow["7"]?.inputs.length, 33);
  assert.equal(workflow["17"]?.class_type, "RIFE VFI");
  assert.deepEqual(workflow["18"]?.inputs, { image: ["17", 0], batch_index: 0, length: 61 });
  assert.deepEqual(workflow["10"]?.inputs.images, ["18", 0]);
  assert.deepEqual(workflow["13"]?.inputs.image, ["18", 0]);
});

test("calcula quadros de origem válidos para o Wan antes da interpolação", () => {
  assert.equal(sourceFrames(61, 2), 33);
  assert.equal(sourceFrames(33, 2), 17);
  assert.equal(sourceFrames(91, 3), 33);
});
