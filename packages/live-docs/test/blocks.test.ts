import { test } from "node:test";
import assert from "node:assert/strict";
import { applyOps, blocksFromMarkdown, blocksToMarkdown, type Block } from "../src/blocks.ts";

const base = (): Block[] => [
  { id: "a", type: "h1", md: "Precios", status: "ok" },
  { id: "b", type: "p", md: "cargando…", status: "pending" },
];

test("insert después de un id, al inicio y al final", () => {
  const r = applyOps(base(), [
    { op: "insert", after: "a", block: { md: "x" } },
    { op: "insert", after: null, block: { type: "h2", md: "y" } },
    { op: "insert", block: { md: "z" } },
  ]);
  assert.equal(r.applied, 3);
  assert.deepEqual(r.blocks.map((b) => b.md), ["y", "Precios", "x", "cargando…", "z"]);
  assert.equal(r.changed.length, 3);
});

test("replace de un pendiente lo da por terminado", () => {
  const r = applyOps(base(), [{ op: "replace", id: "b", md: "listo" }], "agente");
  assert.equal(r.blocks[1].status, "ok");
  assert.equal(r.blocks[1].author, "agente");
});

test("fallos tipados y nada aplicado no cambia el arreglo", () => {
  const src = base();
  const r = applyOps(src, [{ op: "replace", id: "nope", md: "x" }, { op: "replace", id: "a" }, { op: "delete", id: "zz" }]);
  assert.equal(r.applied, 0);
  assert.deepEqual(r.failed.map((f) => f.reason), ["missing", "empty", "missing"]);
  assert.deepEqual(r.blocks, src);
});

test("markdown ida y vuelta", () => {
  const md = "# Título\n\nUn párrafo.\n\n- uno\n- [x] hecho\n\n> cita\n\n```\ncode\n```\n\n---";
  const blocks = blocksFromMarkdown(md);
  assert.deepEqual(blocks.map((b) => b.type), ["h1", "p", "li", "todo", "quote", "code", "hr"]);
  assert.equal(blocksToMarkdown(blocks), md);
});

test("listas numeradas y tablas", () => {
  const md = "1. uno\n1. dos\n\n| a | b |\n| --- | --- |\n| 1 | 2 |";
  const blocks = blocksFromMarkdown(md);
  assert.deepEqual(blocks.map((b) => b.type), ["ol", "ol", "table"]);
  assert.equal(blocksToMarkdown(blocks), md);
});
