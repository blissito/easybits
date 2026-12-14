import test from "node:test";
import assert from "node:assert/strict";
import { decide } from "../cell/limits.ts";

test("ventana fija: pasa hasta el máximo y luego dice cuándo reintentar", () => {
  const W = 60_000, t0 = 1_000_000_040_000; // 20 s dentro de una ventana
  let row: { window: number; n: number } | undefined;
  for (let i = 0; i < 3; i++) {
    const d = decide(row, 3, W, t0 + i);
    assert.equal(d.ok, true);
    assert.equal(d.left, 2 - i);
    row = d.save;
  }
  const no = decide(row, 3, W, t0 + 10);
  assert.equal(no.ok, false);
  assert.equal(no.save, undefined);
  assert.equal(no.retryAfter, 40);
});

test("al cambiar de ventana se reinicia la cuenta", () => {
  const W = 60_000, t0 = 1_000_000_020_000;
  const full = { window: t0 - (t0 % W), n: 3 };
  assert.equal(decide(full, 3, W, t0).ok, false);
  const next = decide(full, 3, W, t0 + W);
  assert.equal(next.ok, true);
  assert.deepEqual(next.save, { window: t0 + W - ((t0 + W) % W), n: 1 });
});

test("retryAfter nunca es 0 cuando se niega", () => {
  const W = 1000, t = 5_999; // a 1 ms del fin de la ventana
  assert.equal(decide({ window: 5000, n: 1 }, 1, W, t).retryAfter, 1);
});
