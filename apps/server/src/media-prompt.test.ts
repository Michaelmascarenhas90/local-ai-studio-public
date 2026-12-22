import assert from "node:assert/strict";
import test from "node:test";
import { inputSchema } from "./input-schema.js";
import { applyProfile, profileStyles } from "./media-prompt.js";

test("perfil personalizado preserva o pedido e fotografia acrescenta o estilo", () => {
  const prompt = "uma paisagem na praia";
  assert.equal(applyProfile(prompt, "custom"), prompt);
  assert.equal(applyProfile(prompt, "realistic"), `${prompt}, ${profileStyles.realistic}`);
});

test("imagem e vídeo aceitam somente os quatro perfis disponíveis", () => {
  const image = {
    kind: "image", prompt: "uma paisagem", width: 1024,
    height: 1024, steps: 20, cfg: 7, seed: 42,
  };
  const video = {
    kind: "video", prompt: "uma paisagem", width: 640,
    height: 352, frames: 33, fps: 16, steps: 20, cfg: 7, seed: 42,
  };
  for (const input of [image, video]) {
    for (const profile of ["custom", "anime", "adventure", "realistic"]) {
      assert.equal(inputSchema.safeParse({ ...input, profile }).success, true);
    }
    assert.equal(inputSchema.safeParse({ ...input, profile: "descontinuado" }).success, false);
  }
});
