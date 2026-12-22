import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { buildScenePrompt, concatScenes, fitReference, normalizeScene, sceneFrames } from "./storyboard.js";

const exec = promisify(execFile);
const exists = (path: string) => access(path).then(() => true, () => false);
const probe = async (file: string) => {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames,r_frame_rate", "-show_entries", "format=duration", "-of", "json", file]);
  const json = JSON.parse(stdout);
  return { frames: Number(json.streams[0].nb_read_frames), fps: json.streams[0].r_frame_rate as string, duration: Number(json.format.duration) };
};
/** Cor RGB de um pixel do primeiro quadro, após o filtro dado (ex.: reduzir a 1×1 ou recortar um canto). */
const pixel = async (file: string, filter: string) => {
  const { stdout } = await exec("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-vf", filter, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], { encoding: "buffer" });
  return [...stdout.subarray(0, 3)];
};

test("quadros por cena respeitam 4n+1 e mantêm exatamente 30 quadros por segundo", () => {
  assert.deepEqual(sceneFrames(1), { keep: 30, generate: 33 });
  assert.deepEqual(sceneFrames(2), { keep: 60, generate: 61 });
  assert.deepEqual(sceneFrames(3), { keep: 90, generate: 93 });
  assert.equal(buildScenePrompt("waves", "a boat"), "Action: waves\nSetting and characters: a boat");
});

test("normaliza descartando o quadro inicial repetido, concatena e recorta a referência sem margens", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-scenes-"));
  try {
    // Quadro 0 vermelho (o repetido) seguido de 32 quadros azuis: 33 quadros a 30 fps.
    const source = join(directory, "source.mp4");
    await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=64x64:r=30:d=1", "-f", "lavfi", "-i", "color=c=blue:s=64x64:r=30:d=2", "-filter_complex", "[0:v]trim=end_frame=1[a];[1:v]trim=end_frame=32[b];[a][b]concat=n=2:v=1[v]", "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]);
    const clip = join(directory, "clip.mp4");
    await normalizeScene(source, clip, 30);
    const info = await probe(clip);
    assert.equal(info.frames, 30); assert.equal(info.fps, "30/1"); assert.equal(info.duration, 1);
    const [red, , blue] = await pixel(clip, "scale=1:1");
    assert.ok(blue! > 200 && red! < 60, "o primeiro quadro mantido deve ser o azul, não a cópia vermelha");
    const final = join(directory, "final.mp4");
    await concatScenes([clip, clip], final);
    assert.deepEqual(await probe(final), { frames: 60, fps: "30/1", duration: 2 });
    const aborted = new AbortController(); aborted.abort();
    await assert.rejects(concatScenes([clip], join(directory, "aborted.mp4"), aborted.signal));
    assert.equal(await exists(join(directory, "aborted.mp4")), false);

    // Referência larga com faixa vermelha à esquerda, verde no centro e azul à direita: o recorte
    // centralizado preserva o centro, descarta as laterais e não adiciona margens.
    const wide = join(directory, "wide.png");
    await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=256x64", "-vf", "drawbox=x=0:y=0:w=64:h=64:color=red:t=fill,drawbox=x=192:y=0:w=64:h=64:color=blue:t=fill", "-frames:v", "1", wide]);
    const fitted = join(directory, "fitted.png");
    const png = await fitReference(wide, 64, 64);
    assert.equal(png.readUInt32BE(16), 64); assert.equal(png.readUInt32BE(20), 64);
    await writeFile(fitted, png);
    for (const corner of ["crop=1:1:0:0", "crop=1:1:63:63"]) {
      const [r, g, b] = await pixel(fitted, corner);
      assert.ok(g! > 100 && r! < 80 && b! < 80, `bordas devem vir do centro da imagem, sem margem (${r},${g},${b})`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("API: roteiro encadeado, liberação só ao final, falha com parcial, retomada e interrupção (Comfy simulado)", { timeout: 90_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-story-api-"));
  const outputDir = join(directory, "outputs"); await mkdir(join(outputDir, "local-ai-studio"), { recursive: true });
  const referenceId = "10000000-0000-4000-8000-000000000001";
  await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=128x128", "-frames:v", "1", join(outputDir, "reference.png")]);
  const runsFile = join(directory, "runs.json");
  await writeFile(runsFile, JSON.stringify([{ id: referenceId, status: "completed", progress: 100, input: { kind: "image", prompt: "objeto de teste" }, createdAt: new Date().toISOString(), outputs: [{ filename: "reference.png", subfolder: "", type: "output" }] }]));

  const sources = new Map<number, string>();
  const sourceFor = async (frames: number) => {
    if (!sources.has(frames)) {
      const file = join(directory, `source_${frames}.mp4`);
      await exec("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", `testsrc=s=128x64:r=30`, "-frames:v", String(frames), "-c:v", "libx264", "-pix_fmt", "yuv420p", file]);
      sources.set(frames, file);
    }
    return sources.get(frames)!;
  };
  const workflows: any[] = []; const histories: Record<string, unknown> = {};
  let frees = 0; let interrupted = 0; let stall = false; let active = ""; const failAt = new Set<number>();
  const comfy = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/system_stats") return void res.end("{}");
    if (req.url === "/queue") return void res.end(JSON.stringify({ queue_running: active ? [[0, active]] : [], queue_pending: [] }));
    if (req.url === "/interrupt") { active = ""; interrupted++; return void res.end("{}"); }
    if (req.url === "/free") { frees++; return void res.end("{}"); }
    if (req.url === "/prompt") {
      let body = ""; for await (const chunk of req) body += chunk;
      const workflow = JSON.parse(body).prompt; workflows.push(workflow);
      const id = String(workflows.length);
      if (stall) { active = id; return void res.end(JSON.stringify({ prompt_id: id })); }
      if (failAt.has(workflows.length)) { histories[id] = { outputs: {}, status: { status_str: "error" } }; return void res.end(JSON.stringify({ prompt_id: id })); }
      const save = async (prefix: string, extension: string, source: string) => {
        const subfolder = dirname(prefix); const filename = `${basename(prefix)}_00001_.${extension}`;
        await mkdir(join(outputDir, subfolder), { recursive: true });
        await copyFile(source, join(outputDir, subfolder, filename));
        return { filename, subfolder, type: "output" };
      };
      const video = await save(workflow["11"].inputs.filename_prefix, "mp4", await sourceFor(workflow["7"].inputs.length));
      const frame = await save(workflow["14"].inputs.filename_prefix, "png", join(outputDir, "reference.png"));
      histories[id] = { outputs: { "11": { images: [video] }, "14": { images: [frame] } }, status: { status_str: "success" } };
      return void res.end(JSON.stringify({ prompt_id: id }));
    }
    if (req.url?.startsWith("/history/")) { const id = req.url.split("/").pop()!; return void res.end(JSON.stringify(stall || !histories[id] ? {} : { [id]: histories[id] })); }
    res.statusCode = 404; res.end("{}");
  });
  comfy.listen(0, "127.0.0.1"); await once(comfy, "listening");
  const comfyPort = (comfy.address() as { port: number }).port;
  const reserve = createServer(); reserve.listen(0, "127.0.0.1"); await once(reserve, "listening");
  const port = (reserve.address() as { port: number }).port; await new Promise<void>((resolve) => reserve.close(() => resolve()));
  // Limites neutros: o teste valida o fluxo, não a máquina em que roda.
  const env = { ...process.env, PORT: String(port), COMFY_HTTP_URL: `http://127.0.0.1:${comfyPort}`, COMFY_WS_URL: `ws://127.0.0.1:${comfyPort}`, COMFY_OUTPUT_DIR: outputDir, RUNS_FILE: runsFile, METRICS_FILE: join(directory, "metrics.txt"), CHATS_DIR: join(directory, "chats"), OLLAMA_HTTP_URL: "http://127.0.0.1:9", GPU_PAUSE_TEMP_C: "500", GPU_RESUME_TEMP_C: "490", GPU_CRITICAL_TEMP_C: "500", RAM_LOW_MIB: "1", RAM_CRITICAL_MIB: "1" };
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], { cwd: process.cwd(), env, stdio: "ignore" });
  const api = `http://127.0.0.1:${port}`;
  const post = (path: string, body?: unknown) => fetch(`${api}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const waitReleased = async (id: string) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const run = await (await fetch(`${api}/api/runs/${id}`)).json() as any;
      if (run.gpuReleased && !["queued", "running"].includes(run.status)) return run;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("execução não terminou");
  };
  const story = { kind: "video", prompt: "Cenário de teste", negativePrompt: "texto", width: 640, height: 352, steps: 20, cfg: 5, seed: 42, frames: 17, fps: 16 };
  try {
    for (let attempt = 0; attempt < 50; attempt++) { if (await fetch(`${api}/api/runs`).then((r) => r.ok).catch(() => false)) break; await new Promise((r) => setTimeout(r, 100)); }

    // 1. Sucesso: referência na cena 1, último quadro da cena 1 inicia a cena 2.
    const created = await post("/api/runs", { ...story, referenceRunId: referenceId, scenes: [{ action: "Balança lentamente", seconds: 1 }, { action: "Move-se à direita", seconds: 2 }] });
    assert.equal(created.status, 202);
    const id = (await created.json() as { id: string }).id;
    let run = await waitReleased(id);
    assert.equal(run.status, "completed", run.error);
    const subfolder = `local-ai-studio/story_${id}`;
    assert.equal(workflows.length, 2);
    assert.equal(workflows[0]["12"].inputs.image, `${subfolder}/reference.png [output]`);
    assert.equal(workflows[1]["12"].inputs.image, `${subfolder}/frame_01_q1_00001_.png [output]`);
    assert.deepEqual(workflows.map((w) => [w["7"].inputs.length, w["13"].inputs.batch_index, w["8"].inputs.seed, w["10"].inputs.fps]), [[33, 30, 42, 30], [61, 60, 42, 30]]);
    assert.match(workflows[1]["5"].inputs.text, /^Action: Move-se à direita\nSetting and characters: Cenário de teste/);
    assert.equal(frees, 1, "o ComfyUI deve ser liberado uma única vez, ao final do roteiro");
    assert.equal(run.outputs.length, 1);
    assert.equal(run.outputs[0].metadata.duration, 3);
    assert.deepEqual(await probe(join(outputDir, "local-ai-studio", `story_${id}.mp4`)), { frames: 90, fps: "30/1", duration: 3 });
    assert.equal(await exists(join(outputDir, subfolder)), false, "trechos e quadros intermediários devem ser apagados");
    assert.equal(run.story.resumable, false);
    // Sem modelo de visão disponível a conferência não bloqueia: a cena é aceita e o motivo fica registrado.
    assert.match(run.story.scenes[0].checkError, /modelo de visão/);
    assert.equal(run.story.scenes[1].startedFrom, "continuação da cena anterior");
    const saved = JSON.parse(await readFile(runsFile, "utf8")).find((item: any) => item.id === id);
    assert.equal(saved.sceneRuns, undefined);
    assert.equal(JSON.stringify(saved.story).includes("Cenário de teste"), false, "o prompt base não deve se repetir por cena");

    // 2. Falha na cena 2: parcial com a cena 1, trechos preservados; retomada parte da cena 2.
    failAt.add(workflows.length + 2);
    const failing = (await (await post("/api/runs", { ...story, scenes: [{ action: "Primeira", seconds: 1 }, { action: "Segunda", seconds: 1 }, { action: "Terceira", seconds: 2 }] })).json() as { id: string }).id;
    run = await waitReleased(failing);
    assert.equal(run.status, "error");
    assert.match(run.error, /Cena 2/); assert.match(run.error, /1 s de 4 s/); assert.match(run.error, /cena 2/);
    assert.equal(run.story.partial, true); assert.equal(run.story.resumable, true);
    assert.equal(run.outputs[0].metadata.duration, 1);
    assert.equal(workflows.at(-1)["7"].inputs.start_image[0], "12");
    const before = workflows.length;
    assert.equal((await post(`/api/runs/${failing}/resume`)).status, 202);
    run = await waitReleased(failing);
    assert.equal(run.status, "completed", run.error);
    assert.equal(workflows.length - before, 2, "a retomada gera só as cenas pendentes");
    assert.equal(workflows[before]["12"].inputs.image, `local-ai-studio/story_${failing}/frame_01_q1_00001_.png [output]`);
    assert.equal(run.outputs[0].metadata.duration, 4);
    assert.deepEqual(await probe(join(outputDir, "local-ai-studio", `story_${failing}.mp4`)), { frames: 120, fps: "30/1", duration: 4 });
    assert.equal((await post(`/api/runs/${failing}/resume`)).status, 409);

    // 3. Interrupção durante a primeira cena: nada para montar, roteiro continua retomável.
    stall = true;
    const cancelId = (await (await post("/api/runs", { ...story, scenes: ["Primeira ação", "Segunda ação"] })).json() as { id: string }).id;
    for (let attempt = 0; attempt < 100 && !active; attempt++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(active);
    const promptsBefore = workflows.length;
    assert.equal((await post(`/api/runs/${cancelId}/interrupt`)).status, 200);
    run = await waitReleased(cancelId);
    assert.equal(run.status, "interrupted"); assert.equal(interrupted, 1);
    assert.equal(workflows.length, promptsBefore, "nenhuma cena nova após interromper");
    assert.match(run.error, /Nenhuma cena/); assert.equal(run.story.resumable, true);
    assert.equal((await fetch(`${api}/api/runs/${cancelId}`, { method: "DELETE" })).status, 204);
    assert.equal(await exists(join(outputDir, `local-ai-studio/story_${cancelId}`)), false);
  } finally {
    child.kill("SIGTERM"); await once(child, "exit");
    await new Promise<void>((resolve) => comfy.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
