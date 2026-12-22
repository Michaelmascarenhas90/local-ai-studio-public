import { z } from "zod";

/**
 * Vistas do personagem. "left"/"right" se referem à imagem, não ao personagem: em "left" o rosto
 * e o corpo apontam para a borda ESQUERDA do quadro (perfil). A mesma convenção vale nos prompts.
 */
export const VIEWS = ["front", "back", "left", "right"] as const;
export type View = typeof VIEWS[number];
export type SceneView = View | "any";
export const VIEW_LABELS: Record<View, string> = { front: "frente", back: "costas", left: "perfil para a esquerda", right: "perfil para a direita" };
const VIEW_GUIDE = 'Directions: "front" = facing the camera; "back" = back turned to the camera; "left" = profile, face and body pointing to the LEFT edge of the image; "right" = profile pointing to the RIGHT edge of the image.';

// ---------- Análise da imagem base do personagem ----------

export const characterAnalysisSchema = {
  type: "object", additionalProperties: false, required: ["description", "setting", "fullBody", "facing"],
  properties: { description: { type: "string" }, setting: { type: "string" }, fullBody: { type: "boolean" }, facing: { type: "string", enum: [...VIEWS] } },
};
/**
 * Mantém só traços fixos de aparência: frases sobre pose, direção do olhar ou cenário entrariam no
 * prompt de todas as cenas e puxariam o personagem para a mesma pose (ex.: "facing the camera").
 */
export function cleanDescription(text: string): string {
  const situational = /\b(fac(e|es|ing) (the )?(camera|viewer|forward|left|right|away)|standing|stands|sitting|sits|walking|posing|pose|looking|camera|background|scene|terrain|shore|beach|sea|ocean|rocks?|lighthouse|sky|sunset|sunrise|golden hour|lighting)\b/i;
  const kept = text.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.trim() && !situational.test(sentence));
  return (kept.length ? kept : [text]).join(" ").trim();
}
export const characterAnalysis = z.object({ description: z.string().trim().min(10).max(1_200).transform(cleanDescription), setting: z.string().trim().max(400).default(""), fullBody: z.boolean(), facing: z.enum(VIEWS) });
export type CharacterAnalysis = z.infer<typeof characterAnalysis>;
export const CHARACTER_ANALYSIS_PROMPT = [
  "Describe the main character in this image for a video generator that must keep the character identical in every shot.",
  "description: one English paragraph (max 70 words) with only fixed visual traits: apparent age, build, skin tone, face, hair (color, length, style), facial hair, clothing items with colors and materials, accessories. Do NOT mention pose, direction, camera, background, location or lighting.",
  "setting: one short English sentence describing only the background, location and lighting (used to place other views of the character in the same place).",
  "fullBody: true only if the whole body from head to feet is visible.",
  `facing: where the character faces. ${VIEW_GUIDE}`,
  "Answer only with the JSON object.",
].join("\n");

// ---------- Geração das outras vistas (SDXL) ----------

/**
 * Como pedir cada vista ao SDXL. Só costas e um perfil são gerados: o outro perfil é o espelho
 * horizontal do primeiro (mesmo personagem, direção garantida).
 */
export const VIEW_PROMPTS: Record<"back" | "profile", { prompt: string; negative: string }> = {
  back: { prompt: "photograph, wide full body shot, (view from behind:1.5), (person seen from the back:1.4), (facing away from the camera:1.4), back of the head and shoulders visible, entire body from head to feet visible", negative: "(face:1.4), (eyes:1.3), front view, facing the camera, looking at the viewer" },
  profile: { prompt: "photograph, wide full body shot, (strict side profile view:1.5), (person seen from the side:1.4), one eye visible, standing, entire body from head to feet visible", negative: "(front view:1.4), facing the camera, (back view:1.3), three-quarter view, looking at the viewer" },
};
export const VIEW_NEGATIVE = "close-up, portrait, headshot, cropped head, cropped body, cropped feet, illustration, painting, drawing, 3d render, cartoon, extra limbs, deformed body, bad anatomy, blurry, text, watermark";

// ---------- Planejamento: vista exigida por cena ----------

export const viewPlanSchema = { type: "object", additionalProperties: false, required: ["views"], properties: { views: { type: "array", items: { type: "string", enum: [...VIEWS, "any"] } } } };
export const viewPlan = z.object({ views: z.array(z.enum([...VIEWS, "any"])) });
export function viewPlanPrompt(actions: string[]): string {
  return [
    "For each scene action of a short video, decide which view of the main character the scene should START from so the action looks right.",
    `${VIEW_GUIDE} Use "front" when the action shows the face or an expression (smiling, talking, looking at the camera, shading the eyes), "back" when the character walks away or looks at something far ahead, "left"/"right" for clear profile actions, and "any" when the view does not matter.`,
    `Return {"views": [...]} with exactly ${actions.length} items, in order.`,
    "Scene actions:",
    ...actions.map((action, index) => `${index + 1}. ${action}`),
  ].join("\n");
}

/**
 * Decide se a cena começa num corte para uma vista do personagem ou continua do último quadro.
 * Corta só quando a cena exige uma vista diferente da atual e existe imagem daquela vista.
 */
export function chooseStart(required: SceneView | undefined, facing: View | undefined, available: readonly View[]): View | undefined {
  if (!required || required === "any" || required === facing) return undefined;
  return available.includes(required) ? required : undefined;
}

// ---------- Conferência de cada cena ----------

export const sceneCheck = z.object({ eyesVisible: z.number().int().min(0).max(2).optional(), facing: z.enum(VIEWS), faceVisible: z.boolean(), sameCharacter: z.number().int().min(0).max(10), deformation: z.number().int().min(0).max(10), issues: z.string().max(600) });
export type SceneCheck = z.infer<typeof sceneCheck>;
/** Direção efetiva da cena: os olhos visíveis decidem frente/costas/perfil; `facing` só escolhe o lado do perfil. */
export function sceneFacing(check: Pick<SceneCheck, "eyesVisible" | "facing">): View {
  if (check.eyesVisible === 0) return "back";
  if (check.eyesVisible === 2) return "front";
  if (check.eyesVisible === 1) return check.facing === "right" ? "right" : "left";
  return check.facing;
}

/** Aprova se o personagem se mantém e não há deformação relevante; a nota decide a melhor tentativa. */
export function checkVerdict(check: SceneCheck): { acceptable: boolean; score: number } {
  return { acceptable: check.sameCharacter >= 6 && check.deformation <= 4, score: check.sameCharacter - check.deformation };
}

// ---------- Juiz por recorte e atributos (substitui notas subjetivas) ----------

/**
 * O qwen2.5vl localiza bem pessoas (coordenadas em pixels da imagem enviada, cujos lados devem ser
 * múltiplos de 28). Recortar a pessoa e perguntar atributos simples é bem mais confiável do que
 * pedir notas de “mesmo personagem” sobre a imagem inteira.
 */
export const personBoxSchema = { type: "object", additionalProperties: false, required: ["found", "box"], properties: { found: { type: "boolean" }, box: { type: "array", items: { type: "integer" }, minItems: 4, maxItems: 4 } } };
export const personBox = z.object({ found: z.boolean(), box: z.array(z.number()).length(4) });
export const PERSON_BOX_PROMPT = "Locate the main person in this image. Return found=true and box=[x1, y1, x2, y2] (bbox_2d in pixel coordinates) covering the whole person from the top of the head to the feet. If there is no person, found=false and box=[0,0,0,0]. Answer only with the JSON object.";

/**
 * Grade em que o qwen2.5vl devolve coordenadas: o Ollama redimensiona TODA imagem (aumentando ou
 * reduzindo) para ~1024 blocos de 28×28 px mantendo a proporção. Medido: 1344×768 → 1176×672,
 * igual para entradas de 896 ou 448 px. As caixas precisam ser convertidas a partir desta grade.
 */
export const QWEN_VL_MAX_PIXELS = 1_024 * 28 * 28;
export function modelGrid(width: number, height: number, maxPixels = QWEN_VL_MAX_PIXELS): { width: number; height: number } {
  const beta = Math.sqrt(width * height / maxPixels);
  return { width: Math.max(28, Math.floor(width / beta / 28) * 28), height: Math.max(28, Math.floor(height / beta / 28) * 28) };
}

/** Região de recorte (coordenadas da imagem original) com folga; `undefined` se a caixa for implausível. */
export function cropRegion(box: number[], frame: { width: number; height: number }, original: { width: number; height: number }, padding = 0.12): { x: number; y: number; width: number; height: number } | undefined {
  const [x1, y1, x2, y2] = box.map(Number) as [number, number, number, number];
  if (![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return undefined;
  const sx = original.width / frame.width; const sy = original.height / frame.height;
  const w = (x2 - x1) * sx; const h = (y2 - y1) * sy;
  if (w * h < original.width * original.height * 0.01) return undefined;
  const x = Math.max(0, Math.floor(x1 * sx - w * padding)); const y = Math.max(0, Math.floor(y1 * sy - h * padding));
  const right = Math.min(original.width, Math.ceil(x2 * sx + w * padding)); const bottom = Math.min(original.height, Math.ceil(y2 * sy + h * padding));
  return { x, y, width: right - x, height: bottom - y };
}

export const personAttributesSchema = {
  type: "object", additionalProperties: false, required: ["face", "noseDirection", "upperColor", "lowerColor", "hairColor", "wholeBody", "photo", "deformation"],
  properties: {
    face: { type: "string", enum: ["hidden", "side", "front"] }, noseDirection: { type: "string", enum: ["left", "right", "none"] },
    upperColor: { type: "string" }, lowerColor: { type: "string" }, hairColor: { type: "string" },
    wholeBody: { type: "boolean" }, photo: { type: "boolean" }, deformation: { type: "integer", minimum: 0, maximum: 10 },
  },
};
export const personAttributes = z.object({ face: z.enum(["hidden", "side", "front"]), noseDirection: z.enum(["left", "right", "none"]), upperColor: z.string().trim().max(40), lowerColor: z.string().trim().max(40), hairColor: z.string().trim().max(40), wholeBody: z.boolean(), photo: z.boolean(), deformation: z.number().int().min(0).max(10) });
export type PersonAttributes = z.infer<typeof personAttributes>;
export const PERSON_ATTRIBUTES_PROMPT = [
  "This image is a crop around one person. Answer with simple, literal observations.",
  'face: "hidden" if you cannot see the face (person seen from behind), "side" if you see the face from the side (profile: one eye, nose silhouette), "front" if the face looks toward the viewer.',
  'noseDirection: the image edge the nose points to ("left" or "right"), or "none" if the face is hidden or frontal.',
  "upperColor: ONE basic color word for the main upper garment (coat, jacket or shirt on top). lowerColor: ONE basic color word for trousers/skirt. hairColor: ONE basic color word.",
  "wholeBody: true if the whole person from the top of the head to the feet is inside the image.",
  "photo: true if it is a realistic photograph, false for illustration, painting or 3D render.",
  "deformation: 0-10 anatomical or visual defects (0 = none; 10 = severely deformed).",
  "Answer only with the JSON object.",
].join("\n");

const COLOR_FAMILIES: Record<string, string> = {
  red: "red", crimson: "red", scarlet: "red", maroon: "red", burgundy: "red", wine: "red", vermilion: "red",
  blue: "blue", navy: "blue", azure: "blue", cobalt: "blue", teal: "blue", indigo: "blue",
  green: "green", olive: "green", lime: "green", emerald: "green",
  yellow: "yellow", gold: "yellow", golden: "yellow", mustard: "yellow",
  orange: "orange", amber: "orange", rust: "orange",
  brown: "brown", tan: "brown", beige: "brown", khaki: "brown", camel: "brown", chocolate: "brown",
  black: "black", charcoal: "black", dark: "black",
  white: "white", ivory: "white", cream: "white", silver: "white", platinum: "white",
  gray: "gray", grey: "gray",
  purple: "purple", violet: "purple", lilac: "purple", magenta: "purple",
  pink: "pink", rose: "pink",
};
/** Reduz um nome de cor livre a uma família básica (“navy blue” → blue); cinza e branco no cabelo contam juntos. */
export function colorFamily(word: string, hair = false): string {
  const tokens = word.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  const family = [...tokens].reverse().map((token) => COLOR_FAMILIES[token]).find(Boolean) ?? tokens.at(-1) ?? "";
  return hair && (family === "gray" || family === "white") ? "white-gray" : family;
}

export type IdentityReference = { upperColor: string; lowerColor: string; hairColor: string };
export function referenceFrom(attributes: PersonAttributes): IdentityReference {
  return { upperColor: colorFamily(attributes.upperColor), lowerColor: colorFamily(attributes.lowerColor), hairColor: colorFamily(attributes.hairColor, true) };
}

/** Identidade por regras: cores da roupa de cima, de baixo e do cabelo comparadas com a frente. */
export function identityMatch(attributes: PersonAttributes, reference: IdentityReference): { score: number; mismatches: string[] } {
  const mismatches: string[] = [];
  const upper = colorFamily(attributes.upperColor); const lower = colorFamily(attributes.lowerColor); const hair = colorFamily(attributes.hairColor, true);
  const expectedUpper = colorFamily(reference.upperColor); const expectedLower = colorFamily(reference.lowerColor);
  if (upper !== expectedUpper) mismatches.push(`roupa de cima ${upper || "?"} (esperado ${expectedUpper})`);
  if (lower !== expectedLower) mismatches.push(`roupa de baixo ${lower || "?"} (esperado ${expectedLower})`);
  if (hair !== reference.hairColor) mismatches.push(`cabelo ${hair || "?"} (esperado ${reference.hairColor})`);
  // Roupa de cima pesa mais: é o que mais aparece em qualquer vista.
  const score = 10 - (upper !== expectedUpper ? 6 : 0) - (lower !== expectedLower ? 2 : 0) - (hair !== reference.hairColor ? 2 : 0);
  return { score, mismatches };
}

/** Direção pela visibilidade do rosto: oculto = costas, de lado = perfil (lado pelo nariz), de frente = frente. */
export function facingFromAttributes(attributes: PersonAttributes): View {
  if (attributes.face === "hidden") return "back";
  if (attributes.face === "front") return "front";
  return attributes.noseDirection === "right" ? "right" : "left";
}

/** Converte o resultado do juiz para o formato de conferência usado no roteiro e na interface. */
export function toSceneCheck(attributes: PersonAttributes, reference: IdentityReference | undefined): SceneCheck {
  const identity = reference ? identityMatch(attributes, reference) : { score: 10, mismatches: [] };
  const problems = [...identity.mismatches, ...(attributes.photo ? [] : ["não parece foto"]), ...(attributes.deformation > 4 ? [`deformação ${attributes.deformation}/10`] : [])];
  const facing = facingFromAttributes(attributes);
  return { eyesVisible: facing === "back" ? 0 : facing === "front" ? 2 : 1, facing, faceVisible: attributes.face !== "hidden", sameCharacter: identity.score, deformation: attributes.deformation, issues: problems.join("; ") };
}

/** Vista gerada: direção pelo rosto, corpo inteiro, foto e identidade por cores. */
export function judgeView(target: "back" | "profile", attributes: PersonAttributes, reference: IdentityReference): { usable: boolean; acceptable: boolean; score: number; facing: View; summary: string } {
  const facing = facingFromAttributes(attributes);
  const identity = identityMatch(attributes, reference);
  const rightDirection = target === "back" ? facing === "back" : facing === "left" || facing === "right";
  const usable = rightDirection && attributes.wholeBody && attributes.photo;
  const acceptable = usable && identity.score >= 8 && attributes.deformation <= 4;
  const summary = [`rosto ${({ hidden: "oculto", side: "de lado", front: "de frente" })[attributes.face]}`, `roupa ${colorFamily(attributes.upperColor)}/${colorFamily(attributes.lowerColor)}`, `cabelo ${colorFamily(attributes.hairColor, true)}`, attributes.wholeBody ? "corpo inteiro" : "corpo cortado", attributes.photo ? "foto" : "não é foto", `deformação ${attributes.deformation}/10`, ...identity.mismatches.map((item) => `≠ ${item}`)].join(", ");
  return { usable, acceptable, score: (usable ? 0 : -20) + identity.score - attributes.deformation, facing, summary };
}
