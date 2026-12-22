import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("API: histórico paginado por cursor, sem repetir nem pular registros, com filtros", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-history-"));
  const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  // 12 execuções; as duas últimas no mesmo instante (o id desempata).
  const stored = Array.from({ length: 12 }, (_, n) => ({ id: id(n), status: n === 11 ? "running" : "completed", progress: 0, outputs: [], createdAt: new Date(Date.UTC(2026, 10, 19, 10, Math.min(n, 10))).toISOString(), input: { kind: n === 1 ? "character" : n % 3 === 0 ? "image" : "video", prompt: `run ${n}` } }));
  await writeFile(join(directory, "runs.json"), JSON.stringify(stored));
  const reserve = createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening");
  const port = (reserve.address() as { port: number }).port; await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: process.cwd(), env: { ...process.env, PORT: String(port), RUNS_FILE: join(directory, "runs.json"), METRICS_FILE: join(directory, "m.txt"), CHATS_DIR: join(directory, "chats"), CHARACTERS_DIR: join(directory, "characters"), OLLAMA_HTTP_URL: "http://127.0.0.1:9", COMFY_HTTP_URL: "http://127.0.0.1:9" }, stdio: "ignore" });
  const api = `http://127.0.0.1:${port}`;
  const get = async (query: string) => (await fetch(`${api}/api/runs${query}`)).json() as Promise<any>;
  try {
    for (let attempt = 0; attempt < 50; attempt++) { if (await fetch(`${api}/api/runs`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    const wrongHost = await new Promise<number>((resolve, reject) => {
      request(`${api}/api/runs`, { headers: { Host: "untrusted.example" } }, (response) => {
        response.resume(); resolve(response.statusCode ?? 0);
      }).on("error", reject).end();
    });
    assert.equal(wrongHost, 403);
    assert.equal((await fetch(`${api}/api/runs`, { headers: { Origin: "https://untrusted.example" } })).status, 403);
    assert.equal((await fetch(`${api}/api/runs`, { headers: { Origin: `http://127.0.0.1:5173` } })).status, 200);
    // Backend reiniciado marca execuções ativas como erro; a lista sem limite continua igual (compatibilidade).
    assert.equal((await get("")).length, 12);

    const seen: string[] = [];
    let cursor: string | null = null; let pages = 0;
    do {
      const page = await get(`?limit=5${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      assert.equal(page.total, 12);
      assert.ok(page.items.length <= 5);
      seen.push(...page.items.map((run: any) => run.id));
      cursor = page.nextCursor; pages++;
    } while (cursor);
    assert.equal(pages, 3, "5 + 5 + 2");
    assert.equal(new Set(seen).size, 12, "nenhum registro repetido ou perdido");
    assert.deepEqual(seen.slice(0, 2), [id(11), id(10)], "mais recente primeiro; empate resolvido pelo id");

    // Cursor de um item excluído continua válido (posição pela ordenação, não pela existência).
    const after = await get(`?limit=5&cursor=${encodeURIComponent(`${stored[7]!.createdAt}|${id(7)}`)}`);
    assert.deepEqual(after.items.map((run: any) => run.id), [id(6), id(5), id(4), id(3), id(2)]);

    const images = await get("?limit=100&kind=image&status=completed");
    assert.deepEqual(images.items.map((run: any) => run.input.kind), ["image", "image", "image", "image"]);
    const combined = await get("?limit=5&kind=video&kind=character");
    assert.equal(combined.total, 8);
    assert.deepEqual(combined.items.map((run: any) => run.id), seen.filter((id) => stored.find((run) => run.id === id)?.input.kind !== "image").slice(0, 5));
    assert.equal((await fetch(`${api}/api/runs?kind=image&kind=invalid`)).status, 400);
    assert.equal((await fetch(`${api}/api/runs?limit=0`)).status, 400);
    assert.equal((await fetch(`${api}/api/runs/${id(7)}`, { method: "DELETE" })).status, 204);
    assert.equal((await get("?limit=5")).total, 11);
    assert.equal((await fetch(`${api}/api/runs/${id(7)}`)).status, 404);
    assert.equal((await fetch(`${api}/api/runs/${id(7)}`, { method: "DELETE" })).status, 404);
    const persisted = JSON.parse(await readFile(join(directory, "runs.json"), "utf8")) as Array<{ id: string; deletedAt?: string }>;
    assert.equal(persisted.some((run) => run.id === id(7)), false);
    const afterDelete = await get(`?limit=5&cursor=${encodeURIComponent(`${stored[7]!.createdAt}|${id(7)}`)}`);
    assert.deepEqual(afterDelete.items.map((run: any) => run.id), [id(6), id(5), id(4), id(3), id(2)]);
  } finally {
    child.kill("SIGTERM"); await once(child, "exit");
    await rm(directory, { recursive: true, force: true });
  }
});
