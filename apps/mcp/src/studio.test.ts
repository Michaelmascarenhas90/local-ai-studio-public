import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { isTerminal, isVideo, OUTPUT_DIR, outputPath, summarizeRun, type Run } from "./studio.js";

const base: Run = { id: "00000000-0000-4000-8000-000000000001", status: "running", progress: 41.6, input: { kind: "image", prompt: "test object" }, createdAt: "2000-01-01T00:00:00.000Z", outputs: [] };

test("estados terminais", () => {
  assert.equal(isTerminal("completed"), true);
  assert.equal(isTerminal("error"), true);
  assert.equal(isTerminal("interrupted"), true);
  assert.equal(isTerminal("running"), false);
  assert.equal(isTerminal("queued"), false);
});

test("vídeo pela metadata ou pela extensão", () => {
  assert.equal(isVideo({ filename: "a.png", subfolder: "x", metadata: { kind: "video" } }), true);
  assert.equal(isVideo({ filename: "story_1.mp4", subfolder: "x" }), true);
  assert.equal(isVideo({ filename: "image_1.png", subfolder: "x", metadata: { kind: "image" } }), false);
});

test("caminho do arquivo dentro da pasta de saída", () => {
  assert.equal(outputPath({ filename: "image_1.png", subfolder: "local-ai-studio" }), join(OUTPUT_DIR, "local-ai-studio", "image_1.png"));
});

test("resumo de execução em andamento orienta a acompanhar", () => {
  const text = summarizeRun({ ...base, currentNode: "KSampler" });
  assert.match(text, /running, 42%/);
  assert.match(text, /Fase atual: KSampler/);
  assert.match(text, /chame get_run/);
});

test("resumo de execução concluída traz prompt e arquivo, sem pedir acompanhamento", () => {
  const text = summarizeRun({ ...base, status: "completed", progress: 100, effectivePrompt: "test object, warm", outputs: [{ filename: "image_1.png", subfolder: "local-ai-studio" }] });
  assert.match(text, /Prompt enviado: test object, warm/);
  assert.match(text, /Arquivo: .*local-ai-studio\/image_1\.png/);
  assert.doesNotMatch(text, /get_run/);
});

test("resumo de erro traz a causa", () => {
  assert.match(summarizeRun({ ...base, status: "error", error: "GPU acima de 87 °C" }), /Erro: GPU acima de 87 °C/);
});
