import assert from "node:assert/strict";
import test from "node:test";
import { AcerTurbo, PREDATOR_HELPER, turboEnabled } from "./acer-turbo.js";

/** Simula o helper e o polkit: guarda os comandos executados e o estado da Acer. */
function fakeAcer(options: { index: number; fan: "auto" | "max"; authorized: boolean }) {
  const state = { index: options.index, fan: options.fan };
  const calls: string[] = [];
  const logs: string[] = [];
  const exec = async (file: string, args: string[]) => {
    if (file === PREDATOR_HELPER && args[0] === "fan-mode-read") return { stdout: `${state.fan}\n` };
    if (file === "pkcheck") { calls.push("pkcheck"); if (!options.authorized) throw new Error("not authorized"); return { stdout: "" }; }
    if (file === "pkexec") {
      calls.push(args.slice(1).join(" "));
      if (args[1] === "thermal-profile") state.index = Number(args[2]);
      if (args[1] === "fan-max") state.fan = "max";
      if (args[1] === "fan-auto") state.fan = "auto";
      return { stdout: "" };
    }
    throw new Error(`inesperado: ${file} ${args.join(" ")}`);
  };
  const turbo = new AcerTurbo({ exec, readThermal: async () => `${state.index}\n`, pid: 42, log: (message) => logs.push(message), enabled: true });
  return { turbo, state, calls, logs };
}

test("liga Turbo com ventoinhas no máximo e restaura o perfil anterior", async () => {
  const { turbo, state, calls } = fakeAcer({ index: 1, fan: "auto", authorized: true });
  assert.equal(await turbo.engage(), true);
  assert.deepEqual(state, { index: 5, fan: "max" });
  assert.equal(await turbo.engage(), true, "segunda geração da fila não troca de novo");
  await turbo.restore();
  assert.deepEqual(state, { index: 1, fan: "auto" });
  assert.deepEqual(calls.filter((call) => !call.startsWith("pkcheck")), ["thermal-profile 5", "fan-max", "thermal-profile 1", "fan-auto"]);
  await turbo.restore();
  assert.equal(calls.filter((call) => !call.startsWith("pkcheck")).length, 4, "restaurar de novo não faz nada");
});

test("já em Turbo no máximo: não troca nem restaura", async () => {
  const { turbo, calls } = fakeAcer({ index: 5, fan: "max", authorized: true });
  assert.equal(await turbo.engage(), true);
  await turbo.restore();
  assert.deepEqual(calls, []);
});

test("sem a regra polkit: não chama pkexec (nenhum pedido de senha) e avisa uma vez", async () => {
  const { turbo, state, calls, logs } = fakeAcer({ index: 1, fan: "auto", authorized: false });
  assert.equal(await turbo.engage(), false);
  assert.equal(await turbo.engage(), false);
  assert.deepEqual(state, { index: 1, fan: "auto" });
  assert.ok(calls.every((call) => call.startsWith("pkcheck")));
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /49-local-ai-studio-predator\.rules/);
});

test("pode ser desligado por ACER_TURBO_ON_GENERATE=0", () => {
  assert.equal(turboEnabled({}), true);
  assert.equal(turboEnabled({ ACER_TURBO_ON_GENERATE: "0" }), false);
});
