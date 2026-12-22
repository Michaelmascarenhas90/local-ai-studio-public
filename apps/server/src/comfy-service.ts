import { aiRoot } from "./local-paths.js";
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { comfyExtraArgs } from "./tuning.js";

const launcher = process.env.COMFY_LAUNCHER ?? join(aiRoot, "config/run-comfyui.sh");
const comfyHttp = process.env.COMFY_HTTP_URL ?? "http://127.0.0.1:8188";
/** Saída do ComfyUI gerenciado: mostra carga parcial de modelos, avisos de VRAM e erros dos nós. */
const logPath = process.env.COMFY_LOG_FILE ? resolve(process.env.COMFY_LOG_FILE) : undefined;
let managedProcess: ChildProcess | undefined;
let logStream: WriteStream | undefined;

function comfyLog(): WriteStream | undefined {
  if (!logPath) return;
  if (logStream) return logStream;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    logStream = createWriteStream(logPath, { flags: "a", mode: 0o600 });
    logStream.on("error", (error) => { console.error("Falha ao gravar o log do ComfyUI:", error); logStream = undefined; });
  } catch (error) { console.error("Falha ao abrir o log do ComfyUI:", error); }
  return logStream;
}

export async function isComfyOnline(): Promise<boolean> {
  try { return (await fetch(`${comfyHttp}/system_stats`, { signal: AbortSignal.timeout(1_500) })).ok; } catch { return false; }
}

export async function ensureComfy(): Promise<"managed" | "external"> {
  if (await isComfyOnline()) return managedProcess ? "managed" : "external";
  const child = spawn(launcher, [], { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, COMFY_EXTRA_ARGS: comfyExtraArgs() } });
  managedProcess = child;
  const log = comfyLog();
  log?.write(`\n===== ${new Date().toISOString()} ComfyUI iniciado (flags extras: ${comfyExtraArgs() || "nenhuma"}) =====\n`);
  child.stdout?.on("data", (chunk) => { log?.write(chunk); });
  child.stderr?.on("data", (chunk) => { log?.write(chunk); });
  const forget = () => { if (managedProcess === child) managedProcess = undefined; };
  child.once("exit", (code, signal) => { log?.write(`===== ${new Date().toISOString()} ComfyUI encerrado (${signal ?? code}) =====\n`); forget(); });
  child.once("error", (error) => { console.error("Falha ao iniciar o ComfyUI:", error); forget(); });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (await isComfyOnline()) return "managed";
    if (!managedProcess) throw new Error("O ComfyUI encerrou durante a inicialização.");
    await delay(1_000);
  }
  await stopManagedComfy();
  throw new Error("O ComfyUI não iniciou em 90 segundos.");
}

export async function releaseGpuAndStopIfManaged(freeExternal = false): Promise<void> {
  if (managedProcess || freeExternal) try {
    await fetch(`${comfyHttp}/free`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(5_000) });
  } catch { /* O encerramento gerenciado ainda será tentado. */ }
  await delay(1_000);
  await stopManagedComfy();
}

async function stopManagedComfy(): Promise<void> {
  const child = managedProcess;
  if (!child) return;
  managedProcess = undefined;
  const exited = new Promise<boolean>((resolve) => child.once("exit", () => resolve(true)));
  const waitForExit = () => Promise.race([exited, delay(5_000).then(() => false)]);
  child.kill("SIGINT");
  if (await waitForExit()) return;
  child.kill("SIGTERM");
  if (await waitForExit()) return;
  child.kill("SIGKILL");
  await exited;
}

function delay(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
