import { test } from "node:test";
import assert from "node:assert/strict";
import { signSession, signTicket, verifySession, verifyTicket } from "../src/ticket.ts";
import { userKey } from "../cell/instances.ts";

const SECRET = "s3cr3t-de-prueba";
const later = () => Math.floor(Date.now() / 1000) + 3600;

test("la sesión firmada se verifica y regresa quién entró", async () => {
  const tok = await signSession(SECRET, { u: "abc", email: "ana@ejemplo.mx", name: "Ana", exp: later() });
  assert.deepEqual(await verifySession(SECRET, tok), { u: "abc", email: "ana@ejemplo.mx", name: "Ana", exp: (await verifySession(SECRET, tok))!.exp });
});

test("sesión vencida, manipulada o con otra llave no vale", async () => {
  const old = await signSession(SECRET, { u: "abc", email: "a@b.mx", exp: Math.floor(Date.now() / 1000) - 1 });
  assert.equal(await verifySession(SECRET, old), null);
  const tok = await signSession(SECRET, { u: "abc", email: "a@b.mx", exp: later() });
  const [p, sig] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "otro", email: "x@y.mx", exp: later(), k: "session" })).toString("base64url");
  assert.equal(await verifySession(SECRET, `${forged}.${sig}`), null);
  assert.equal(await verifySession("otra-llave", tok), null);
  assert.equal(await verifySession(SECRET, `${p}.`), null);
});

test("un ticket de documento no sirve como sesión, ni una sesión como ticket", async () => {
  const ticket = await signTicket(SECRET, { doc: "abc123", role: "edit", exp: later(), sub: "a@b.mx" });
  assert.equal(await verifySession(SECRET, ticket), null);
  const sess = await signSession(SECRET, { u: "abc", email: "a@b.mx", exp: later() });
  assert.equal(await verifyTicket(SECRET, sess, "abc123"), null);
});

test("la llave del usuario es estable, sin el correo y no distingue mayúsculas", async () => {
  const k = await userKey("Ana@Ejemplo.MX ");
  assert.equal(k, await userKey("ana@ejemplo.mx"));
  assert.match(k, /^[0-9a-f]{24}$/);
  assert.ok(!k.includes("ana"));
});
