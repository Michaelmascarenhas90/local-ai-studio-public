import assert from "node:assert/strict";
import test from "node:test";
import { assertIdentityReference, type FaceReferenceCheck } from "./identity-reference.js";

const valid: FaceReferenceCheck = { count: 1, faces: [{ score: 0.96, faceWidth: 240, faceHeight: 260, coverage: 0.18 }] };

test("aceita exatamente um rosto claro e próximo", () => {
  assert.deepEqual(assertIdentityReference(valid), valid);
});

test("recusa nenhum rosto, várias pessoas e rosto pequeno", () => {
  assert.throws(() => assertIdentityReference({ count: 0, faces: [] }), /Nenhum rosto/);
  assert.throws(() => assertIdentityReference({ count: 2, faces: [valid.faces[0]!, valid.faces[0]!] }), /apenas uma pessoa/);
  assert.throws(() => assertIdentityReference({ count: 1, faces: [{ ...valid.faces[0]!, faceWidth: 60 }] }), /pequeno ou pouco nítido/);
});
