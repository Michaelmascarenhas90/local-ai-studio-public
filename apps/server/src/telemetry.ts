import { execFile } from "node:child_process";
import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * `fanMinRpm`/`fanMaxRpm`: ventoinhas do notebook (hwmon `acer`). `memPressure`: PSI do kernel
 * (`/proc/pressure/memory`, full avg10 em %): tempo em que todos os processos ficaram parados
 * esperando memória. É o sinal real de thrashing — swap ocupada, sozinha, não é.
 */
export type Sample = { temperatureC?: number; cpuTemperatureC?: number; vramMiB?: number; vramTotalMiB?: number; ramMiB?: number; ramTotalMiB?: number; fanMinRpm?: number; fanMaxRpm?: number; memPressure?: number };
type Range = { start: number; peak: number };
export type Telemetry = { temperatureC?: Range; cpuTemperatureC?: Range; vramMiB?: Range; vramTotalMiB?: number; ramMiB?: Range; ramTotalMiB?: number; fanRpm?: Range; memPressure?: Range };
export type MetricsEntry = {
  id: string; kind: "text" | "image" | "video" | "report" | "character"; status: string; finishedAt: Date;
  queueSeconds: number; durationSeconds: number;
  telemetry: Telemetry;
  /** Ajustes de desempenho usados (vídeo) e tempo por fase do ComfyUI, para comparar configurações. */
  tuning?: string; phases?: string;
};

export function parseGpuCsv(csv: string): Pick<Sample, "temperatureC" | "vramMiB" | "vramTotalMiB"> {
  const [temperatureC, vramMiB, vramTotalMiB] = (csv.trim().split("\n")[0] ?? "").split(",").map((value) => Number(value.trim()));
  if (![temperatureC, vramMiB, vramTotalMiB].every((value) => Number.isFinite(value))) return {};
  return { temperatureC, vramMiB, vramTotalMiB };
}

export function parseMeminfo(meminfo: string): Pick<Sample, "ramMiB" | "ramTotalMiB"> {
  const kib = (key: string) => Number(meminfo.match(new RegExp(`^${key}:\\s+(\\d+) kB`, "m"))?.[1]);
  const total = kib("MemTotal"); const available = kib("MemAvailable");
  if (!Number.isFinite(total) || !Number.isFinite(available)) return {};
  return { ramMiB: Math.round((total - available) / 1024), ramTotalMiB: Math.round(total / 1024) };
}

export function parsePressure(text: string): Pick<Sample, "memPressure"> {
  const value = Number(text.match(/^full avg10=([\d.]+)/m)?.[1]);
  return Number.isFinite(value) ? { memPressure: value } : {};
}

export function parseFans(values: number[]): Pick<Sample, "fanMinRpm" | "fanMaxRpm"> {
  const rpm = values.filter((value) => Number.isFinite(value) && value >= 0);
  return rpm.length ? { fanMinRpm: Math.min(...rpm), fanMaxRpm: Math.max(...rpm) } : {};
}

/**
 * Temperatura da CPU (hwmon `coretemp`, em °C): usa o sensor do pacote ("Package id 0"), que
 * acompanha o núcleo mais quente; sem ele, o maior valor entre os núcleos.
 */
export function parseCoretemp(entries: Array<{ label: string; milliC: number }>): Pick<Sample, "cpuTemperatureC"> {
  const valid = entries.filter((entry) => Number.isFinite(entry.milliC) && entry.milliC > 0);
  if (!valid.length) return {};
  const pkg = valid.find((entry) => entry.label.startsWith("Package"));
  return { cpuTemperatureC: Math.round((pkg?.milliC ?? Math.max(...valid.map((entry) => entry.milliC))) / 1_000) };
}

let coretempFiles: Promise<Array<{ label: string; file: string }>> | undefined;
function findCoretempFiles(): Promise<Array<{ label: string; file: string }>> {
  coretempFiles ??= (async () => {
    const root = "/sys/class/hwmon";
    for (const entry of await readdir(root).catch(() => [])) {
      const name = (await readFile(join(root, entry, "name"), "utf8").catch(() => "")).trim();
      if (name !== "coretemp") continue;
      const inputs = (await readdir(join(root, entry))).filter((file) => /^temp\d+_input$/.test(file));
      return Promise.all(inputs.map(async (file) => ({ file: join(root, entry, file), label: (await readFile(join(root, entry, file.replace("_input", "_label")), "utf8").catch(() => "")).trim() })));
    }
    return [];
  })();
  return coretempFiles;
}

async function readCpuTemperature(): Promise<Pick<Sample, "cpuTemperatureC">> {
  const files = await findCoretempFiles();
  return parseCoretemp(await Promise.all(files.map(async ({ label, file }) => ({ label, milliC: await readFile(file, "utf8").then(Number).catch(() => Number.NaN) }))));
}

/** O número do hwmon muda entre boots: procura pelo nome do sensor. */
let fanFiles: Promise<string[]> | undefined;
function findFanFiles(): Promise<string[]> {
  fanFiles ??= (async () => {
    const root = "/sys/class/hwmon";
    for (const entry of await readdir(root).catch(() => [])) {
      const name = (await readFile(join(root, entry, "name"), "utf8").catch(() => "")).trim();
      if (name !== "acer") continue;
      return (await readdir(join(root, entry))).filter((file) => /^fan\d+_input$/.test(file)).map((file) => join(root, entry, file));
    }
    return [];
  })();
  return fanFiles;
}

async function readFans(): Promise<Pick<Sample, "fanMinRpm" | "fanMaxRpm">> {
  const files = await findFanFiles();
  return parseFans(await Promise.all(files.map((file) => readFile(file, "utf8").then(Number).catch(() => Number.NaN))));
}

/** Índices WMI da Acer usados pelo driver `facer` (os mesmos nomes da PredatorSense). */
export const ACER_THERMAL_PROFILES: Record<number, string> = { 0: "Quiet", 1: "Balanced", 4: "Performance", 5: "Turbo", 6: "Eco" };
const ACER_THERMAL = "/sys/devices/platform/acer-wmi/thermal_profile";
const PREDATOR_HELPER = "/opt/predator-sense/predator-sense-helper";

export function parseAcerThermal(text: string): string | undefined {
  const index = text.trim() ? Number(text.trim()) : Number.NaN;
  return Number.isInteger(index) ? ACER_THERMAL_PROFILES[index] ?? `índice ${index}` : undefined;
}

export function parseFanMode(text: string): "auto" | "max" | undefined {
  const mode = text.trim().toLowerCase();
  return mode === "auto" || mode === "max" ? mode : undefined;
}

let fanModeCache: { at: number; value: Promise<"auto" | "max" | undefined> } | undefined;
/** Modo das ventoinhas pela PredatorSense (leitura não precisa de root); em cache por 10 s. */
function readFanMode(): Promise<"auto" | "max" | undefined> {
  if (!fanModeCache || Date.now() - fanModeCache.at > 10_000) {
    fanModeCache = { at: Date.now(), value: execFileAsync(PREDATOR_HELPER, ["fan-mode-read"], { timeout: 3_000 }).then(({ stdout }) => parseFanMode(stdout)).catch(() => undefined) };
  }
  return fanModeCache.value;
}

/**
 * Perfil térmico da Acer (Quiet, Balanced, Performance, Turbo, Eco) e modo das ventoinhas
 * (`max` = rotação máxima), somente leitura. Quem os aplica é o serviço `ops/helios-power-fans`,
 * a partir do modo de energia do Ubuntu (Desempenho = ventoinhas no máximo).
 */
export async function readThermalProfile(): Promise<{ current?: string; fanMode?: "auto" | "max" }> {
  const [current, fanMode] = await Promise.all([
    readFile(ACER_THERMAL, "utf8").then(parseAcerThermal).catch(() => undefined),
    readFanMode(),
  ]);
  return { current, fanMode };
}

export async function readSample(): Promise<Sample> {
  const [gpu, ram, fans, pressure, cpu] = await Promise.all([
    execFileAsync("nvidia-smi", ["--query-gpu=temperature.gpu,memory.used,memory.total", "--format=csv,noheader,nounits"], { timeout: 5_000 }).then(({ stdout }) => parseGpuCsv(stdout)).catch(() => ({})),
    readFile("/proc/meminfo", "utf8").then(parseMeminfo).catch(() => ({})),
    readFans().catch(() => ({})),
    readFile("/proc/pressure/memory", "utf8").then(parsePressure).catch(() => ({})),
    readCpuTemperature().catch(() => ({})),
  ]);
  return { ...gpu, ...ram, ...fans, ...pressure, ...cpu };
}

function track(current: Range | undefined, value: number | undefined): Range | undefined {
  if (value === undefined) return current;
  return current ? { start: current.start, peak: Math.max(current.peak, value) } : { start: value, peak: value };
}

export function addSample(telemetry: Telemetry, sample: Sample): Telemetry {
  return {
    temperatureC: track(telemetry.temperatureC, sample.temperatureC),
    cpuTemperatureC: track(telemetry.cpuTemperatureC, sample.cpuTemperatureC),
    vramMiB: track(telemetry.vramMiB, sample.vramMiB),
    vramTotalMiB: sample.vramTotalMiB ?? telemetry.vramTotalMiB,
    ramMiB: track(telemetry.ramMiB, sample.ramMiB),
    ramTotalMiB: sample.ramTotalMiB ?? telemetry.ramTotalMiB,
    fanRpm: track(telemetry.fanRpm, sample.fanMaxRpm),
    memPressure: track(telemetry.memPressure, sample.memPressure),
  };
}

export function startTelemetry(intervalMs = 1_000, read: () => Promise<Sample> = readSample): { stop: () => Promise<Telemetry> } {
  let telemetry: Telemetry = {};
  let stopped = false;
  const loop = (async () => {
    while (!stopped) {
      telemetry = addSample(telemetry, await read());
      if (!stopped) await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  })();
  return { stop: async () => { stopped = true; await loop; return telemetry; } };
}

const kindLabels = { text: "texto", image: "imagem", video: "vídeo", report: "relatório", character: "personagem" };

function formatRange(range: Range | undefined, unit: string, total?: number): string {
  if (!range) return "indisponível";
  return `pico ${range.peak} ${unit}${total ? ` de ${total} ${unit}` : ""} (início ${range.start} ${unit})`;
}

export function formatMetricsEntry(entry: MetricsEntry): string {
  const date = entry.finishedAt.toLocaleString("pt-BR");
  return [
    `=== ${date} | ${kindLabels[entry.kind]} | ${entry.status} | ${entry.id}`,
    `Tempo para concluir: ${entry.durationSeconds.toFixed(1)} s (espera na fila: ${entry.queueSeconds.toFixed(1)} s)`,
    ...(entry.tuning ? [`Ajustes: ${entry.tuning}`] : []),
    ...(entry.phases ? [`Fases: ${entry.phases}`] : []),
    `Temperatura da GPU: ${formatRange(entry.telemetry.temperatureC, "°C")}`,
    `Temperatura da CPU: ${formatRange(entry.telemetry.cpuTemperatureC, "°C")}`,
    `VRAM: ${formatRange(entry.telemetry.vramMiB, "MiB", entry.telemetry.vramTotalMiB)}`,
    `RAM: ${formatRange(entry.telemetry.ramMiB, "MiB", entry.telemetry.ramTotalMiB)}`,
    `Ventoinhas: ${formatRange(entry.telemetry.fanRpm, "RPM")}`,
    `Pressão de memória (PSI full avg10): ${formatRange(entry.telemetry.memPressure, "%")}`,
    "", "",
  ].join("\n");
}

export async function appendMetrics(path: string, entry: MetricsEntry): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, formatMetricsEntry(entry), { mode: 0o600 });
  } catch (error) { console.error("Falha ao salvar as métricas:", error); }
}
