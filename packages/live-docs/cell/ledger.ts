/**
 * Bitácora de autoría de un documento: quién escribió qué y cuándo, sellado por el SERVIDOR.
 *
 * Cada update de Yjs aceptado queda como una fila (`edits`) con su autor (sacado del ticket verificado,
 * nunca de lo que diga el navegador), la hora del servidor y un hash encadenado con la fila anterior:
 * si alguien altera o borra una fila, la cadena deja de cuadrar. Cada `clientID` de Yjs se ata a la
 * primera identidad que lo usa (`yclients`), y así cada letra del documento tiene dueño.
 *
 * Aquí sólo hay funciones puras (se prueban en Node); el DO las usa con su SQLite.
 */
import * as Y from "yjs";
import { digest } from "lib0/hash/sha256";

/** Cómo entró quien escribe. `personal` = liga enviada a su correo (verificado); `link` = liga compartida. */
export type Via = "personal" | "account" | "link" | "agent" | "alarm" | "import" | "system";

export interface Who {
  /** Identidad estable: `mail:<correo>`, `agent:<nombre>`, `alarm:<id>`, `link`, `system`, `import`. */
  key: string;
  name: string;
  via: Via;
  ip?: string;
  ua?: string;
}

export interface EditMeta {
  doc: string;
  at: number;
  who: string;
  name: string;
  via: Via;
  /** sha256 de la IP y del navegador: la cadena se verifica sin exponerlos (el dueño ve los valores). */
  ipHash: string;
  uaHash: string;
  ins: number;
  del: number;
  dataHash: string;
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const utf8 = new TextEncoder();

export const sha256Hex = (data: Uint8Array | string) => hex(digest(typeof data === "string" ? utf8.encode(data) : data));

/** Texto exacto que se firma en cada eslabón (también lo publica la evidencia para verificarla). */
export const HASH_RULE =
  "hash = sha256(prevHash + '\\n' + JSON.stringify([doc, at, who, name, via, ipHash, uaHash, ins, del, dataHash])); ipHash = sha256(ip ?? ''), uaHash = sha256(ua ?? ''), dataHash = sha256(update de Yjs); el primero usa prevHash = ''";

export function chainHash(prevHash: string, m: EditMeta): string {
  return sha256Hex(prevHash + "\n" + JSON.stringify([m.doc, m.at, m.who, m.name, m.via, m.ipHash, m.uaHash, m.ins, m.del, m.dataHash]));
}

/** Verifica una cadena completa (la evidencia descargada). Regresa el índice de la primera fila rota o -1. */
export function verifyChain(rows: Array<EditMeta & { hash: string }>): number {
  let prev = "";
  for (let i = 0; i < rows.length; i++) {
    if (chainHash(prev, rows[i]) !== rows[i].hash) return i;
    prev = rows[i].hash;
  }
  return -1;
}

/** Letras agregadas y borradas por un update (aprox.: cuenta texto, no formato). */
export function updateStats(update: Uint8Array): { ins: number; del: number } {
  const { structs, ds } = Y.decodeUpdate(update);
  let ins = 0;
  for (const s of structs) if (s instanceof Y.Item && s.content instanceof Y.ContentString) ins += s.content.str.length;
  let del = 0;
  ds.clients.forEach((items) => items.forEach((d) => (del += d.len)));
  return { ins, del };
}

/**
 * Letras agregadas y borradas entre dos textos del documento (prefijo y sufijo comunes). Un cambio que no
 * mueve el texto (ids de bloque, atributos que normaliza el editor al abrir) da 0/0: no cuenta como edición.
 */
export function textDelta(prev: string, next: string): { ins: number; del: number } {
  if (prev === next) return { ins: 0, del: 0 };
  let p = 0;
  const max = Math.min(prev.length, next.length);
  while (p < max && prev[p] === next[p]) p++;
  let q = 0;
  while (q < max - p && prev[prev.length - 1 - q] === next[next.length - 1 - q]) q++;
  return { ins: next.length - p - q, del: prev.length - p - q };
}

/** Los clientID que AGREGAN contenido nuevo (lo que ya tiene el servidor no cuenta: reenvíos de sync). */
export function newClients(update: Uint8Array, stateVector: Map<number, number>): number[] {
  const out = new Set<number>();
  for (const s of Y.decodeUpdate(update).structs) {
    if (s.id.clock + s.length > (stateVector.get(s.id.client) ?? 0)) out.add(s.id.client);
  }
  return [...out];
}

/**
 * ¿Puede esta identidad escribir con este clientID? Un clientID ya atado a otra persona verificada (o a un
 * agente) no se presta: así nadie firma como otro. Las ligas compartidas (`link`) no son verificables entre
 * sí, así que comparten la llave `link`.
 */
export function canUseClient(bound: string | undefined, who: string): boolean {
  return bound === undefined || bound === who;
}

/** Rangos borrados por un update, para atribuir lo tachado en el modo comparar. */
export function deletedRanges(update: Uint8Array): Array<[client: number, clock: number, len: number]> {
  const out: Array<[number, number, number]> = [];
  Y.decodeUpdate(update).ds.clients.forEach((items, client) => items.forEach((d) => out.push([client, d.clock, d.len])));
  return out;
}

export interface EditRow {
  seq: number;
  at: number;
  who: string;
  name: string;
  via: Via;
  ins: number;
  del: number;
  hash: string;
}

export interface Revision {
  /** Versión anterior a esta revisión (0 = documento vacío) y la versión con que termina. */
  from: number;
  to: number;
  start: number;
  end: number;
  who: string;
  name: string;
  via: Via;
  verified: boolean;
  ins: number;
  del: number;
  edits: number;
  hash: string;
}

export const REVISION_GAP_MS = 5 * 60_000;
export const isVerified = (via: Via) => via === "personal" || via === "account" || via === "agent" || via === "alarm";

/** Agrupa la bitácora en revisiones: cambios seguidos de la misma identidad con menos de 5 min entre sí. */
export function groupRevisions(rows: EditRow[], gapMs = REVISION_GAP_MS): Revision[] {
  const out: Revision[] = [];
  let prevSeq = 0;
  for (const r of rows) {
    // Lo que no cambia el texto (sistema, normalizaciones del editor) no es una revisión: va con la en curso.
    const last = out[out.length - 1];
    if (r.via === "system" || (r.ins === 0 && r.del === 0 && r.via !== "import")) {
      if (last) (last.to = r.seq), (last.hash = r.hash);
      prevSeq = r.seq;
      continue;
    }
    // Las ligas compartidas se separan por nombre declarado (no verificable, pero legible).
    const sameWho = last && last.who === r.who && (r.who !== "link" || last.name === r.name);
    if (last && sameWho && r.at - last.end < gapMs) {
      last.to = r.seq;
      last.end = r.at;
      last.ins += r.ins;
      last.del += r.del;
      last.edits++;
      last.hash = r.hash;
    } else {
      out.push({ from: prevSeq, to: r.seq, start: r.at, end: r.at, who: r.who, name: r.name, via: r.via, verified: isVerified(r.via), ins: r.ins, del: r.del, edits: 1, hash: r.hash });
    }
    prevSeq = r.seq;
  }
  return out;
}

/** El estado (V2) del documento en una versión: checkpoint más los updates que siguen. */
export function replay(checkpoint: Uint8Array | null, updates: Uint8Array[]): Uint8Array {
  const doc = new Y.Doc({ gc: false });
  if (checkpoint) Y.applyUpdateV2(doc, checkpoint);
  for (const u of updates) Y.applyUpdate(doc, u);
  const out = Y.encodeStateAsUpdateV2(doc);
  doc.destroy();
  return out;
}

export const b64 = (u: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
