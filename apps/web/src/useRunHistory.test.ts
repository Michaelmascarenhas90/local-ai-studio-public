import assert from "node:assert/strict";
import test from "node:test";
import { mergeWindow } from "./useRunHistory.ts";

const run = (id: string, minute: number) => ({ id, createdAt: `2000-01-01T10:${String(minute).padStart(2, "0")}:00.000Z` });

test("atualização mantém os registros mais antigos já carregados pela rolagem", () => {
  const loaded = [run("e", 5), run("d", 4), run("c", 3), run("b", 2), run("a", 1)];
  // Janela nova de 3 itens com uma execução nova no topo: "c" sai da janela mas continua na lista.
  const fresh = [run("f", 6), run("e", 5), run("d", 4)];
  assert.deepEqual(mergeWindow(loaded, fresh).map((item) => item.id), ["f", "e", "d", "c", "b", "a"]);
});

test("excluídos dentro da janela somem; progresso atualizado vem da janela nova", () => {
  const loaded = [{ ...run("c", 3), progress: 10 }, run("b", 2), run("a", 1)];
  const fresh = [{ ...run("c", 3), progress: 60 }, run("a", 1)];
  const merged = mergeWindow(loaded, fresh);
  assert.deepEqual(merged.map((item) => item.id), ["c", "a"]);
  assert.equal((merged[0] as { progress: number }).progress, 60);
  assert.deepEqual(mergeWindow(loaded, []), [], "histórico vazio");
});
