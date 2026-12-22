import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";

/**
 * Turbo da Acer só durante as gerações: antes do trabalho pesado na GPU, aplica o perfil Turbo
 * (índice 5) com ventoinhas no máximo pelo helper do PredatorSense; ao esvaziar a fila, volta ao
 * perfil e ao modo de ventoinha que estavam antes.
 *
 * O helper exige root e o PredatorSense o chama via `pkexec` com senha de administrador. O app
 * só troca o perfil se a regra polkit `ops/49-local-ai-studio-predator.rules` autorizar o usuário
 * para estes três comandos exatos. Antes de cada `pkexec` confere com `pkcheck`, sem interação,
 * para nunca abrir um pedido de senha na tela: só root pode enviar o comando ao `pkcheck`, então a
 * consulta vai sem ele e a regra a autoriza (consultar não executa nada). Sem a regra, segue sem
 * Turbo e avisa no log.
 */
export const PREDATOR_HELPER = "/opt/predator-sense/predator-sense-helper";
export const ACER_THERMAL_FILE = "/sys/devices/platform/acer-wmi/thermal_profile";
export const TURBO_INDEX = 5;
const ACTION_ID = "com.predator.sense.helper";

type Exec = (file: string, args: string[]) => Promise<{ stdout: string }>;
const execFileAsync = promisify(execFile);
const defaultExec: Exec = (file, args) => execFileAsync(file, args, { timeout: 15_000 });

export type AcerState = { index: number; fanMode: "auto" | "max" };
export type TurboDeps = { exec?: Exec; readThermal?: () => Promise<string>; pid?: number; log?: (message: string) => void; enabled?: boolean };

export function turboEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env.ACER_TURBO_ON_GENERATE ?? "1").trim() !== "0";
}

export class AcerTurbo {
  private previous: AcerState | undefined;
  private warned = false;
  private readonly exec: Exec;
  private readonly readThermal: () => Promise<string>;
  private readonly pid: number;
  private readonly log: (message: string) => void;
  private readonly enabled: boolean;

  constructor(deps: TurboDeps = {}) {
    this.exec = deps.exec ?? defaultExec;
    this.readThermal = deps.readThermal ?? (() => readFile(ACER_THERMAL_FILE, "utf8"));
    this.pid = deps.pid ?? process.pid;
    this.log = deps.log ?? ((message) => console.warn(`[turbo] ${message}`));
    this.enabled = deps.enabled ?? turboEnabled();
  }

  /** Estado atual (perfil e ventoinhas), ou `undefined` sem o driver/helper da Acer. */
  async read(): Promise<AcerState | undefined> {
    try {
      const index = Number((await this.readThermal()).trim());
      const fan = (await this.exec(PREDATOR_HELPER, ["fan-mode-read"])).stdout.trim().toLowerCase();
      if (!Number.isInteger(index) || (fan !== "auto" && fan !== "max")) return undefined;
      return { index, fanMode: fan };
    } catch { return undefined; }
  }

  /** Liga Turbo + ventoinhas no máximo (uma vez por fila). Retorna true se o Turbo ficou ativo. */
  async engage(): Promise<boolean> {
    if (!this.enabled) return false;
    if (this.previous) return true;
    const current = await this.read();
    if (!current) return false;
    if (current.index === TURBO_INDEX && current.fanMode === "max") return true;
    if (!(await this.run(["thermal-profile", String(TURBO_INDEX)]))) return false;
    this.previous = current;
    await this.run(["fan-max"]);
    this.log(`Turbo ativado para a geração (antes: perfil ${current.index}, ventoinhas ${current.fanMode}).`);
    return true;
  }

  /** Volta ao perfil e ao modo de ventoinha de antes do `engage`. */
  async restore(): Promise<void> {
    const previous = this.previous;
    if (!previous) return;
    this.previous = undefined;
    await this.run(["thermal-profile", String(previous.index)]);
    await this.run([previous.fanMode === "max" ? "fan-max" : "fan-auto"]);
    this.log(`Perfil restaurado (perfil ${previous.index}, ventoinhas ${previous.fanMode}).`);
  }

  /** `pkcheck` sem interação antes do `pkexec`: sem a regra polkit, não abre pedido de senha. */
  private async run(args: string[]): Promise<boolean> {
    try {
      await this.exec("pkcheck", ["--action-id", ACTION_ID, "--process", String(this.pid)]);
    } catch {
      if (!this.warned) { this.warned = true; this.log("sem autorização polkit para o helper do PredatorSense; gerando sem Turbo. Instale ops/49-local-ai-studio-predator.rules (veja ops/README.md)."); }
      return false;
    }
    try { await this.exec("pkexec", [PREDATOR_HELPER, ...args]); return true; }
    catch (error) { this.log(`falha em "${args.join(" ")}": ${error instanceof Error ? error.message : String(error)}`); return false; }
  }
}
