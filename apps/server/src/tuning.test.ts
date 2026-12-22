import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { comfyExtraArgs, describeTuning, FASTWAN_LORA, formatPhases, missingForFastMode, tuningFor, videoTuningFromEnv } from "./tuning.js";
import { inputSchema } from "./input-schema.js";

test("cada modo tem seus ajustes e o ambiente só sobrescreve o que define", () => {
  assert.deepEqual(tuningFor("original", {}), { weightDtype: "default" });
  assert.deepEqual(tuningFor("quality", {}), { weightDtype: "fp8_e4m3fn", easyCache: 0.2 });
  assert.deepEqual(tuningFor("fast", {}), { weightDtype: "fp8_e4m3fn", lora: { name: FASTWAN_LORA, strength: 1 }, sampler: "euler", scheduler: "simple", interpolate: 2 });
  assert.deepEqual(tuningFor("quality", { COMFY_VIDEO_EASYCACHE: "0.3" }), { weightDtype: "fp8_e4m3fn", easyCache: 0.3 });
  assert.deepEqual(videoTuningFromEnv({}), {});
});

test("valida variáveis de ambiente e recusa valores inseguros", () => {
  assert.deepEqual(videoTuningFromEnv({ COMFY_VIDEO_LORA: "fast.safetensors", COMFY_VIDEO_SAMPLER: "euler", COMFY_VIDEO_INTERPOLATE: "2" }), { lora: { name: "fast.safetensors", strength: 1 }, sampler: "euler", interpolate: 2 });
  assert.throws(() => videoTuningFromEnv({ COMFY_WAN_WEIGHT_DTYPE: "int4" }), /COMFY_WAN_WEIGHT_DTYPE/);
  assert.throws(() => videoTuningFromEnv({ COMFY_VIDEO_EASYCACHE: "abc" }), /COMFY_VIDEO_EASYCACHE/);
  assert.throws(() => videoTuningFromEnv({ COMFY_VIDEO_LORA: "../x.safetensors" }), /COMFY_VIDEO_LORA/);
  assert.throws(() => videoTuningFromEnv({ COMFY_VIDEO_INTERPOLATE: "1" }), /COMFY_VIDEO_INTERPOLATE/);
});

test("SageAttention é o padrão do ComfyUI gerenciado; o ambiente pode trocar ou desligar", () => {
  assert.equal(comfyExtraArgs({}), "--use-sage-attention");
  assert.equal(comfyExtraArgs({ COMFY_EXTRA_ARGS: "" }), "");
  assert.equal(comfyExtraArgs({ COMFY_EXTRA_ARGS: "--fast fp16_accumulation" }), "--fast fp16_accumulation");
});

test("modo Rápido fixa 4 passos e CFG 1; sem modo, o vídeo continua no Original", () => {
  const base = { kind: "video", prompt: "cena de teste", width: 960, height: 544, frames: 33, fps: 16, steps: 20, cfg: 5, seed: 1 };
  const fast = inputSchema.parse({ ...base, speedMode: "fast" });
  assert.equal(fast.kind === "video" && fast.steps, 4);
  assert.equal(fast.kind === "video" && fast.cfg, 1);
  const legacy = inputSchema.parse(base);
  assert.equal(legacy.kind === "video" && legacy.speedMode, "original");
  assert.equal(legacy.kind === "video" && legacy.steps, 20);
});

test("aponta o que falta para o modo Rápido", async () => {
  const root = await mkdtemp(join(tmpdir(), "fast-mode-"));
  const env = { COMFY_MODELS_DIR: join(root, "models"), COMFY_CUSTOM_NODES_DIR: join(root, "nodes") };
  assert.equal((await missingForFastMode(env)).length, 2);
  await mkdir(join(root, "models", "loras"), { recursive: true });
  await writeFile(join(root, "models", "loras", FASTWAN_LORA), "");
  await mkdir(join(root, "nodes", "ComfyUI-Frame-Interpolation", "ckpts", "rife"), { recursive: true });
  await writeFile(join(root, "nodes", "ComfyUI-Frame-Interpolation", "ckpts", "rife", "rife47.pth"), "");
  assert.deepEqual(await missingForFastMode(env), []);
});

test("descreve ajustes e fases de forma legível", () => {
  assert.equal(describeTuning({ weightDtype: "fp8_e4m3fn", easyCache: 0.2 }, "--use-sage-attention"), "pesos fp8_e4m3fn, EasyCache 0.2, ComfyUI --use-sage-attention");
  assert.equal(describeTuning({ weightDtype: "default" }, ""), "pesos fp16, sem EasyCache, ComfyUI sem flags extras");
  assert.equal(formatPhases({ "amostragem": 150.04, "decodificando quadros": 20, "salvando": 0.01 }), "amostragem 150.0 s, decodificando quadros 20.0 s");
});
