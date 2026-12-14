import test from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { ydocToHtml } from "../cell/ssr.ts";

const el = (name: string, kids: (Y.XmlElement | Y.XmlText)[], attrs: Record<string, any> = {}) => {
  const e = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.insert(0, kids);
  return e;
};
const txt = (s: string, attrs?: Record<string, any>) => {
  const t = new Y.XmlText();
  t.insert(0, s, attrs);
  return t;
};

test("pinta título, encabezados, marcas, listas y tablas", () => {
  const d = new Y.Doc();
  d.getMap("meta").set("title", "Contrato");
  const f = d.getXmlFragment("default");
  f.insert(0, [
    el("heading", [txt("Datos")], { level: 2 }),
    el("paragraph", [txt("Hola "), txt("mundo", { bold: true })]),
    el("bulletList", [el("listItem", [el("paragraph", [txt("uno")])])]),
    el("table", [el("tableRow", [el("tableHeader", [el("paragraph", [txt("A")])])])]),
    el("paragraph", []),
  ]);
  const { title, html } = ydocToHtml(d);
  assert.equal(title, "Contrato");
  assert.match(html, /^<h2>Datos<\/h2><p>Hola <strong>mundo<\/strong><\/p><ul><li><p>uno<\/p><\/li><\/ul>/);
  assert.match(html, /<th><p>A<\/p><\/th>/);
  assert.match(html, /<p><br><\/p>$/);
});

test("escapa texto y bloquea ligas javascript:", () => {
  const d = new Y.Doc();
  d.getXmlFragment("default").insert(0, [
    el("paragraph", [txt('<img src=x onerror="alert(1)">'), txt("liga", { link: { href: "javascript:alert(1)" } })]),
    el("image", [], { src: "javascript:alert(1)", alt: '"><script>' }),
  ]);
  const { html } = ydocToHtml(d);
  assert.ok(!html.includes("<img src=x"));
  assert.ok(html.includes("&lt;img"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(!html.includes("<script>"));
});
