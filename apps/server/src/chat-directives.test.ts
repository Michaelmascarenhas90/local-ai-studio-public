import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ChatDirectiveStore } from "./chat-directives.js";

test("diretrizes gerais: cria, lista, edita, ativa e persiste", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-directives-"));
  const file = join(directory, "chat-directives.json");
  try {
    const store = new ChatDirectiveStore(file); await store.load();
    const first = await store.create({ name: "Formato", content: "Comece pela conclusão.", enabled: true });
    await store.create({ name: "Idioma", content: "Responda em português.", enabled: false });
    assert.deepEqual(store.activeContents(), ["Comece pela conclusão."]);

    const updated = await store.update(first.id, { content: "Comece pela conclusão e seja breve." });
    assert.equal(updated?.content, "Comece pela conclusão e seja breve.");
    assert.equal((await stat(file)).mode & 0o777, 0o600);

    const reloaded = new ChatDirectiveStore(file); await reloaded.load();
    assert.equal(reloaded.list().length, 2);
    assert.deepEqual(reloaded.activeContents(), ["Comece pela conclusão e seja breve."]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
