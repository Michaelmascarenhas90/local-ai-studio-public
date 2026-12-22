import assert from "node:assert/strict";
import test from "node:test";
import { criticalReason, hardwareLimits, isRamLow, startWatchdog, waitForCooling } from "./hardware.js";
import type { Sample } from "./telemetry.js";

const limits = hardwareLimits({});
const ram = (availableMiB: number): Sample => ({ ramTotalMiB: 22_000, ramMiB: 22_000 - availableMiB });
const sequence = (temperatures: number[]) => { let index = 0; return async (): Promise<Sample> => ({ temperatureC: temperatures[Math.min(index++, temperatures.length - 1)] }); };

test("limites padrão ficam abaixo do alvo do driver e aceitam variável de ambiente", () => {
  assert.deepEqual(limits, { pauseC: 80, resumeC: 70, criticalC: 87, criticalHoldMs: 60_000, cpuPauseC: 90, cpuResumeC: 75, cpuCriticalC: 97, cpuCriticalHoldMs: 30_000, cpuTjMaxHoldMs: 10_000, lowRamMiB: 3_072, criticalRamMiB: 1_024, minFanRpm: 1_000, pressureLow: 10, pressureCritical: 40 });
  assert.equal(hardwareLimits({ GPU_CRITICAL_TEMP_C: "84", RAM_LOW_MIB: "abc" }).criticalC, 84);
  assert.equal(hardwareLimits({ RAM_LOW_MIB: "abc" }).lowRamMiB, 3_072);
});

test("classifica temperatura e RAM críticas; leituras ausentes não bloqueiam", () => {
  assert.match(criticalReason({ temperatureC: 88 }, limits) ?? "", /88 °C/);
  assert.equal(criticalReason({ temperatureC: 87 }, limits), undefined, "87 °C é o teto regulado pelo driver: tratado pelo tempo no watchdog");
  assert.match(criticalReason(ram(900), limits) ?? "", /RAM/);
  assert.equal(criticalReason({}, limits), undefined);
  assert.match(criticalReason({ temperatureC: 82, fanMinRpm: 0, fanMaxRpm: 5_000 }, limits) ?? "", /ventoinha a 0 RPM/);
  assert.equal(criticalReason({ temperatureC: 60, fanMinRpm: 0 }, limits), undefined, "ventoinha parada com GPU fria é normal");
  assert.match(criticalReason({ memPressure: 55 }, limits) ?? "", /Pressão de memória em 55%/);
  assert.equal(criticalReason({ memPressure: 5 }, limits), undefined);
  assert.equal(isRamLow({ ...ram(9_000), memPressure: 15 }, limits), true, "pressão alta libera recursos mesmo com RAM livre");
  assert.equal(isRamLow({ ...ram(9_000), memPressure: 1 }, limits), false);
  assert.equal(isRamLow(ram(2_000), limits), true);
  assert.equal(isRamLow(ram(5_000), limits), false);
});

test("espera esfriar até a temperatura de retomada", async () => {
  const waits: number[] = [];
  assert.equal(await waitForCooling({ limits, read: sequence([85, 75, 70]), isCancelled: () => false, onWait: ({ gpuC }) => waits.push(gpuC!), pollMs: 1 }), true);
  assert.deepEqual(waits, [85, 75]);
  assert.equal(await waitForCooling({ limits, read: sequence([60]), isCancelled: () => false, onWait: () => assert.fail("não deveria esperar"), pollMs: 1 }), true);
});

test("esfria pelo pico do trabalho anterior, mesmo que o sensor já tenha caído abaixo da pausa", async () => {
  const waits: number[] = [];
  assert.equal(await waitForCooling({ limits, read: sequence([79, 74, 70]), recentPeakC: 86, isCancelled: () => false, onWait: ({ gpuC }) => waits.push(gpuC!), pollMs: 1 }), true);
  assert.deepEqual(waits, [79, 74]);
  assert.equal(await waitForCooling({ limits, read: sequence([65]), recentPeakC: 86, isCancelled: () => false, onWait: () => assert.fail("já está frio"), pollMs: 1 }), true);
});

test("cancelamento e prazo de resfriamento", async () => {
  assert.equal(await waitForCooling({ limits, read: sequence([85]), isCancelled: () => true, onWait: () => undefined, pollMs: 1 }), false);
  await assert.rejects(waitForCooling({ limits, read: sequence([85]), isCancelled: () => false, onWait: () => undefined, pollMs: 1, timeoutMs: 5 }), /não esfriou/);
});

test("watchdog tolera o teto regulado por tempo limitado e interrompe se persistir", async () => {
  let clock = 0;
  const reasons: string[] = [];
  const temperatures = [87, 87, 86, 87, 87, 87];
  let index = 0;
  const watchdog = startWatchdog((reason) => reasons.push(reason), { limits, intervalMs: 1, now: () => clock, read: async () => { clock += 30_000; return { temperatureC: temperatures[Math.min(index++, temperatures.length - 1)] }; } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  watchdog.stop();
  // 87 por 30 s, cai para 86 (zera), depois 87 contínuo: dispara ao completar 60 s.
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /87 °C por mais de 60 s/);
  assert.equal(index, 6);
});

test("watchdog dispara uma única vez em situação crítica", async () => {
  const reasons: string[] = [];
  const watchdog = startWatchdog((reason) => reasons.push(reason), { limits, read: sequence([60, 88, 90]), intervalMs: 1 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  watchdog.stop();
  assert.equal(reasons.length, 1);
  assert.equal(watchdog.peakC(), 88);
  assert.match(reasons[0]!, /88 °C/);
});

test("CPU: espera esfriar acima da pausa e mostra só o que falta abaixar", async () => {
  const states: Array<{ gpuC?: number; cpuC?: number }> = [];
  let index = 0;
  const samples: Sample[] = [{ temperatureC: 60, cpuTemperatureC: 93 }, { temperatureC: 60, cpuTemperatureC: 80 }, { temperatureC: 60, cpuTemperatureC: 75 }];
  assert.equal(await waitForCooling({ limits, read: async () => samples[Math.min(index++, samples.length - 1)]!, isCancelled: () => false, onWait: (state) => states.push(state), pollMs: 1 }), true);
  assert.deepEqual(states, [{ cpuC: 93 }, { cpuC: 80 }]);
  assert.equal(await waitForCooling({ limits, read: async () => ({ temperatureC: 60, cpuTemperatureC: 89 }), isCancelled: () => false, onWait: () => assert.fail("89 °C está abaixo da pausa"), pollMs: 1 }), true);
});

test("CPU: picos curtos são tolerados; 97 °C contínuos ou o TjMax contínuo interrompem", async () => {
  assert.equal(criticalReason({ cpuTemperatureC: 98 }, limits), undefined, "pico tratado pelo tempo no watchdog");
  assert.equal(criticalReason({ cpuTemperatureC: 100 }, limits), undefined, "rajada do turbo no TjMax: só o tempo contínuo interrompe");
  let clock = 0;
  const reasons: string[] = [];
  const cpu = [98, 92, 97, 98, 99];
  let index = 0;
  const watchdog = startWatchdog((reason) => reasons.push(reason), { limits, intervalMs: 1, now: () => clock, read: async () => { clock += 15_000; return { temperatureC: 70, cpuTemperatureC: cpu[Math.min(index++, cpu.length - 1)] }; } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  watchdog.stop();
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /CPU em 97 °C ou mais por mais de 30 s/);
});

test("CPU: rajadas de 100 °C passam; 100 °C por 10 s seguidos interrompe", async () => {
  let clock = 0;
  const reasons: string[] = [];
  const cpu = [100, 88, 100, 100, 100];
  let index = 0;
  const watchdog = startWatchdog((reason) => reasons.push(reason), { limits, intervalMs: 1, now: () => clock, read: async () => { clock += 5_000; return { temperatureC: 70, cpuTemperatureC: cpu[Math.min(index++, cpu.length - 1)] }; } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  watchdog.stop();
  assert.equal(reasons.length, 1);
  assert.match(reasons[0]!, /CPU em 100 °C \(limite máximo do processador\) por mais de 10 s/);
  assert.equal(index, 5, "a rajada isolada (100 → 88) não interrompeu");
});
