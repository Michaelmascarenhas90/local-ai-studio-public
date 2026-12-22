import assert from "node:assert/strict";
import test from "node:test";
import { parseFans, parsePressure, addSample, formatMetricsEntry, parseGpuCsv, parseMeminfo, startTelemetry, type Telemetry } from "./telemetry.js";

test("lê temperatura e VRAM do nvidia-smi", () => {
  assert.deepEqual(parseGpuCsv("42, 13, 8192\n"), { temperatureC: 42, vramMiB: 13, vramTotalMiB: 8192 });
  assert.deepEqual(parseGpuCsv("[N/A], 13, 8192\n"), {});
});

test("calcula RAM usada a partir de MemAvailable", () => {
  assert.deepEqual(parseMeminfo("MemTotal:  2048000 kB\nMemFree: 1 kB\nMemAvailable:  1024000 kB\n"), { ramMiB: 1000, ramTotalMiB: 2000 });
  assert.deepEqual(parseMeminfo("nada"), {});
});

test("guarda o valor inicial e o pico", () => {
  let telemetry: Telemetry = {};
  for (const vramMiB of [13, 7500, 4000]) telemetry = addSample(telemetry, { vramMiB });
  assert.deepEqual(telemetry.vramMiB, { start: 13, peak: 7500 });
});

test("amostra até ser parado", async () => {
  let reads = 0;
  const sampler = startTelemetry(1, async () => ({ temperatureC: 40 + ++reads }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const telemetry = await sampler.stop();
  assert.equal(telemetry.temperatureC?.start, 41);
  assert.ok((telemetry.temperatureC?.peak ?? 0) > 41);
});

test("registra métricas sem conteúdo da execução", () => {
  const text = formatMetricsEntry({
    id: "abc", kind: "video", status: "completed", finishedAt: new Date("2000-01-01T00:00:00Z"), queueSeconds: 1.25, durationSeconds: 50,
    telemetry: { temperatureC: { start: 42, peak: 67 }, vramMiB: { start: 13, peak: 7573 }, vramTotalMiB: 8192 },
  });
  assert.doesNotMatch(text, /Solicitação:|Parâmetros:|Output:|Erro:/);
  for (const expected of ["| vídeo | completed | abc", "Tempo para concluir: 50.0 s (espera na fila: 1.3 s)", "Temperatura da GPU: pico 67 °C (início 42 °C)", "VRAM: pico 7573 MiB de 8192 MiB (início 13 MiB)", "RAM: indisponível"]) {
    assert.ok(text.includes(expected), expected);
  }
});

test("lê as ventoinhas e ignora leituras inválidas", () => {
  assert.deepEqual(parseFans([5000, 5769]), { fanMinRpm: 5000, fanMaxRpm: 5769 });
  assert.deepEqual(parseFans([Number.NaN]), {});
});

test("lê a pressão de memória (PSI full avg10)", () => {
  assert.deepEqual(parsePressure("some avg10=0.03 avg60=1.01 avg300=1.54 total=1\nfull avg10=12.50 avg60=1.01 avg300=1.54 total=1\n"), { memPressure: 12.5 });
  assert.deepEqual(parsePressure("garbage"), {});
});

test("lê a CPU pelo sensor do pacote, com o núcleo mais quente como alternativa", async () => {
  const { parseCoretemp } = await import("./telemetry.js");
  assert.deepEqual(parseCoretemp([{ label: "Core 0", milliC: 91_000 }, { label: "Package id 0", milliC: 84_400 }]), { cpuTemperatureC: 84 });
  assert.deepEqual(parseCoretemp([{ label: "Core 0", milliC: 71_000 }, { label: "Core 5", milliC: 88_600 }]), { cpuTemperatureC: 89 });
  assert.deepEqual(parseCoretemp([]), {});
});

test("traduz o perfil térmico da Acer e o modo das ventoinhas da PredatorSense", async () => {
  const { parseAcerThermal, parseFanMode } = await import("./telemetry.js");
  assert.equal(parseAcerThermal("1\n"), "Balanced");
  assert.equal(parseAcerThermal("5"), "Turbo");
  assert.equal(parseAcerThermal("0x4"), "Performance");
  assert.equal(parseAcerThermal("9"), "índice 9");
  assert.equal(parseAcerThermal(""), undefined);
  assert.equal(parseFanMode("auto\n"), "auto");
  assert.equal(parseFanMode("MAX"), "max");
  assert.equal(parseFanMode("erro"), undefined);
});
