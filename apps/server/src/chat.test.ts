import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildModelMessages, ChatStore, compactionPlan, contextUsage, KEEP_RECENT, liveMessages, needsCompaction, readOllamaStream, titleFrom, type ChatMessage, type Conversation } from "./chat.js";

const message = (index: number, size = 20): ChatMessage => ({ id: `m${index}`, role: index % 2 ? "assistant" : "user", content: `${index} ${"x".repeat(size)}`, createdAt: "2000-01-01T00:00:00.000Z" });
const conversation = (count: number, size = 20, numCtx = 16_384): Conversation => ({ id: "c", title: "t", model: "qwen3:8b", preset: "general", think: false, numCtx, createdAt: "", updatedAt: "", messages: Array.from({ length: count }, (_, index) => message(index, size)) });

test("título curto a partir da primeira mensagem", () => {
  assert.equal(titleFrom("  Como   faço um roteiro?  "), "Como faço um roteiro?");
  assert.equal(titleFrom("a".repeat(80)).length, 58);
});

test("contexto: perfil + resumo + só as mensagens após o trecho resumido", () => {
  const chat = conversation(10);
  chat.summary = { content: "resumo da conversa de teste", coversUntil: "m3", messageCount: 4, createdAt: "" };
  assert.deepEqual(liveMessages(chat).map((item) => item.id), ["m4", "m5", "m6", "m7", "m8", "m9"]);
  const sent = buildModelMessages(chat, ["Comece pela conclusão e use exemplos curtos."]);
  assert.equal(sent[0]!.role, "system");
  assert.match(sent[0]!.content, /português do Brasil/);
  assert.match(sent[0]!.content, /complementam o perfil fixo/i);
  assert.match(sent[0]!.content, /Comece pela conclusão/);
  assert.match(sent[0]!.content, /conversa de teste/);
  assert.equal(sent.length, 7);
});

test("compacta só acima de 75% do contexto e preserva as mensagens recentes", () => {
  assert.equal(needsCompaction(conversation(20, 20)), false, "conversa curta não compacta");
  const big = conversation(20, 3_000, 16_384); // ~20k tokens estimados
  assert.equal(needsCompaction(big), true);
  const plan = compactionPlan(big)!;
  assert.equal(plan.toSummarize.length, 20 - KEEP_RECENT);
  assert.equal(plan.coversUntil, `m${20 - KEEP_RECENT - 1}`);
  big.summary = { content: "resumo", coversUntil: plan.coversUntil, messageCount: plan.toSummarize.length, createdAt: "" };
  assert.ok(contextUsage(big).tokens < 16_384 * 0.75);
  assert.equal(compactionPlan(conversation(KEEP_RECENT)), undefined, "nada a resumir com poucas mensagens");
});

test("lê NDJSON do Ollama mesmo quebrado no meio da linha", async () => {
  const text = '{"message":{"thinking":"hm"}}\n{"message":{"content":"Ol"}}\n{"message":{"content":"á"}}\n{"done":true,"eval_count":2}';
  const parts = [text.slice(0, 10), text.slice(10, 47), text.slice(47)];
  const stream = new ReadableStream<Uint8Array>({ start(controller) { for (const part of parts) controller.enqueue(new TextEncoder().encode(part)); controller.close(); } });
  const chunks = []; for await (const chunk of readOllamaStream(stream)) chunks.push(chunk);
  assert.deepEqual(chunks.map((chunk) => chunk.message?.content ?? chunk.message?.thinking ?? chunk.done), ["hm", "Ol", "á", true]);
});

test("armazenamento: uma conversa por arquivo, modo 600, recarrega e exclui", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-chats-"));
  try {
    const store = new ChatStore(directory); await store.load();
    const chat = await store.create({ model: "qwen3:8b", preset: "coder", think: true });
    chat.messages.push(message(0)); await store.save(chat);
    assert.equal((await stat(join(directory, `${chat.id}.json`))).mode & 0o777, 0o600);
    const reloaded = new ChatStore(directory); await reloaded.load();
    assert.equal(reloaded.get(chat.id)?.messages.length, 1);
    assert.equal(reloaded.list()[0]?.preset, "coder");
    assert.equal(await reloaded.delete(chat.id), true);
    assert.equal(reloaded.list().length, 0);
    assert.equal(reloaded.get(chat.id), undefined);
    const deleted = JSON.parse(await readFile(join(directory, `${chat.id}.json`), "utf8"));
    assert.ok(deleted.deletedAt);
    const restarted = new ChatStore(directory); await restarted.load();
    assert.equal(restarted.list().length, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("API: transmite raciocínio e resposta, regenera, edita, interrompe e resume conversas longas (Ollama simulado)", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-chat-api-"));
  const requests: any[] = []; let slow = false; let unloads = 0;
  const ollama = createServer(async (req, res) => {
    let body = ""; for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : {};
    if (req.url === "/api/show") return void res.end(JSON.stringify({ capabilities: ["completion", "thinking"] }));
    if (req.url === "/api/ps") return void res.end(JSON.stringify({ models: [] }));
    if (req.url === "/api/generate") { unloads++; return void res.end("{}"); }
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [{ name: "qwen3:8b", size: 1 }] }));
    if (req.url === "/api/chat") {
      requests.push(json);
      if (!json.stream) return void res.end(JSON.stringify({ message: { content: "RESUMO: usuário planeja um vídeo." } }));
      res.setHeader("content-type", "application/x-ndjson");
      const words = slow ? Array(200).fill("palavra ") : ["Olá", ", ", "mundo"];
      res.write(`${JSON.stringify({ message: { thinking: "pensando" } })}\n`);
      for (const word of words) { if (res.destroyed) return; res.write(`${JSON.stringify({ message: { content: word } })}\n`); if (slow) await new Promise((r) => setTimeout(r, 20)); }
      return void res.end(`${JSON.stringify({ done: true, prompt_eval_count: 30, eval_count: 3, eval_duration: 1e8 })}\n`);
    }
    res.statusCode = 404; res.end("{}");
  });
  ollama.listen(0, "127.0.0.1"); await once(ollama, "listening");
  const reserve = createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening");
  const port = (reserve.address() as { port: number }).port; await new Promise<void>((resolve) => reserve.close(() => resolve()));
  const env = { ...process.env, PORT: String(port), OLLAMA_HTTP_URL: `http://127.0.0.1:${(ollama.address() as { port: number }).port}`, RUNS_FILE: join(directory, "runs.json"), METRICS_FILE: join(directory, "metrics.txt"), CHATS_DIR: join(directory, "chats"), CHAT_NUM_CTX: "4096", GPU_CRITICAL_TEMP_C: "500", RAM_CRITICAL_MIB: "1" };
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: process.cwd(), env, stdio: "ignore" });
  const api = `http://127.0.0.1:${port}`;
  const json = (path: string, method = "GET", body?: unknown) => fetch(`${api}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const stream = async (id: string, body: unknown, abortAfterMs?: number) => {
    const controller = new AbortController();
    if (abortAfterMs) setTimeout(() => controller.abort(), abortAfterMs);
    const response = await fetch(`${api}/api/chats/${id}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: controller.signal });
    const events: any[] = [];
    try { for (const block of (await response.text()).split("\n\n")) if (block.startsWith("data: ")) events.push(JSON.parse(block.slice(6))); } catch { /* interrompido */ }
    return { status: response.status, events };
  };
  try {
    for (let attempt = 0; attempt < 50; attempt++) { if (await fetch(`${api}/api/chats`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    const directiveResponse = await json("/api/chat-directives", "POST", { name: "Forma de responder", content: "Responda sempre em listas.", enabled: true });
    assert.equal(directiveResponse.status, 201);
    const directive = await directiveResponse.json() as any;
    const updatedDirective = await json(`/api/chat-directives/${directive.id}`, "PATCH", { content: "Comece pela conclusão e use exemplos curtos." });
    assert.equal(updatedDirective.status, 200);
    const listedDirectives = await (await json("/api/chat-directives")).json() as any;
    assert.equal(listedDirectives.directives.length, 1);
    assert.equal(listedDirectives.directives[0].name, "Forma de responder");
    const created = await (await json("/api/chats", "POST", { model: "qwen3:8b", preset: "screenwriter", think: true })).json() as any;

    const first = await stream(created.id, { content: "Mensagem de integração" });
    assert.equal(first.status, 200);
    assert.deepEqual(first.events.filter((e) => e.type === "content").map((e) => e.text), ["Olá", ", ", "mundo"]);
    assert.ok(first.events.some((e) => e.type === "thinking"));
    const done = first.events.at(-1);
    assert.equal(done.type, "done"); assert.equal(done.message.content, "Olá, mundo"); assert.equal(done.message.thinking, "pensando");
    assert.equal(done.message.stats.tokensPerSecond, 30);
    assert.equal(requests[0].think, true); assert.equal(requests[0].options.num_ctx, 4096); assert.equal(requests[0].keep_alive, "10m");
    assert.match(requests[0].messages[0].content, /roteirista/i);
    assert.match(requests[0].messages[0].content, /complementam o perfil fixo/i);
    assert.match(requests[0].messages[0].content, /Comece pela conclusão/);

    let saved = await (await json(`/api/chats/${created.id}`)).json() as any;
    assert.equal(saved.title, "Mensagem de integração");
    assert.equal(saved.messages.length, 2);

    // Regenerar substitui a última resposta; editar descarta o que veio depois.
    await stream(created.id, { regenerate: true });
    saved = await (await json(`/api/chats/${created.id}`)).json() as any;
    assert.equal(saved.messages.length, 2);
    await stream(created.id, { content: "Mensagem editada", editFrom: saved.messages[0].id });
    saved = await (await json(`/api/chats/${created.id}`)).json() as any;
    assert.deepEqual(saved.messages.map((m: any) => m.content), ["Mensagem editada", "Olá, mundo"]);

    // Interromper guarda a resposta parcial marcada como interrompida.
    slow = true;
    await stream(created.id, { content: "Continue" }, 300);
    await new Promise((r) => setTimeout(r, 300));
    saved = await (await json(`/api/chats/${created.id}`)).json() as any;
    const stopped = saved.messages.at(-1);
    assert.equal(stopped.stopped, true); assert.ok(stopped.content.length > 0 && stopped.content.length < 200 * 8);
    slow = false;

    // Conversa longa: com contexto de 4096 tokens, mensagens grandes disparam o resumo automático.
    for (let index = 0; index < 4; index++) await stream(created.id, { content: `Detalhe ${index}: ${"descrição longa ".repeat(150)}` });
    saved = await (await json(`/api/chats/${created.id}`)).json() as any;
    assert.ok(saved.summary, "deve ter resumido o início");
    assert.match(saved.summary.content, /RESUMO/);
    assert.ok(saved.usage.tokens < 4096);
    const lastStreamed = requests.filter((r) => r.stream).at(-1);
    assert.match(lastStreamed.messages[0].content, /Resumo do início/);

    const file = JSON.parse(await readFile(join(directory, "chats", `${created.id}.json`), "utf8"));
    assert.equal(file.messages.length, saved.messages.length);
    assert.equal((await json(`/api/chats/${created.id}`, "DELETE")).status, 204);
    assert.equal((await json(`/api/chats/${created.id}`)).status, 404);
    assert.equal(unloads, 0, "o chat não descarrega o modelo entre mensagens");
  } finally {
    child.kill("SIGTERM"); await once(child, "exit");
    await new Promise<void>((resolve) => ollama.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
