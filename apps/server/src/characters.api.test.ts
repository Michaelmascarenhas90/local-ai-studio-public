import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

const exec = promisify(execFile);
const listen = async (handler: (req: IncomingMessage, res: ServerResponse) => void) => {
  const server = createServer(handler); server.listen(0, "127.0.0.1"); await once(server, "listening");
  return { server, port: (server.address() as { port: number }).port };
};
const readBody = async (req: IncomingMessage) => { let body = ""; for await (const chunk of req) body += chunk; return body ? JSON.parse(body) : {}; };

test("API: personagem (análise, giro 360°, anexo, corpo) e roteiro com corte por vista e conferência visual (serviços simulados)", { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-character-api-"));
  const outputDir = join(directory, "outputs"); await mkdir(join(outputDir, "local-ai-studio"), { recursive: true });
  const baseId = "10000000-0000-4000-8000-000000000002";
  await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=128x128", "-frames:v", "1", join(outputDir, "local-ai-studio", "base.png")]);
  const runsFile = join(directory, "runs.json");
  await writeFile(runsFile, JSON.stringify([{ id: baseId, status: "completed", progress: 100, input: { kind: "image", prompt: "personagem A" }, createdAt: new Date().toISOString(), outputs: [{ filename: "base.png", subfolder: "local-ai-studio", type: "output" }] }]));
  const clips = new Map<number, string>();
  const clipWith = async (frames: number) => {
    if (!clips.has(frames)) { const file = join(directory, `clip_${frames}.mp4`); await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=128x64:r=30", "-frames:v", String(frames), "-pix_fmt", "yuv420p", file]); clips.set(frames, file); }
    return clips.get(frames)!;
  };

  // ComfyUI simulado: grava vídeos, quadros finais e imagens conforme os nós do workflow.
  const workflows: any[] = []; const histories: Record<string, unknown> = {};
  const comfy = await listen(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/system_stats" || req.url === "/free" || req.url === "/interrupt") return void res.end("{}");
    if (req.url === "/queue") return void res.end('{"queue_running":[],"queue_pending":[]}');
    if (req.url === "/prompt") {
      const workflow = (await readBody(req)).prompt; workflows.push(workflow);
      const id = String(workflows.length);
      const save = async (prefix: string, extension: string, source: string) => {
        const subfolder = dirname(prefix); const filename = `${basename(prefix)}_00001_.${extension}`;
        await mkdir(join(outputDir, subfolder), { recursive: true }); await copyFile(source, join(outputDir, subfolder, filename));
        return { filename, subfolder, type: "output" };
      };
      const outputs: Record<string, unknown> = {};
      if (workflow["11"]) outputs["11"] = { images: [await save(workflow["11"].inputs.filename_prefix, "mp4", await clipWith(workflow["7"].inputs.length))] };
      if (workflow["14"]) outputs["14"] = { images: [await save(workflow["14"].inputs.filename_prefix, "png", join(outputDir, "local-ai-studio", "base.png"))] };
      if (workflow["9"]?.class_type === "SaveImage") outputs["9"] = { images: [await save(workflow["9"].inputs.filename_prefix, "png", join(outputDir, "local-ai-studio", "base.png"))] };
      if (workflow["4"]?.class_type === "ImagePadForOutpaint") outputs["10"] = { images: [await save(workflow["10"].inputs.filename_prefix, "png", join(outputDir, "local-ai-studio", "base.png"))] };
      histories[id] = { outputs, status: { status_str: "success" } };
      return void res.end(JSON.stringify({ prompt_id: id }));
    }
    if (req.url?.startsWith("/history/")) { const id = req.url.split("/").pop()!; return void res.end(JSON.stringify(histories[id] ? { [id]: histories[id] } : {})); }
    res.statusCode = 404; res.end("{}");
  });

  // Ollama simulado: responde conforme o esquema pedido (análise, giro, plano de vistas, conferência).
  // Juiz simulado: a localização sempre acha a pessoa; os atributos saem de uma fila preparada a cada etapa.
  const FRONT = { face: "front", noseDirection: "none", upperColor: "red", lowerColor: "blue", hairColor: "white", wholeBody: true, photo: true, deformation: 0 };
  const attributeQueue: any[] = [];
  const visionCalls: any[] = [];
  const ollama = await listen(async (req, res) => {
    const body = await readBody(req);
    if (req.url === "/api/tags") return void res.end(JSON.stringify({ models: [{ name: "qwen2.5vl:7b", size: 1, capabilities: ["completion", "vision"] }, { name: "qwen3:8b", size: 1, capabilities: ["completion", "thinking"] }] }));
    if (req.url === "/api/show") return void res.end(JSON.stringify({ capabilities: body.model === "qwen3:8b" ? ["completion", "thinking"] : ["completion", "vision"] }));
    if (req.url === "/api/ps") return void res.end('{"models":[]}');
    if (req.url === "/api/generate") return void res.end("{}");
    const required: string[] = body.format?.required ?? [];
    let content: unknown = {};
    if (required.includes("description")) content = { description: "A figure in a red jacket. The figure is facing the camera.", setting: "Plain studio wall.", fullBody: false, facing: "front" };
    if (required.includes("box")) { visionCalls.push({ box: true, keepAlive: body.keep_alive }); content = { found: true, box: [100, 50, 300, 480] }; }
    if (required.includes("face")) { visionCalls.push({ attributes: true, keepAlive: body.keep_alive }); content = attributeQueue.shift() ?? FRONT; }
    if (required.includes("views")) { assert.equal(body.think, false, "planejamento sem raciocínio"); content = { views: ["back", "front"] }; }
    if (!required.includes("box") && !required.includes("face")) visionCalls.push({ other: true, keepAlive: body.keep_alive });
    res.end(JSON.stringify({ message: { content: JSON.stringify(content) } }));
  });

  const reserve = await listen(() => undefined); const port = reserve.port; await new Promise<void>((resolve) => reserve.server.close(() => resolve()));
  const env = { ...process.env, PORT: String(port), COMFY_HTTP_URL: `http://127.0.0.1:${comfy.port}`, COMFY_WS_URL: `ws://127.0.0.1:${comfy.port}`, COMFY_OUTPUT_DIR: outputDir, OLLAMA_HTTP_URL: `http://127.0.0.1:${ollama.port}`, RUNS_FILE: runsFile, METRICS_FILE: join(directory, "metrics.txt"), CHATS_DIR: join(directory, "chats"), CHARACTERS_DIR: join(directory, "characters"), GPU_PAUSE_TEMP_C: "500", GPU_RESUME_TEMP_C: "490", GPU_CRITICAL_TEMP_C: "500", RAM_LOW_MIB: "1", RAM_CRITICAL_MIB: "1", FAN_MIN_RPM: "1" };
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: process.cwd(), env, stdio: "ignore" });
  const api = `http://127.0.0.1:${port}`;
  const call = async (path: string, method = "GET", body?: unknown) => { const response = await fetch(`${api}${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: response.status, json: response.headers.get("content-type")?.includes("json") ? await response.json() as any : undefined }; };
  const idle = async (id: string) => { for (let i = 0; i < 300; i++) { const character = (await call(`/api/characters/${id}`)).json; if (!character.busy) return character; await new Promise((r) => setTimeout(r, 100)); } throw new Error("tarefa não terminou"); };
  const finished = async (id: string) => { for (let i = 0; i < 400; i++) { const run = (await call(`/api/runs/${id}`)).json; if (run.gpuReleased && !["queued", "running"].includes(run.status)) return run; await new Promise((r) => setTimeout(r, 100)); } throw new Error("execução não terminou"); };
  try {
    for (let attempt = 0; attempt < 50; attempt++) { if (await fetch(`${api}/api/characters`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); }
    assert.equal((await call("/api/health")).json.hardware !== undefined, true);

    // 1. Criar a partir da imagem: copia a frente e analisa a aparência.
    const created = await call("/api/characters", "POST", { name: "Personagem A", baseRunId: baseId });
    assert.equal(created.status, 201);
    let character = await idle(created.json.id);
    assert.match(character.description, /red jacket/); assert.equal(character.fullBody, false); assert.equal(character.views.front.source, "image");
    assert.equal(character.description.includes("camera"), false, "pose e direção não entram na aparência");
    assert.equal(character.setting, "Plain studio wall.");
    assert.equal((await call(`/api/characters/${character.id}/views/front`)).status, 200);

    // 2. Costas e laterais: candidatas no SDXL conferidas em lote; o perfil errado volta na 2ª rodada e o outro lado é espelho.
    const beforeViews = workflows.length;
    // Rodada 1: costas certas, perfil de frente (reprovado); rodada 2: perfil de lado (nariz para a direita).
    attributeQueue.push({ ...FRONT, face: "hidden" }, { ...FRONT }, { ...FRONT, face: "side", noseDirection: "right" });
    assert.equal((await call(`/api/characters/${character.id}/tasks`, "POST", { task: "views" })).status, 202);
    assert.equal((await call(`/api/characters/${character.id}/tasks`, "POST", { task: "views" })).status, 409, "uma tarefa por vez");
    character = await idle(character.id);
    const viewWorkflows = workflows.slice(beforeViews);
    assert.equal(viewWorkflows.length, 3, "costas + perfil na 1ª rodada, perfil refeito na 2ª");
    assert.match(viewWorkflows[0]["6"].inputs.text, /view from behind:1.5.*red jacket.*Plain studio/);
    assert.match(viewWorkflows[2]["6"].inputs.text, /side profile/);
    assert.match(viewWorkflows[0]["7"].inputs.text, /close-up, portrait/);
    assert.notEqual(viewWorkflows[2]["3"].inputs.seed, viewWorkflows[1]["3"].inputs.seed);
    assert.deepEqual(["back", "left", "right"].map((view) => character.views[view]?.source), ["generated", "generated", "generated"]);
    assert.equal(attributeQueue.length, 0, "cada candidata passou pelo juiz");
    assert.equal(visionCalls.at(-1).keepAlive, 0, "o modelo de visão sai da GPU ao fim do lote");
    assert.equal(character.views.back.check.ok, true);
    assert.match(character.views.left.check.summary, /^espelho:/);
    const viewRun = (await call("/api/runs")).json.find((run: any) => run.input.kind === "character" && run.input.task === "views");
    assert.equal(viewRun.progress, 100);
    assert.match(viewRun.textOutput, /Vista de costas aprovada \(rosto oculto, roupa red\/blue/);
    // Só as que faltam: com as três vistas presentes, nada é gerado.
    const beforeMissing = workflows.length;
    await call(`/api/characters/${character.id}/tasks`, "POST", { task: "views", onlyMissing: true });
    character = await idle(character.id);
    assert.equal(workflows.length, beforeMissing);

    // 3. Anexar uma vista e gerar o corpo inteiro (outpainting SDXL), que reanalisa a frente.
    const png = (await readFile(join(outputDir, "local-ai-studio", "base.png"))).toString("base64");
    assert.equal((await call(`/api/characters/${character.id}/views/right`, "PUT", { contentBase64: png })).json.views.right.source, "upload");
    assert.equal((await call(`/api/characters/${character.id}/views/left`, "PUT", { contentBase64: Buffer.from("x").toString("base64") })).status, 400);
    await call(`/api/characters/${character.id}/tasks`, "POST", { task: "body" });
    character = await idle(character.id);
    const outpaint = workflows.at(-1);
    assert.equal(outpaint["4"].class_type, "ImagePadForOutpaint"); assert.equal(outpaint["4"].inputs.bottom, 704);
    assert.equal(character.views.front.source, "outpaint");
    const taskRuns = (await call("/api/runs")).json.filter((run: any) => run.input.kind === "character");
    assert.equal(taskRuns.length, 4, "cada tarefa aparece no histórico");

    // 4. Roteiro com personagem: plano [costas, frente]; cena 1 deformada e refeita; cena 2 corta para a frente.
    attributeQueue.push({ ...FRONT, face: "hidden", deformation: 8 }, { ...FRONT, face: "hidden" }, { ...FRONT });
    const before = workflows.length;
    const story = await call("/api/runs", "POST", { kind: "video", prompt: "Estúdio de teste", negativePrompt: "", width: 640, height: 352, steps: 20, cfg: 5, seed: 42, frames: 17, fps: 16, characterId: character.id, scenes: [{ action: "Dá um passo", seconds: 1 }, { action: "Levanta a mão", seconds: 1 }] });
    assert.equal(story.status, 202);
    const run = await finished(story.json.id);
    assert.equal(run.status, "completed", run.error);
    const scenes = workflows.slice(before);
    assert.equal(scenes.length, 3, "cena 1 em duas versões + cena 2");
    assert.match(scenes[0]["12"].inputs.image, /view_back\.png \[output\]$/);
    assert.deepEqual(scenes.map((w: any) => w["8"].inputs.seed), [42, 42 + 7_919, 42]);
    assert.match(scenes[2]["12"].inputs.image, /view_front\.png \[output\]$/);
    assert.match(scenes[0]["5"].inputs.text, /Character appearance \(keep identical in every shot\): A figure/);
    const [first, second] = run.story.scenes;
    assert.deepEqual([first.requiredView, first.startedFrom, first.qualityAttempts, first.check.acceptable], ["back", "vista: costas", 2, true]);
    assert.deepEqual([second.startedFrom, second.check.facing], ["corte para frente", "front"]);
    assert.equal(first.check.sameCharacter, 10, "cores iguais às da frente");
    assert.equal(run.outputs[0].metadata.duration, 2);
    assert.equal(attributeQueue.length, 0);

    // Apagar a tarefa do histórico não apaga as imagens do personagem.
    assert.equal((await call(`/api/runs/${taskRuns[0].id}`, "DELETE")).status, 204);
    assert.equal((await call(`/api/characters/${character.id}/views/back`)).status, 200);
    assert.equal((await call(`/api/characters/${character.id}`, "DELETE")).status, 204);
    assert.equal((await call(`/api/characters/${character.id}`)).status, 404);
  } finally {
    child.kill("SIGTERM"); await once(child, "exit");
    await Promise.all([comfy.server, ollama.server].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    await rm(directory, { recursive: true, force: true });
  }
});
