import { test } from "node:test";
import assert from "node:assert/strict";
import { accessFor, effectiveRole } from "../src/access.ts";

test("acceso general: sólo limita ligas anónimas", () => {
  // Dueño e invitaciones personales entran igual, aunque el documento esté cerrado.
  assert.equal(effectiveRole("admin", undefined, "invited"), "admin");
  assert.equal(effectiveRole("edit", "personal", "invited"), "edit");
  // Ligas anónimas: cerrado = fuera; ver = baja a lectura; editar = lo que diga la liga.
  assert.equal(effectiveRole("edit", undefined, "invited"), null);
  assert.equal(effectiveRole("edit", "link", "view"), "view");
  assert.equal(effectiveRole("view", undefined, "edit"), "view");
  assert.equal(effectiveRole("edit", undefined, "edit"), "edit");
});

test("pedir una liga abre el acceso sólo hacia arriba", () => {
  assert.equal(accessFor("invited", "view"), "view");
  assert.equal(accessFor("view", "edit"), "edit");
  assert.equal(accessFor("edit", "view"), "edit");
});
