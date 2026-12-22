import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { CharacterStore, extractFrame, mediaSize, normalizeUpload, outpaintPlan, thumbnailBase64, viewImageSize } from "./characters.js";

const exec = promisify(execFile);

test("plano de corpo inteiro: estende retratos, ignora imagens já altas", () => {
  assert.deepEqual(outpaintPlan(1024, 1024), { scaledWidth: 704, scaledHeight: 704, bottom: 704 });
  assert.deepEqual(outpaintPlan(1344, 768), { scaledWidth: 704, scaledHeight: 400, bottom: 1008 });
  assert.equal(outpaintPlan(704, 1408), undefined);
  assert.deepEqual(viewImageSize(704, 1408), { width: 768, height: 1344 });
  assert.deepEqual(viewImageSize(1344, 768), { width: 1344, height: 768 });
});

test("imagens: normaliza anexo, recusa arquivo inválido, mede, extrai quadro e gera miniatura", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-character-"));
  try {
    const source = join(directory, "source.jpg");
    await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x200", "-frames:v", "1", source]);
    const png = join(directory, "view.png");
    await normalizeUpload(await import("node:fs/promises").then((fs) => fs.readFile(source)), png);
    assert.deepEqual(await mediaSize(png), { width: 320, height: 200 });
    await assert.rejects(normalizeUpload(Buffer.from("não é imagem"), join(directory, "bad.png")), /imagem válida/);
    const video = join(directory, "turn.mp4");
    await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=160x96:r=16", "-frames:v", "20", "-pix_fmt", "yuv420p", video]);
    await extractFrame(video, 10, join(directory, "frame.png"));
    assert.deepEqual(await mediaSize(join(directory, "frame.png")), { width: 160, height: 96 });
    const thumb = Buffer.from(await thumbnailBase64(png, 100), "base64");
    assert.equal(thumb.readUInt32BE(16), 100);
    assert.equal(Buffer.from(await thumbnailBase64(video, 64, 5), "base64").readUInt32BE(16), 64);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("armazenamento de personagens: modo 600, recarga e exclusão", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-characters-"));
  try {
    const store = new CharacterStore(directory); await store.load();
    const character = await store.create("Personagem A", "10000000-0000-4000-8000-000000000001");
    character.views.front = { file: "local-ai-studio/characters/x/front.png", source: "image", createdAt: "" };
    await store.save(character);
    assert.equal((await stat(join(directory, `${character.id}.json`))).mode & 0o777, 0o600);
    const reloaded = new CharacterStore(directory); await reloaded.load();
    assert.equal(reloaded.get(character.id)?.views.front?.source, "image");
    assert.equal((await reloaded.delete(character.id))?.name, "Personagem A");
    assert.equal(reloaded.list().length, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
