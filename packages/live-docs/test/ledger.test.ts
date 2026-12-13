import { test } from "node:test";
import assert from "node:assert/strict";
import * as Y from "yjs";
import { canUseClient, chainHash, deletedRanges, groupRevisions, newClients, replay, sha256Hex, updateStats, verifyChain, type EditMeta, type EditRow } from "../cell/ledger.ts";

const meta = (i: number, over: Partial<EditMeta> = {}): EditMeta => ({
  doc: "d1", at: 1_000 + i, who: "mail:ana@x.mx", name: "Ana", via: "personal", ipHash: sha256Hex("1.2.3.4"), uaHash: sha256Hex("ua"), ins: i, del: 0, dataHash: sha256Hex(String(i)), ...over,
});

test("cadena de hashes: cuadra y delata cualquier alteración", () => {
  const rows: Array<EditMeta & { hash: string }> = [];
  let prev = "";
  for (let i = 0; i < 5; i++) {
    const m = meta(i);
    prev = chainHash(prev, m);
    rows.push({ ...m, hash: prev });
  }
  assert.equal(verifyChain(rows), -1);
  assert.equal(verifyChain(rows.map((r, i) => (i === 2 ? { ...r, name: "Otra persona" } : r))), 2);
  assert.equal(verifyChain(rows.filter((_, i) => i !== 1)), 1, "borrar un eslabón rompe el siguiente");
});

test("clientID ajeno: sólo su dueño escribe con él", () => {
  assert.equal(canUseClient(undefined, "mail:ana@x.mx"), true);
  assert.equal(canUseClient("mail:ana@x.mx", "mail:ana@x.mx"), true);
  assert.equal(canUseClient("mail:ana@x.mx", "mail:beto@x.mx"), false);
  assert.equal(canUseClient("agent:Bot", "link"), false);
  assert.equal(canUseClient("link", "link"), true);
});

test("newClients ignora lo que el servidor ya tiene; stats y rangos borrados", () => {
  const server = new Y.Doc();
  const ana = new Y.Doc();
  ana.clientID = 11;
  const ups: Uint8Array[] = [];
  ana.on("update", (u: Uint8Array) => ups.push(u));
  ana.getText("t").insert(0, "hola mundo");
  Y.applyUpdate(server, ups[0]);
  const sv = Y.decodeStateVector(Y.encodeStateVector(server));
  assert.deepEqual(newClients(ups[0], sv), [], "reenvío: nada nuevo");
  ana.getText("t").delete(0, 5);
  assert.deepEqual(updateStats(ups[0]), { ins: 10, del: 0 });
  assert.deepEqual(updateStats(ups[1]), { ins: 0, del: 5 });
  assert.deepEqual(deletedRanges(ups[1]), [[11, 0, 5]]);
  ana.getText("t").insert(0, "!");
  assert.deepEqual(newClients(ups[2], sv), [11]);
});

test("revisiones: agrupa por persona con pausas < 5 min; el sistema no cuenta", () => {
  const r = (seq: number, at: number, who: string, name = who, via: EditRow["via"] = "personal"): EditRow => ({ seq, at, who, name, via, ins: 1, del: 0, hash: `h${seq}` });
  const revs = groupRevisions([
    r(1, 0, "agent:Bot", "Bot", "agent"),
    r(2, 1_000, "mail:ana", "Ana"),
    r(3, 2_000, "system", "Sistema", "system"),
    r(4, 3_000, "mail:ana", "Ana"),
    r(5, 400_000, "mail:ana", "Ana"),
    r(6, 401_000, "link", "Luis", "link"),
    r(7, 402_000, "link", "Eva", "link"),
  ]);
  assert.deepEqual(
    revs.map((v) => [v.name, v.from, v.to, v.edits, v.verified]),
    [["Bot", 0, 1, 1, true], ["Ana", 1, 4, 2, true], ["Ana", 4, 5, 1, true], ["Luis", 5, 6, 1, false], ["Eva", 6, 7, 1, false]],
  );
});

test("replay desde checkpoint = mismo texto que el documento en esa versión", () => {
  const doc = new Y.Doc();
  const ups: Uint8Array[] = [];
  doc.on("update", (u: Uint8Array) => ups.push(u));
  const t = doc.getText("t");
  t.insert(0, "uno ");
  t.insert(4, "dos ");
  const cp = Y.encodeStateAsUpdateV2(doc);
  t.delete(0, 4);
  t.insert(t.length, "tres");
  const v = new Y.Doc();
  Y.applyUpdateV2(v, replay(cp, ups.slice(2)));
  assert.equal(v.getText("t").toString(), "dos tres");
  const v1 = new Y.Doc();
  Y.applyUpdateV2(v1, replay(null, ups.slice(0, 2)));
  assert.equal(v1.getText("t").toString(), "uno dos ");
});
