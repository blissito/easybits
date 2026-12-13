import test from "node:test";
import assert from "node:assert/strict";
import { offsetToPos, textHash, toMatches } from "../cell/spell.ts";

test("offsets de texto plano → posiciones con negritas y saltos en medio", () => {
  // «Hola **mundo** cruel»: tres nodos de texto seguidos (las marcas no ocupan posición) y un salto.
  const segs = [{ pos: 1, text: "Hola ", size: 5 }, { pos: 6, text: "mundo", size: 5 }, { pos: 11, size: 1 }, { pos: 12, text: "cruel", size: 5 }];
  assert.equal(offsetToPos(segs, 0), 1);
  assert.equal(offsetToPos(segs, 5), 6);
  assert.equal(offsetToPos(segs, 7), 8);
  assert.equal(offsetToPos(segs, 10), 11);
  assert.equal(offsetToPos(segs, 12), 14);
  assert.equal(offsetToPos(segs, 99), null);
});

test("filtra reglas de mayúscula y punto final en títulos", () => {
  const raw = { matches: [
    { offset: 0, length: 4, message: "m", replacements: [{ value: "a" }, { value: "b" }, { value: "c" }, { value: "d" }], rule: { id: "UPPERCASE_SENTENCE_START", issueType: "typographical" } },
    { offset: 5, length: 6, shortMessage: "Ortografía", replacements: [{ value: "error" }], rule: { id: "MORFOLOGIK_RULE_ES", issueType: "misspelling" } },
  ] };
  assert.equal(toMatches(raw).length, 2);
  assert.equal(toMatches(raw)[0].replacements.length, 3);
  const h = toMatches(raw, { heading: true });
  assert.deepEqual(h.map((m) => m.ruleId), ["MORFOLOGIK_RULE_ES"]);
  assert.equal(h[0].message, "Ortografía");
});

test("la huella cambia si cambia el texto", async () => {
  assert.equal(await textHash("hola"), await textHash("hola"));
  assert.notEqual(await textHash("hola"), await textHash("hola "));
});
