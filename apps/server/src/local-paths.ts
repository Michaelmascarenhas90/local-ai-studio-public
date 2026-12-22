import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const aiRoot = join(homedir(), "ai");
const defaultState = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "local-ai-studio");
export const runsFile = resolve(process.env.RUNS_FILE || join(defaultState, "runs.json"));
export const stateDir = dirname(runsFile);
