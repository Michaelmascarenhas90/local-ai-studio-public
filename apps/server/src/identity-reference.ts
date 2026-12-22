import { aiRoot } from "./local-paths.js";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";

const execFileAsync = promisify(execFile);
const checker = fileURLToPath(new URL("../../../ops/check-face-reference.py", import.meta.url));
const python = process.env.COMFY_PYTHON ?? join(aiRoot, "apps/ComfyUI/.venv/bin/python");
const resultSchema = z.object({ count: z.number().int().min(0), faces: z.array(z.object({ score: z.number(), faceWidth: z.number(), faceHeight: z.number(), coverage: z.number() })) });

export type FaceReferenceCheck = z.infer<typeof resultSchema>;

export function assertIdentityReference(result: FaceReferenceCheck): FaceReferenceCheck {
  if (result.count === 0) throw new Error("Nenhum rosto foi detectado. Use uma foto frontal, nítida e bem iluminada.");
  if (result.count > 1) throw new Error("A referência deve mostrar apenas uma pessoa. Recorte a foto e tente novamente.");
  const face = result.faces[0]!;
  if (face.score < 0.5 || face.faceWidth < 80 || face.faceHeight < 80) throw new Error("O rosto está pequeno ou pouco nítido. Use uma foto mais próxima e bem iluminada.");
  return result;
}

/** InsightFace é o mesmo detector usado pelo workflow; validar antes evita gastar uma geração inteira. */
export async function checkIdentityReference(file: string): Promise<FaceReferenceCheck> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(python, [checker, file], { timeout: 300_000, maxBuffer: 2 * 1024 * 1024 }));
  } catch (error) {
    throw new Error(`Não foi possível analisar o rosto localmente: ${error instanceof Error ? error.message : "erro inesperado"}`);
  }
  const json = stdout.trim().split(/\r?\n/).at(-1);
  let decoded: unknown;
  try { decoded = json ? JSON.parse(json) : undefined; } catch { decoded = undefined; }
  const result = resultSchema.safeParse(decoded);
  if (!result.success) throw new Error("O verificador local devolveu uma resposta inválida.");
  return assertIdentityReference(result.data);
}
