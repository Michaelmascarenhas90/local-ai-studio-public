import { readSample, type Sample } from "./telemetry.js";

/** O watchdog distingue picos de temperatura de carga contínua. */
export const CPU_TJMAX_C = 100;
export type HardwareLimits = { pauseC: number; resumeC: number; criticalC: number; criticalHoldMs: number; cpuPauseC: number; cpuResumeC: number; cpuCriticalC: number; cpuCriticalHoldMs: number; cpuTjMaxHoldMs: number; lowRamMiB: number; criticalRamMiB: number; minFanRpm: number; pressureLow: number; pressureCritical: number };

export function hardwareLimits(env: NodeJS.ProcessEnv = process.env): HardwareLimits {
  const number = (key: string, fallback: number) => { const value = Number(env[key]); return Number.isFinite(value) && value > 0 ? value : fallback; };
  return {
    pauseC: number("GPU_PAUSE_TEMP_C", 80),
    resumeC: number("GPU_RESUME_TEMP_C", 70),
    criticalC: number("GPU_CRITICAL_TEMP_C", 87),
    criticalHoldMs: number("GPU_CRITICAL_HOLD_S", 60) * 1_000,
    cpuPauseC: number("CPU_PAUSE_TEMP_C", 90),
    cpuResumeC: number("CPU_RESUME_TEMP_C", 75),
    cpuCriticalC: number("CPU_CRITICAL_TEMP_C", 97),
    cpuCriticalHoldMs: number("CPU_CRITICAL_HOLD_S", 30) * 1_000,
    cpuTjMaxHoldMs: number("CPU_TJMAX_HOLD_S", 10) * 1_000,
    lowRamMiB: number("RAM_LOW_MIB", 3_072),
    criticalRamMiB: number("RAM_CRITICAL_MIB", 1_024),
    minFanRpm: number("FAN_MIN_RPM", 1_000),
    // PSI full avg10 (%): acima de `pressureLow` libera o ComfyUI antes da próxima etapa; acima de `pressureCritical`, interrompe.
    pressureLow: number("MEM_PRESSURE_LOW", 10),
    pressureCritical: number("MEM_PRESSURE_CRITICAL", 40),
  };
}

export type Reader = () => Promise<Sample>;
const availableRamMiB = (sample: Sample) => sample.ramTotalMiB !== undefined && sample.ramMiB !== undefined ? sample.ramTotalMiB - sample.ramMiB : undefined;

/** Motivo para interromper imediatamente (GPU acima do teto ou RAM crítica), ou `undefined`. */
export function criticalReason(sample: Sample, limits: HardwareLimits): string | undefined {
  if (sample.temperatureC !== undefined && sample.temperatureC > limits.criticalC) return `GPU a ${sample.temperatureC} °C (acima do limite de ${limits.criticalC} °C). Geração interrompida para proteger o equipamento.`;
  const ram = availableRamMiB(sample);
  if (ram !== undefined && ram < limits.criticalRamMiB) return `RAM disponível em ${ram} MiB (mínimo ${limits.criticalRamMiB} MiB). Geração interrompida para evitar travamento.`;
  if (sample.memPressure !== undefined && sample.memPressure >= limits.pressureCritical) return `Pressão de memória em ${sample.memPressure}% (sistema travando por falta de RAM). Geração interrompida para evitar congelamento.`;
  // GPU quente com uma ventoinha parada indica falha de refrigeração.
  if (sample.temperatureC !== undefined && sample.temperatureC >= limits.pauseC && sample.fanMinRpm !== undefined && sample.fanMinRpm < limits.minFanRpm) return `GPU a ${sample.temperatureC} °C com ventoinha a ${sample.fanMinRpm} RPM. Geração interrompida: possível falha de refrigeração.`;
  return undefined;
}

export function isRamLow(sample: Sample, limits: HardwareLimits): boolean {
  const ram = availableRamMiB(sample);
  return (ram !== undefined && ram < limits.lowRamMiB) || (sample.memPressure !== undefined && sample.memPressure >= limits.pressureLow);
}

/** Temperaturas atuais enquanto a etapa espera esfriar (a que falta abaixar vem preenchida). */
export type CoolingState = { gpuC?: number; cpuC?: number };

/**
 * Antes de iniciar trabalho pesado: espera a GPU esfriar abaixo de `resumeC` quando está em
 * `pauseC` ou acima — ou quando o trabalho anterior atingiu `pauseC` (`recentPeakC`): o sensor
 * cai rápido logo após a carga, mas o calor acumulado continua. Do mesmo modo, com a CPU em
 * `cpuPauseC` ou acima, espera ela voltar a `cpuResumeC`. Retorna false se foi cancelado;
 * lança erro se não esfriar no prazo.
 */
export async function waitForCooling(options: { limits: HardwareLimits; read?: Reader; isCancelled: () => boolean; onWait: (state: CoolingState) => void; recentPeakC?: number; pollMs?: number; timeoutMs?: number }): Promise<boolean> {
  const { limits, read = readSample, isCancelled, onWait, recentPeakC = 0, pollMs = 5_000, timeoutMs = 10 * 60_000 } = options;
  let sample = await read();
  const gpuHot = sample.temperatureC !== undefined && Math.max(sample.temperatureC, recentPeakC) >= limits.pauseC;
  const cpuHot = sample.cpuTemperatureC !== undefined && sample.cpuTemperatureC >= limits.cpuPauseC;
  if (!gpuHot && !cpuHot) return !isCancelled();
  const pending = (current: Sample): CoolingState => ({
    ...(gpuHot && current.temperatureC !== undefined && current.temperatureC > limits.resumeC ? { gpuC: current.temperatureC } : {}),
    ...(cpuHot && current.cpuTemperatureC !== undefined && current.cpuTemperatureC > limits.cpuResumeC ? { cpuC: current.cpuTemperatureC } : {}),
  });
  const deadline = Date.now() + timeoutMs;
  for (let state = pending(sample); state.gpuC !== undefined || state.cpuC !== undefined; state = pending(sample)) {
    if (isCancelled()) return false;
    if (Date.now() >= deadline) throw new Error(`O equipamento não esfriou em ${Math.round(timeoutMs / 60_000)} min (${state.gpuC !== undefined ? `GPU ${state.gpuC} °C, retomada em ${limits.resumeC} °C` : ""}${state.gpuC !== undefined && state.cpuC !== undefined ? "; " : ""}${state.cpuC !== undefined ? `CPU ${state.cpuC} °C, retomada em ${limits.cpuResumeC} °C` : ""}).`);
    onWait(state);
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    sample = await read();
  }
  return !isCancelled();
}

/**
 * Vigia temperatura (GPU e CPU) e RAM durante a geração; chama `onCritical` uma única vez e guarda
 * o pico da GPU. No teto regulado (`criticalC`) tolera até `criticalHoldMs` contínuos antes de
 * interromper; a CPU, em `cpuCriticalC` ou mais, até `cpuCriticalHoldMs`, e no TjMax até `cpuTjMaxHoldMs`.
 */
export function startWatchdog(onCritical: (reason: string) => void, options: { limits?: HardwareLimits; read?: Reader; intervalMs?: number; now?: () => number } = {}): { stop: () => void; peakC: () => number } {
  const { limits = hardwareLimits(), read = readSample, intervalMs = 3_000, now = Date.now } = options;
  let stopped = false;
  let peak = 0;
  let atCeilingSince: number | undefined;
  let cpuHotSince: number | undefined;
  let cpuMaxSince: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  const tick = async () => {
    const sample = await read();
    const temperature = sample.temperatureC;
    peak = Math.max(peak, temperature ?? 0);
    atCeilingSince = temperature !== undefined && temperature >= limits.criticalC ? atCeilingSince ?? now() : undefined;
    const held = atCeilingSince !== undefined && now() - atCeilingSince >= limits.criticalHoldMs;
    const cpu = sample.cpuTemperatureC;
    cpuHotSince = cpu !== undefined && cpu >= limits.cpuCriticalC ? cpuHotSince ?? now() : undefined;
    const cpuHeld = cpuHotSince !== undefined && now() - cpuHotSince >= limits.cpuCriticalHoldMs;
    cpuMaxSince = cpu !== undefined && cpu >= CPU_TJMAX_C ? cpuMaxSince ?? now() : undefined;
    const cpuAtMax = cpuMaxSince !== undefined && now() - cpuMaxSince >= limits.cpuTjMaxHoldMs;
    const reason = criticalReason(sample, limits)
      ?? (held ? `GPU em ${limits.criticalC} °C por mais de ${Math.round(limits.criticalHoldMs / 1_000)} s. Geração interrompida para proteger o equipamento.` : undefined)
      ?? (cpuAtMax ? `CPU em ${CPU_TJMAX_C} °C (limite máximo do processador) por mais de ${Math.round(limits.cpuTjMaxHoldMs / 1_000)} s. Geração interrompida para proteger o equipamento.` : undefined)
      ?? (cpuHeld ? `CPU em ${limits.cpuCriticalC} °C ou mais por mais de ${Math.round(limits.cpuCriticalHoldMs / 1_000)} s. Geração interrompida para proteger o equipamento.` : undefined);
    if (stopped) return;
    if (reason) { stopped = true; onCritical(reason); return; }
    timer = setTimeout(() => void tick(), intervalMs);
  };
  void tick();
  return { stop: () => { stopped = true; clearTimeout(timer); }, peakC: () => peak };
}
