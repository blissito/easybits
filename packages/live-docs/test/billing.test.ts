import { test } from "node:test";
import assert from "node:assert/strict";
import { canCreate, isPro, planUpdateFromEvent, seatsOf } from "../cell/billing.ts";

const plan = (o: object) => ({ email: null, customerId: null, subId: null, status: null, periodEnd: null, docs: 0, ...o });

test("isPro: activa o en prueba; past_due sólo mientras dure lo pagado", () => {
  assert.equal(isPro(plan({ status: "active" })), true);
  assert.equal(isPro(plan({ status: "trialing" })), true);
  assert.equal(isPro(plan({ status: "past_due", periodEnd: Date.now() + 1000 })), true);
  assert.equal(isPro(plan({ status: "past_due", periodEnd: Date.now() - 1000 })), false);
  assert.equal(isPro(plan({ status: "canceled" })), false);
  assert.equal(isPro(plan({})), false);
});

test("canCreate: 3 documentos gratis, sin límite con Pro", () => {
  assert.equal(canCreate(plan({ docs: 2 })), true);
  assert.equal(canCreate(plan({ docs: 3 })), false);
  assert.equal(canCreate(plan({ docs: 30, status: "active" })), true);
});

test("webhook: ignora lo que no es de FancyFiles (la cuenta la comparten otras apps)", () => {
  assert.equal(planUpdateFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", status: "active", metadata: { type: "membership" } } } }), null);
  assert.equal(planUpdateFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", status: "active", metadata: { plan: "pro" } } } }), null);
  assert.equal(planUpdateFromEvent({ type: "checkout.session.completed", data: { object: { mode: "payment", metadata: { app: "fancyfiles", u: "abc" } } } }), null);
});

test("webhook: guarda cliente, suscripción, estado y fin del periodo", () => {
  const meta = { app: "fancyfiles", u: "abc" };
  assert.deepEqual(planUpdateFromEvent({ type: "checkout.session.completed", data: { object: { mode: "subscription", payment_status: "paid", customer: "cus_1", subscription: "sub_1", metadata: meta } } }), {
    u: "abc",
    set: { customerId: "cus_1", subId: "sub_1", status: "active" },
  });
  const upd = planUpdateFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", customer: "cus_1", status: "past_due", items: { data: [{ current_period_end: 1800000000 }] }, metadata: meta } } });
  assert.deepEqual(upd, { u: "abc", set: { customerId: "cus_1", subId: "sub_1", status: "past_due", periodEnd: 1800000000000 } });
  assert.equal(planUpdateFromEvent({ type: "customer.subscription.deleted", data: { object: { id: "sub_1", customer: "cus_1", status: "canceled", metadata: meta } } })?.set.status, "canceled");
});

import { blocksFromMarkdown, parseGallery } from "../src/blocks.ts";
test("galería: 2–4 imágenes en una línea", () => {
  assert.equal(parseGallery("![a](https://x.y/1.png)"), null);
  assert.deepEqual(parseGallery("![a](https://x.y/1.png) ![b](https://x.y/2.png)"), [{ alt: "a", src: "https://x.y/1.png" }, { alt: "b", src: "https://x.y/2.png" }]);
  assert.equal(parseGallery("hola ![a](https://x.y/1.png) ![b](https://x.y/2.png)"), null);
  assert.deepEqual(blocksFromMarkdown("![a](https://x.y/1.png) ![b](https://x.y/2.png)").map((b) => b.type), ["gallery"]);
});

test("equipo: los lugares salen de la quantity de la suscripción", () => {
  const upd = planUpdateFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", customer: "cus_1", status: "active", metadata: { app: "fancyfiles", u: "abc" }, items: { data: [{ quantity: 5, current_period_end: 1900000000 }] } } } });
  assert.equal(upd?.set.seats, 5);
  assert.equal(seatsOf({ seats: null }), 1);
  assert.equal(seatsOf({ seats: 5 }), 5);
});
