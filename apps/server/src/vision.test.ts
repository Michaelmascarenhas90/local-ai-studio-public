import assert from "node:assert/strict";
import test from "node:test";
import { modelGrid, characterAnalysis, checkVerdict, chooseStart, cleanDescription, colorFamily, cropRegion, facingFromAttributes, identityMatch, judgeView, referenceFrom, sceneCheck, sceneFacing, toSceneCheck, viewPlanPrompt, type PersonAttributes } from "./vision.js";

const front: PersonAttributes = { face: "front", noseDirection: "none", upperColor: "red", lowerColor: "navy blue", hairColor: "white", wholeBody: true, photo: true, deformation: 0 };
const reference = referenceFrom(front);

test("cores viram famílias básicas; cabelo branco e grisalho contam juntos", () => {
  assert.equal(colorFamily("Navy Blue"), "blue");
  assert.equal(colorFamily("crimson"), "red");
  assert.equal(colorFamily("light gray", true), "white-gray");
  assert.equal(colorFamily("white", true), "white-gray");
  assert.deepEqual(reference, { upperColor: "red", lowerColor: "blue", hairColor: "white-gray" });
});

test("costas com casaco azul em vez de vermelho são reprovadas por regra", () => {
  const blueBack = { ...front, face: "hidden" as const, upperColor: "blue", lowerColor: "black", hairColor: "gray" };
  const verdict = judgeView("back", blueBack, reference);
  assert.equal(verdict.facing, "back");
  assert.equal(verdict.acceptable, false);
  assert.match(verdict.summary, /≠ roupa de cima blue \(esperado red\)/);
  assert.equal(identityMatch(blueBack, reference).score, 2);
});

test("perfil de rosto pequeno vale pelo rosto de lado, sem depender de contar olhos", () => {
  const profile = { ...front, face: "side" as const, noseDirection: "right" as const };
  const verdict = judgeView("profile", profile, reference);
  assert.deepEqual([verdict.usable, verdict.acceptable, verdict.facing], [true, true, "right"]);
  assert.equal(judgeView("profile", { ...profile, face: "front" }, reference).usable, false, "de frente não é perfil");
  assert.equal(judgeView("back", { ...profile, face: "hidden", wholeBody: false }, reference).usable, false, "corpo cortado não serve");
  assert.equal(judgeView("back", { ...profile, face: "hidden", photo: false }, reference).usable, false, "ilustração não serve");
});

test("direção pelo rosto e conversão para a conferência das cenas", () => {
  assert.equal(facingFromAttributes({ ...front, face: "hidden" }), "back");
  assert.equal(facingFromAttributes({ ...front, face: "side", noseDirection: "left" }), "left");
  const deformed = toSceneCheck({ ...front, deformation: 7 }, reference);
  assert.equal(checkVerdict(deformed).acceptable, false);
  assert.match(deformed.issues, /deformação 7\/10/);
  const swapped = toSceneCheck({ ...front, upperColor: "green" }, reference);
  assert.equal(checkVerdict(swapped).acceptable, false, "mudou a roupa de cima: outro personagem");
  assert.deepEqual([toSceneCheck(front, undefined).sameCharacter, sceneFacing(toSceneCheck({ ...front, face: "hidden" }, reference))], [10, "back"]);
});

test("grade interna do modelo de visão: 1344×768 e suas reduções viram 1176×672", () => {
  assert.deepEqual(modelGrid(1344, 768), { width: 1176, height: 672 });
  assert.deepEqual(modelGrid(896, 504), { width: 1176, height: 672 }, "o Ollama também amplia imagens menores");
  const box = cropRegion([350, 70, 700, 490], modelGrid(896, 504), { width: 1344, height: 768 }, 0)!;
  assert.deepEqual([box.x, box.y, box.x + box.width, box.y + box.height], [400, 80, 800, 560]);
});

test("recorte da pessoa: escala da imagem reduzida para a original, com folga e limites", () => {
  const region = cropRegion([280, 56, 420, 476], { width: 896, height: 504 }, { width: 1344, height: 768 });
  assert.ok(region);
  assert.ok(region.x >= 0 && region.y >= 0 && region.x + region.width <= 1344 && region.y + region.height <= 768);
  assert.ok(region.width > 210 && region.height > 600, "a folga mantém a pessoa inteira");
  assert.equal(cropRegion([10, 10, 12, 12], { width: 896, height: 504 }, { width: 1344, height: 768 }), undefined, "caixa minúscula é descartada");
  assert.equal(cropRegion([50, 50, 40, 60], { width: 896, height: 504 }, { width: 1344, height: 768 }), undefined, "caixa invertida é descartada");
});

test("corta para a vista exigida só quando ela difere da atual e existe imagem dela", () => {
  assert.equal(chooseStart("front", "back", ["front", "back"]), "front");
  assert.equal(chooseStart("front", "front", ["front", "back"]), undefined, "mesma vista: continua do último quadro");
  assert.equal(chooseStart("left", "back", ["front", "back"]), undefined, "sem imagem da vista: continua");
  assert.equal(chooseStart("any", "back", ["front"]), undefined);
  assert.equal(chooseStart(undefined, undefined, ["front"]), undefined);
});

test("o planejamento pede exatamente uma vista por cena, na ordem", () => {
  const prompt = viewPlanPrompt(["He smiles", "He walks away"]);
  assert.match(prompt, /exactly 2 items/);
  assert.match(prompt, /1\. He smiles\n2\. He walks away/);
});

test("a descrição guarda só a aparência fixa, sem pose nem cenário", () => {
  const description = "The subject wears a jacket. The subject is sitting on a bench. The subject faces the camera.";
  assert.equal(cleanDescription(description), "The subject wears a jacket.");
  assert.equal(cleanDescription("Sitting on a bench."), "Sitting on a bench.");
  assert.equal(characterAnalysis.parse({ description, fullBody: true, facing: "front" }).description.includes("camera"), false);
  assert.equal(sceneCheck.safeParse({ facing: "front", faceVisible: true, sameCharacter: 11, deformation: 0, issues: "" }).success, false);
});
