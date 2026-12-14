/**
 * El Durable Object de la app: UNA instancia por documento (`getByName("doc:<id>")`), cada una con su
 * SQLite (Drizzle, migraciones en cell/drizzle), sus sockets hibernables y su alarma. Las tablas llevan
 * `doc` igual, así el mismo código sirve si varias salas comparten instancia.
 *
 * Cada documento es un `Y.Doc` (CRDT): varias personas escriben en el mismo párrafo sin pisarse, y cada
 * quien ve el caret, la selección y el puntero de los demás con su nombre (awareness). El navegador habla
 * el protocolo de y-websocket; los agentes editan por HTTP con ops por id de bloque (`ydoc.ts`), y su
 * cambio llega a los navegadores como un update más.
 *
 * El worker ya verificó el ticket y manda el rol en `x-role` y quién es en `x-sub`/`x-name`/`x-via` (más
 * `x-ip`/`x-ua`). Rutas internas:
 *   POST   /create              {id, title, markdown?, blocks?}
 *   GET    /doc?id=             → {id, title, rev, updatedAt, authors, blocks, markdown}
 *   DELETE /doc?id=
 *   POST   /ops?id=             {ops, baseRev?, title?} → {rev, applied, failed, changed}
 *   GET    /alarms?id=          · POST /alarms?id= {at|every_s, action} · DELETE /alarms?id=&alarm=
 *   GET    /ws?id=              WebSocket y-websocket (sync + awareness)
 *   GET    /invites?id=         · POST {email, name, from} → invitados y su estado (invitado/abrió/escribió)
 *   GET    /authors?id=         → {clients: {clientID: {name, via, verified}}} (para pintar quién escribió)
 *   GET    /history?id=         → {revisions} (más nuevas primero)
 *   GET    /compare?id=&from=&to= → {from, to, deletes} (estados V2 en base64 para el modo comparar)
 *   GET    /evidence?id=        → la bitácora completa con su cadena de hashes
 *
 * Autoría (`ledger.ts`): cada update aceptado queda en `edits` con autor, hora del servidor y hash
 * encadenado; nunca se compacta. Cada clientID de Yjs se ata a la identidad que lo usó primero
 * (`yclients`) y un socket que intente escribir con el de otra persona se cierra. Lo que escribe el
 * servidor (agentes, alarmas, la creación) va por un Y.Doc aparte con clientID propio por autor.
 *
 * Persistencia: cada update de Yjs se guarda como fila (`yupdates`) y se compacta en uno solo cada
 * COMPACT_EVERY. Alarmas: las de la instancia (`ctx.storage.setAlarm` → `alarm()`).
 */
import { DurableObject } from "cloudflare:workers";
import { and, asc, count, desc, eq, gt, isNull, lte, max, min, sql } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "./drizzle/migrations";
import * as schema from "./db/schema";
import { alarms, checkpoints, docs, edits, invites, rate, shares, signups, teamMembers, userDocs, users, wakeups, yclients, yupdates } from "./db/schema";
import { hit, LIMITS, type LimitName } from "./limits";
import { ydocToHtml } from "./ssr";
import { clockInstance, docInstance, userInstance, type HasState } from "./instances";
import * as Y from "yjs";
import * as syncProtocol from "y-protocols/sync";
import * as awarenessProtocol from "y-protocols/awareness";
import * as encoding from "lib0/encoding";
import * as decoding from "lib0/decoding";
import { newId, type Block, type Op, type OpFail } from "../src/blocks";
import { signBody } from "../src/ticket";
import { effectiveRole, isAccess, type Access } from "../src/access";
import { applyOpsY, blockText, deltaChunks, docBlocks, docMarkdown, FIELD, inlineToDelta, seedDoc, typable, yToBlock } from "./ydoc";
import { b64, canUseClient, chainHash, deletedRanges, groupRevisions, HASH_RULE, isVerified, newClients, replay, sha256Hex, textDelta, type EditRow, type Via, type Who } from "./ledger";

type Env = HasState & {
  SECRET: string;
  CALLBACK_URL?: string;
  /** Pruebas: fuerza el camino del reloj aunque la instancia pueda poner su alarma. */
  ALARMS_VIA_CLOCK?: string;
};

export type AlarmAction =
  /** Trae una URL y escribe el resultado en un bloque. `template` usa `{{ruta.en.json}}`. */
  | { type: "fetch"; url: string; block: string; template?: string }
  /** Avisa a quien publicó la app (para acciones con agente). */
  | { type: "callback"; data?: unknown }
  /** Papelera vencida: borra el documento, sus imágenes y su lugar en «Mis documentos». */
  | { type: "purge" };

/** Días que un documento espera en la papelera antes de borrarse del todo. */
export const TRASH_MS = 7 * 86400_000;

type Role = "admin" | "edit" | "view";
interface Conn {
  role: Role;
  who: Who;
  /** ids de awareness que controla este socket (para limpiarlos al cerrar). */
  clients: Set<number>;
}
/** Lo que sobrevive a la hibernación de un socket (`serializeAttachment`). */
interface Attachment {
  id: string;
  role: Role;
  who: Who;
  clients: number[];
}
interface Room {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Conn>;
  /** clientID → identidad (copia en memoria de `yclients`). */
  clients: Map<number, { who: string; name: string; via: Via }>;
  lastHash: string;
  sinceCheckpoint: number;
  /** Texto actual (título + markdown), para medir cuánto cambia cada update. */
  text: string;
  idleTimer?: ReturnType<typeof setTimeout>;
}

/** Origen de un cambio hecho por el servidor (agente, alarma, creación, sistema). */
type ServerOrigin = { server: Who };
const isServerOrigin = (o: unknown): o is ServerOrigin => !!o && typeof o === "object" && "server" in (o as object);
const SYSTEM: Who = { key: "system", name: "Sistema", via: "system" };

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MSG_QUERY_AWARENESS = 3;
const COMPACT_EVERY = 300;
const IDLE_UNLOAD_MS = 60_000;
const MIN_EVERY_S = 60;
const CHECKPOINT_EVERY = 100;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

export class Docs extends DurableObject<Env> {
  private db: DrizzleSqliteDODatabase<typeof schema>;
  /** Contadores en memoria por WebSocket (se reinician si el DO hiberna, que está bien). */
  private flood = new WeakMap<WebSocket, { s: number; n: number; m: number; b: number }>();
  private rooms = new Map<string, Room>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema });
    // Migraciones versionadas (cell/drizzle) antes de atender la primera petición.
    ctx.blockConcurrencyWhile(() => migrate(this.db, migrations));
  }

  // ── Documentos ────────────────────────────────────────────────────────────

  private access(id: string): Access {
    const v = this.head(id)?.access;
    return isAccess(v) ? v : "edit";
  }

  private head(id: string) {
    return this.db.select().from(docs).where(eq(docs.id, id)).get();
  }

  /** La sala de un documento: lo carga de SQLite la primera vez y engancha persistencia y difusión. */
  private room(id: string): Room {
    let room = this.rooms.get(id);
    if (room) return room;
    const doc = new Y.Doc({ gc: true });
    const rows = this.db.select({ data: yupdates.data }).from(yupdates).where(eq(yupdates.doc, id)).orderBy(asc(yupdates.seq)).all();
    for (const r of rows) Y.applyUpdate(doc, r.data, "load");
    if (rows.length > COMPACT_EVERY) this.compact(id, doc);

    const awareness = new awarenessProtocol.Awareness(doc);
    awareness.setLocalState(null);
    const clients = new Map<number, { who: string; name: string; via: Via }>();
    for (const c of this.db.select().from(yclients).where(eq(yclients.doc, id)).all()) clients.set(c.client, { who: c.who, name: c.name, via: c.via as Via });
    const last = this.db.select({ hash: edits.hash }).from(edits).where(eq(edits.doc, id)).orderBy(desc(edits.seq)).limit(1).get();
    const n = last ? (this.db.select({ n: count() }).from(edits).where(eq(edits.doc, id)).get()?.n ?? 0) : 0;
    this.thinCheckpoints(id);
    room = { doc, awareness, conns: new Map(), clients, lastHash: last?.hash ?? "", sinceCheckpoint: n % CHECKPOINT_EVERY, text: textOf(doc) };
    const r = room;
    // Documentos de antes de la bitácora: su contenido entra como un primer eslabón «importado».
    if (!last && rows.length) {
      const imported: Who = { key: "import", name: "Antes del historial", via: "import" };
      for (const c of Y.decodeStateVector(Y.encodeStateVector(doc)).keys()) this.bind(id, r, c, imported);
      const t = textOf(doc);
      this.log(id, r, Y.encodeStateAsUpdate(doc), imported, { ins: t.length, del: 0 });
    }

    doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "load") return;
      // Cuánto cambió el TEXTO (título incluido): abrir el documento no debe contar como escribir.
      const text = textOf(r.doc);
      const delta = textDelta(r.text, text);
      r.text = text;
      this.persist(id, update, r, origin, delta.ins + delta.del > 0);
      this.log(id, r, update, this.whoOf(r, origin), delta);
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.send(r, encoding.toUint8Array(enc));
    });

    awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = added.concat(updated, removed);
      const conn = origin instanceof WebSocket ? r.conns.get(origin) : undefined;
      if (conn && (added.length || removed.length)) {
        for (const c of added) conn.clients.add(c);
        for (const c of removed) conn.clients.delete(c);
        const att = (origin as WebSocket).deserializeAttachment() as Attachment | null;
        if (att) (origin as WebSocket).serializeAttachment({ ...att, clients: [...conn.clients] } satisfies Attachment);
      }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
      this.send(r, encoding.toUint8Array(enc));
    });

    this.rooms.set(id, room);
    // Sockets que siguieron abiertos mientras el DO hibernaba: vuelven a la sala con su identidad.
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a?.id === id) room.conns.set(ws, { role: a.role, who: a.who, clients: new Set(a.clients) });
    }
    return room;
  }

  private persist(id: string, update: Uint8Array, room: Room, origin: unknown, wrote: boolean) {
    const now = Date.now();
    this.db.insert(yupdates).values({ doc: id, data: update }).run();
    // El título vive en el Y.Doc (es colaborativo); la tabla lo copia para listar sin cargar salas.
    const title = String(room.doc.getMap("meta").get("title") ?? "").slice(0, 200) || "Sin título";
    this.db.update(docs).set({ rev: sql`${docs.rev} + 1`, updatedAt: now, title }).where(eq(docs.id, id)).run();
    // Coautores (para la línea «X con A y B»): quien escribió según la bitácora.
    const who = this.whoOf(room, origin);
    const name = !wrote || who.via === "system" || who.via === "import" || who.via === "alarm" ? null : who.name;
    if (name) {
      const h = this.head(id);
      const authors: string[] = h ? JSON.parse(h.authors) : [];
      if (!authors.includes(name)) {
        authors.push(name);
        this.db.update(docs).set({ authors: JSON.stringify(authors.slice(0, 50)) }).where(eq(docs.id, id)).run();
        queueMicrotask(() => this.serverEdit(id, SYSTEM, (d) => d.getMap("meta").set("authors", authors.slice(0, 50))));
      }
    }
    const pending = this.db.select({ n: count() }).from(yupdates).where(eq(yupdates.doc, id)).get()?.n ?? 0;
    if (pending > COMPACT_EVERY) this.compact(id, room.doc);
  }

  /** Quién hizo un cambio. Del socket: su ticket (en liga compartida, el nombre que declaró al entrar). */
  private whoOf(room: Room, origin: unknown): Who {
    if (isServerOrigin(origin)) return origin.server;
    if (origin instanceof WebSocket) {
      const conn = room.conns.get(origin);
      if (conn && conn.who.via === "link") return { ...conn.who, name: this.declaredName(room, conn) };
      if (conn) return conn.who;
    }
    return SYSTEM;
  }

  private declaredName(room: Room, conn: Conn): string {
    for (const c of conn.clients) {
      const n = (room.awareness.getStates().get(c) as { user?: { name?: string } } | undefined)?.user?.name;
      if (n) return String(n).slice(0, 40);
    }
    return "Anónimo";
  }

  // ── Bitácora ──────────────────────────────────────────────────────────────

  /** Primera vez que la persona invitada abre o escribe (si no hay invitación registrada, la crea). */
  private markInvite(id: string, who: Who, col: "opened_at" | "wrote_at") {
    const email = who.key.slice(5);
    const now = Date.now();
    this.db.insert(invites).values({ doc: id, email, name: who.name }).onConflictDoNothing().run();
    const set = col === "wrote_at" ? { wroteAt: sql`COALESCE(${invites.wroteAt}, ${now})` } : {};
    this.db
      .update(invites)
      .set({ ...set, openedAt: sql`COALESCE(${invites.openedAt}, ${now})` })
      .where(and(eq(invites.doc, id), eq(invites.email, email)))
      .run();
  }

  private bind(id: string, room: Room, client: number, who: Who) {
    if (room.clients.has(client)) return;
    room.clients.set(client, { who: who.key, name: who.name, via: who.via });
    this.db.insert(yclients).values({ doc: id, client, who: who.key, name: who.name, via: who.via, at: Date.now() }).onConflictDoNothing().run();
  }

  /** Agrega un eslabón a la bitácora (nunca se borra ni se compacta). */
  private log(id: string, room: Room, update: Uint8Array, who: Who, { ins, del }: { ins: number; del: number }) {
    const ip = who.ip ?? null;
    const ua = who.ua ?? null;
    const meta = { doc: id, at: Date.now(), who: who.key, name: who.name, via: who.via, ipHash: sha256Hex(ip ?? ""), uaHash: sha256Hex(ua ?? ""), ins, del, dataHash: sha256Hex(update) };
    const hash = chainHash(room.lastHash, meta);
    this.db.insert(edits).values({ doc: id, at: meta.at, who: meta.who, name: meta.name, via: meta.via, ip, ua, ins, del, data: update, dataHash: meta.dataHash, hash }).run();
    room.lastHash = hash;
    if (who.via === "personal" && ins + del > 0) this.markInvite(id, who, "wrote_at");
    if (++room.sinceCheckpoint >= CHECKPOINT_EVERY) {
      room.sinceCheckpoint = 0;
      const seq = this.db.select({ seq: max(edits.seq) }).from(edits).where(eq(edits.doc, id)).get()?.seq ?? 0;
      const state = Y.encodeStateAsUpdateV2(room.doc);
      this.db.insert(checkpoints).values({ doc: id, seq, state }).onConflictDoUpdate({ target: [checkpoints.doc, checkpoints.seq], set: { state } }).run();
      this.thinCheckpoints(id);
    }
  }

  /**
   * Los checkpoints sólo aceleran el historial (desde el más cercano se repiten las ediciones de la bitácora),
   * así que se adelgazan como el historial de Google Docs: los 10 más recientes y, antes, uno por día.
   */
  private thinCheckpoints(id: string) {
    this.db.run(sql`DELETE FROM checkpoints WHERE doc = ${id}
      AND seq NOT IN (SELECT seq FROM checkpoints WHERE doc = ${id} ORDER BY seq DESC LIMIT 10)
      AND seq NOT IN (SELECT max(c.seq) FROM checkpoints c JOIN edits e ON e.doc = c.doc AND e.seq = c.seq
                      WHERE c.doc = ${id} GROUP BY date(e.at / 1000, 'unixepoch'))`);
  }

  /**
   * Un cambio del servidor con clientID propio (para que sus letras queden a nombre de quien las pidió):
   * se hace en una copia y se aplica a la sala como un update más.
   */
  /** clientID del último cambio hecho por el servidor (para pintar al agente donde escribió). */
  private lastEditClient = 0;
  /** Agente que está en la sala → su clientID de presencia (uno por nombre, se reemplaza en cada cambio). */
  private agentPresence = new Map<string, number>();

  /**
   * Un agente no abre WebSocket: para que se vea como una persona más, el servidor publica su presencia
   * (awareness) con su nombre y su caret al final del último bloque que tocó. Se quita sola a los 8 s; si el DO
   * hiberna antes, el navegador la descarta por vieja (30 s, y-protocols).
   */
  private async showAgent(id: string, name: string, block: string | undefined) {
    const grants = ((await this.ctx.storage.get<AgentGrant[]>(`agents:${id}`)) || []).filter((g) => !g.revokedAt);
    const robot = grants.filter((g) => g.name === name).pop()?.robot ?? robotFor(name);
    const room = this.rooms.get(id);
    const cid = this.lastEditClient;
    if (!room || !room.conns.size || !cid) return;
    const aw = room.awareness;
    const key = `${id}:${name}`;
    const prevCid = this.agentPresence.get(key);
    if (prevCid && prevCid !== cid) awarenessProtocol.removeAwarenessStates(aw, [prevCid], "agent");
    let cursor: { anchor: unknown; head: unknown } | null = null;
    const frag = room.doc.getXmlFragment(FIELD);
    const el = block ? frag.toArray().find((n) => n instanceof Y.XmlElement && n.getAttribute("id") === block) : undefined;
    if (el instanceof Y.XmlElement) {
      // El último texto del bloque (o el bloque mismo si está vacío): ahí queda su caret.
      let target: Y.XmlElement | Y.XmlText = el;
      const walk = (n: Y.XmlElement) => {
        for (const c of n.toArray()) {
          if (c instanceof Y.XmlText) target = c;
          else if (c instanceof Y.XmlElement) walk(c);
        }
      };
      walk(el);
      const pos = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(target, target.length));
      cursor = { anchor: pos, head: pos };
    }
    const COLORS = ["#e11d48", "#7c3aed", "#0891b2", "#16a34a", "#ea580c", "#db2777", "#2563eb", "#ca8a04"];
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
    const state = { user: { name, color: COLORS[h % COLORS.length], sid: cid, role: "agent", avatar: `robot:${robot}` }, cursor };
    const prev = aw.meta.get(cid);
    aw.states.set(cid, state);
    aw.meta.set(cid, { clock: (prev?.clock ?? 0) + 1, lastUpdated: Date.now() });
    const ch = { added: prev ? [] : [cid], updated: prev ? [cid] : [], removed: [] };
    aw.emit("change", [ch, "agent"]);
    aw.emit("update", [ch, "agent"]);
    this.agentPresence.set(key, cid);
    setTimeout(() => {
      if (this.agentPresence.get(key) !== cid) return;
      this.agentPresence.delete(key);
      if (aw.states.has(cid)) awarenessProtocol.removeAwarenessStates(aw, [cid], "agent");
    }, 8000);
  }

  /**
   * Las ops de un agente, una por una, y el texto de cada párrafo, título o cita aparece por palabras (como la
   * respuesta de un chat) con su caret y su etiqueta encima. Todo con UN clientID: queda a su nombre en el historial.
   * Reemplazar un bloque sólo reescribe desde donde cambia. Lo demás (listas, tablas, imágenes, borrar) entra de golpe.
   */
  private async typeOps(id: string, who: Who, ops: Op[], title?: string) {
    const room = this.room(id);
    let cid = 0;
    while (!cid || room.clients.has(cid)) cid = Math.floor(Math.random() * 2 ** 31);
    const edit = <T>(fn: (d: Y.Doc) => T) => {
      const out = this.serverEdit(id, who, fn, cid);
      this.lastEditClient = cid;
      return out;
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const res = { applied: 0, failed: [] as OpFail[], changed: [] as string[] };
    if (typeof title === "string" && title.trim()) edit((d) => d.getMap("meta").set("title", title.trim().slice(0, 200)));
    for (let index = 0; index < ops.length; index++) {
      const op = ops[index];
      let target: string | null = null;
      let from = 0;
      let md = "";
      if (op?.op === "insert" && typable(op.block?.type ?? "p", op.block?.md ?? "") && op.block?.md) {
        md = op.block.md;
        const blockId = op.block.id && /^[\w-]{1,40}$/.test(op.block.id) ? op.block.id : newId();
        const r = edit((d) => applyOpsY(d, [{ ...op, block: { ...op.block!, id: blockId, md: "" } }], "agent"));
        if (r.failed.length) {
          res.failed.push(...r.failed.map((f) => ({ ...f, index })));
          continue;
        }
        target = r.changed[0];
      } else if (op?.op === "replace" && typeof op.md === "string" && op.status === undefined && op.checked === undefined) {
        const el = room.doc.getXmlFragment(FIELD).toArray().find((n) => n instanceof Y.XmlElement && n.getAttribute("id") === op.id) as Y.XmlElement | undefined;
        const cur = el ? yToBlock(el) : null;
        const t = blockText(room.doc, op.id);
        if (cur && t && (op.type === undefined || op.type === cur.type) && typable(cur.type, op.md)) {
          md = op.md;
          // Desde dónde cambia: lo igual (texto y formato) se queda; lo demás se borra y se vuelve a escribir.
          const next = inlineToDelta(md);
          const oldDelta = t.toDelta() as { insert: string; attributes?: object }[];
          const flat = (dl: { insert: string; attributes?: object }[]) => dl.flatMap((x) => [...x.insert].map((ch) => ch + JSON.stringify(x.attributes ?? {})));
          const a = flat(oldDelta);
          const b = flat(next);
          while (from < a.length && from < b.length && a[from] === b[from]) from++;
          const len = t.length;
          if (from < len) edit((d) => blockText(d, op.id)!.delete(from, len - from));
          target = op.id;
        }
      }
      if (!target) {
        const r = edit((d) => applyOpsY(d, [op], "agent"));
        res.applied += r.applied;
        res.changed.push(...r.changed);
        res.failed.push(...r.failed.map((f) => ({ ...f, index })));
        continue;
      }
      // Por palabras, ~35 ms cada pedazo; un párrafo largo acelera para no pasar de ~3 s.
      const delta = inlineToDelta(md);
      const total = delta.reduce((n, x) => n + x.insert.length, 0) - from;
      const size = Math.max(4, Math.ceil(total / 85));
      let pos = from;
      await this.showAgent(id, who.name, target);
      for (const piece of deltaChunks(delta, from, size)) {
        const at = pos;
        edit((d) => blockText(d, target!)?.insert(at, piece.insert, (piece.attributes as Record<string, unknown>) ?? {}));
        pos += piece.insert.length;
        await sleep(35);
      }
      res.applied++;
      res.changed.push(target);
    }
    return res;
  }

  private serverEdit<T>(id: string, who: Who, fn: (doc: Y.Doc) => T, clientID?: number): T {
    const room = this.room(id);
    const tmp = new Y.Doc({ gc: false });
    if (clientID) tmp.clientID = clientID;
    else while (room.clients.has(tmp.clientID)) tmp.clientID = Math.floor(Math.random() * 2 ** 31);
    Y.applyUpdate(tmp, Y.encodeStateAsUpdate(room.doc));
    const out: Uint8Array[] = [];
    tmp.on("update", (u: Uint8Array) => out.push(u));
    const result = fn(tmp);
    if (out.length) {
      this.lastEditClient = tmp.clientID;
      this.bind(id, room, tmp.clientID, who);
      Y.applyUpdate(room.doc, out.length === 1 ? out[0] : Y.mergeUpdates(out), { server: who } satisfies ServerOrigin);
    }
    tmp.destroy();
    return result;
  }

  private editRows(id: string, upTo?: number) {
    return this.db
      .select({ seq: edits.seq, at: edits.at, who: edits.who, name: edits.name, via: edits.via, ins: edits.ins, del: edits.del, hash: edits.hash })
      .from(edits)
      .where(and(eq(edits.doc, id), lte(edits.seq, upTo ?? Number.MAX_SAFE_INTEGER)))
      .orderBy(asc(edits.seq))
      .all() as EditRow[];
  }

  /** El documento en la versión `seq` (V2). 0 = vacío. */
  private stateAt(id: string, seq: number): Uint8Array {
    if (seq <= 0) return Y.encodeStateAsUpdateV2(new Y.Doc());
    const cp = this.db
      .select()
      .from(checkpoints)
      .where(and(eq(checkpoints.doc, id), lte(checkpoints.seq, seq)))
      .orderBy(desc(checkpoints.seq))
      .limit(1)
      .get();
    const ups = this.db
      .select({ data: edits.data })
      .from(edits)
      .where(and(eq(edits.doc, id), gt(edits.seq, cp?.seq ?? 0), lte(edits.seq, seq)))
      .orderBy(asc(edits.seq))
      .all()
      .map((r) => r.data);
    return replay(cp ? cp.state : null, ups);
  }

  private compact(id: string, doc: Y.Doc) {
    const full = Y.encodeStateAsUpdate(doc);
    this.ctx.storage.transactionSync(() => {
      this.db.delete(yupdates).where(eq(yupdates.doc, id)).run();
      this.db.insert(yupdates).values({ doc: id, data: full }).run();
    });
  }

  private send(room: Room, msg: Uint8Array) {
    for (const ws of room.conns.keys()) {
      try {
        ws.send(msg);
      } catch {
        this.close(room, ws);
      }
    }
  }

  private snapshot(id: string) {
    const h = this.head(id);
    if (!h) return null;
    const room = this.room(id);
    const out = { id: h.id, title: h.title, rev: h.rev, updatedAt: h.updatedAt, authors: JSON.parse(h.authors), blocks: docBlocks(room.doc), markdown: docMarkdown(room.doc) };
    this.maybeUnload(id);
    return out;
  }

  private maybeUnload(id: string) {
    const room = this.rooms.get(id);
    if (!room || room.conns.size) return;
    if (room.idleTimer) clearTimeout(room.idleTimer);
    room.idleTimer = setTimeout(() => {
      if (room.conns.size) return;
      room.awareness.destroy();
      room.doc.destroy();
      this.rooms.delete(id);
    }, IDLE_UNLOAD_MS);
  }

  // ── WebSocket (y-websocket) ───────────────────────────────────────────────

  private accept(id: string, role: Role, who: Who): Response {
    const pair = new WebSocketPair();
    const [client, ws] = Object.values(pair) as [WebSocket, WebSocket];
    const room = this.room(id);
    // Hibernable: un socket ocioso no ocupa memoria; su identidad viaja en el attachment.
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ id, role, who, clients: [] } satisfies Attachment);
    if (room.idleTimer) clearTimeout(room.idleTimer);
    room.conns.set(ws, { role, who, clients: new Set() });
    // Abrió su liga personal: queda en su invitación (aunque la invitación se haya hecho fuera del editor).
    if (who.via === "personal") this.markInvite(id, who, "opened_at");


    // Saludo del servidor: su vector de estado (el cliente contesta con lo que falte) y quién está.
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep1(enc, room.doc);
    ws.send(encoding.toUint8Array(enc));
    const states = room.awareness.getStates();
    if (states.size) {
      const a = encoding.createEncoder();
      encoding.writeVarUint(a, MSG_AWARENESS);
      encoding.writeVarUint8Array(a, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(states.keys())));
      ws.send(encoding.toUint8Array(a));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: ArrayBuffer | string) {
    const a = ws.deserializeAttachment() as Attachment | null;
    if (!a || typeof message === "string") return;
    // Por conexión: 150 mensajes por segundo y 20 MB por minuto. Quien se pasa se desconecta con 4429
    // (el editor reconecta solo); así un cliente desbocado no tumba la sala de los demás.
    const now = Date.now(), f = this.flood.get(ws) ?? { s: now, n: 0, m: now, b: 0 };
    if (now - f.s >= 1000) { f.s = now; f.n = 0; }
    if (now - f.m >= 60_000) { f.m = now; f.b = 0; }
    f.n++; f.b += message.byteLength;
    this.flood.set(ws, f);
    if (f.n > 150 || f.b > 20 * 1024 * 1024) {
      console.log(JSON.stringify({ level: "warn", where: "ws", flood: true, doc: a.id, n: f.n, b: f.b }));
      try { ws.close(4429, "Demasiados cambios por segundo"); } catch {}
      return;
    }
    try {
      this.onMessage(this.room(a.id), ws, new Uint8Array(message));
    } catch (err) {
      console.log(JSON.stringify({ level: "error", where: "ws", error: String(err) }));
    }
  }

  async webSocketClose(ws: WebSocket) {
    const a = ws.deserializeAttachment() as Attachment | null;
    const room = a && this.rooms.get(a.id);
    if (room) this.close(room, ws, a.id);
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }

  private onMessage(room: Room, ws: WebSocket, data: Uint8Array) {
    const conn = room.conns.get(ws);
    if (!conn) return;
    const dec = decoding.createDecoder(data);
    const enc = encoding.createEncoder();
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      encoding.writeVarUint(enc, MSG_SYNC);
      const syncType = decoding.readVarUint(dec);
      if (syncType === syncProtocol.messageYjsSyncStep1) syncProtocol.readSyncStep1(dec, enc, room.doc);
      else {
        const update = decoding.readVarUint8Array(dec);
        // Sólo lectura: el servidor ignora lo que intente escribir (el cliente siempre puede intentarlo).
        if (conn.role !== "view" && !this.receive(room, ws, conn, update)) return;
      }
      if (encoding.length(enc) > 1) ws.send(encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(room.awareness, decoding.readVarUint8Array(dec), ws);
    } else if (type === MSG_QUERY_AWARENESS) {
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(room.awareness, Array.from(room.awareness.getStates().keys())));
      ws.send(encoding.toUint8Array(enc));
    }
  }

  /** Revisa que el update sólo escriba con clientIDs de esta identidad, los ata y lo aplica. */
  private receive(room: Room, ws: WebSocket, conn: Conn, update: Uint8Array): boolean {
    const id = this.idOf(room);
    const fresh = newClients(update, Y.decodeStateVector(Y.encodeStateVector(room.doc)));
    for (const c of fresh) {
      if (!canUseClient(room.clients.get(c)?.who, conn.who.key)) {
        console.log(JSON.stringify({ level: "warn", where: "ws", error: "clientID ajeno", doc: id, client: c, who: conn.who.key }));
        this.close(room, ws, id);
        return false;
      }
    }
    if (id) for (const c of fresh) this.bind(id, room, c, conn.who.via === "link" ? { ...conn.who, name: this.declaredName(room, conn) } : conn.who);
    Y.applyUpdate(room.doc, update, ws);
    return true;
  }

  private idOf(room: Room): string | undefined {
    for (const [k, v] of this.rooms) if (v === room) return k;
  }

  private close(room: Room, ws: WebSocket, id?: string) {
    const conn = room.conns.get(ws);
    if (!conn) return;
    room.conns.delete(ws);
    awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(conn.clients), null);
    try {
      ws.close();
    } catch {}
    if (id) this.maybeUnload(id);
  }

  // ── Alarmas ───────────────────────────────────────────────────────────────

  /**
   * La alarma de la instancia. Donde una instancia con nombre todavía no pueda ponerla (Ghosty Células
   * hoy), se la encarga al reloj (instancia default), que la despierta con `/wake` a la hora.
   */
  private async setAlarmAt(when: number | null, doc?: string) {
    if (!this.env.ALARMS_VIA_CLOCK) {
      try {
        if (when === null) await this.ctx.storage.deleteAlarm();
        else await this.ctx.storage.setAlarm(when);
        return;
      } catch (e) {
        if (when === null) return;
        console.log(JSON.stringify({ level: "info", where: "alarm", note: "alarma vía reloj", error: String(e).slice(0, 200) }));
      }
    }
    // Sin alarmas pendientes no hace falta avisar: si el reloj despierta de más, `alarm()` no encuentra nada.
    if (when === null || !doc) return;
    const r = await clockInstance(this.env).fetch(
      new Request(`http://do/clock?id=${encodeURIComponent(doc)}`, { method: "POST", body: JSON.stringify({ at: when }) }),
    );
    if (!r.ok) throw new Error(`reloj ${r.status}`);
  }

  private async scheduleNext() {
    const next = this.db.select({ doc: alarms.doc, at: alarms.at }).from(alarms).orderBy(asc(alarms.at)).limit(1).get();
    const wake = this.db.select({ at: min(wakeups.at) }).from(wakeups).get()?.at ?? null;
    // Con despertadores pendientes esta instancia es el reloj (la default), que sí pone su propia alarma.
    if (wake !== null) return this.ctx.storage.setAlarm(next ? Math.min(next.at, wake) : wake);
    await this.setAlarmAt(next?.at ?? null, next?.doc);
  }

  /** El reloj: despierta a los documentos cuya hora ya llegó. */
  private async ringWakeups(now: number) {
    const due = this.db.select().from(wakeups).where(lte(wakeups.at, now + 1000)).all();
    for (const w of due) {
      this.db.delete(wakeups).where(and(eq(wakeups.doc, w.doc), eq(wakeups.at, w.at))).run();
      try {
        const r = await docInstance(this.env, w.doc).fetch(new Request(`http://do/wake?id=${encodeURIComponent(w.doc)}`, { method: "POST" }));
        if (!r.ok) throw new Error(`wake ${r.status}`);
      } catch (e) {
        console.log(JSON.stringify({ level: "error", where: "clock", doc: w.doc, error: String(e).slice(0, 200) }));
      }
    }
  }

  async onCellAlarm() {
    await this.alarm();
  }

  async alarm() {
    const now = Date.now();
    await this.ringWakeups(now);
    const due = this.db.select().from(alarms).where(lte(alarms.at, now + 1000)).all();
    for (const a of due) {
      let error: string | null = null;
      try {
        await this.fire(a.doc, a.id, JSON.parse(a.action));
      } catch (e) {
        error = String((e as Error).message || e).slice(0, 300);
      }
      if (a.everyS) this.db.update(alarms).set({ at: now + a.everyS * 1000, lastError: error }).where(eq(alarms.id, a.id)).run();
      else this.db.delete(alarms).where(eq(alarms.id, a.id)).run();
    }
    await this.scheduleNext();
  }

  /** Borra el documento de esta instancia (datos, autoría, alarmas y agentes). */
  private async wipe(id: string) {
    const room = this.rooms.get(id);
    if (room) {
      for (const ws of [...room.conns.keys()]) this.close(room, ws);
      room.doc.destroy();
      this.rooms.delete(id);
    }
    this.ctx.storage.transactionSync(() => {
      for (const t of [yupdates, edits, yclients, checkpoints, invites, alarms]) this.db.delete(t).where(eq(t.doc, id)).run();
      this.db.delete(docs).where(eq(docs.id, id)).run();
    });
    await this.ctx.storage.delete(`agents:${id}`);
    await this.scheduleNext();
  }

  /** Papelera vencida: imágenes en EasyBits (si falla, reintenta en 1 h), documento y su lugar del dueño. */
  private async purgeTrashed(doc: string) {
    const head = this.head(doc);
    if (!head?.trashedAt) return; // lo restauraron
    if (this.env.CALLBACK_URL) {
      const payload = JSON.stringify({ doc, at: Date.now() });
      const r = await fetch(new URL("/api/v2/live-docs/purge", this.env.CALLBACK_URL).href, {
        method: "POST",
        headers: { "content-type": "application/json", "x-eb-signature": await signBody(this.env.SECRET, payload) },
        body: payload,
      }).catch(() => null);
      if (!r?.ok) {
        this.db.insert(alarms).values({ id: `purge:${doc}:${Date.now()}`, doc, at: Date.now() + 3600_000, action: JSON.stringify({ type: "purge" }) }).run();
        throw new Error(`purge imágenes ${r?.status ?? "red"}`);
      }
    }
    const owner = await this.ctx.storage.get<string>(`owner:${doc}`);
    await this.wipe(doc);
    await this.ctx.storage.delete(`owner:${doc}`);
    if (owner) await userInstance(this.env, owner).fetch(new Request(`http://do/user/docs?doc=${encodeURIComponent(doc)}`, { method: "DELETE" })).catch(() => null);
  }

  private async fire(doc: string, alarmId: string, action: AlarmAction) {
    if (!this.head(doc)) return;
    if (action.type === "purge") return this.purgeTrashed(doc);
    if (action.type === "fetch") {
      const r = await fetch(action.url, { headers: { "user-agent": "easybits-live-docs/1" } });
      if (!r.ok) throw new Error(`fetch ${r.status}`);
      const md = renderTemplate((await r.text()).slice(0, 200_000), action.template);
      const res = this.serverEdit(doc, { key: `alarm:${alarmId}`, name: "Alarma", via: "alarm" }, (d) => applyOpsY(d, [{ op: "replace", id: action.block, md }], "alarm"));
      if (res.failed.length) throw new Error(`bloque ${action.block}: ${res.failed[0].reason}`);
      this.maybeUnload(doc);
      return;
    }
    if (action.type === "callback" && this.env.CALLBACK_URL) {
      const body = JSON.stringify({ doc, alarm: alarmId, data: action.data ?? null, at: Date.now() });
      const r = await fetch(this.env.CALLBACK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-eb-signature": await signBody(this.env.SECRET, body) },
        body,
      });
      if (!r.ok) throw new Error(`callback ${r.status}`);
    }
  }

  // ── Usuarios ──────────────────────────────────────────────────────────────

  private async userRoute(req: Request, path: string): Promise<Response> {
    const now = Date.now();
    if (path === "/user/login" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { email?: string; name?: string; picture?: string };
      const email = String(b.email || "").trim().toLowerCase();
      if (!email) return json({ error: "falta email" }, 400);
      const name = b.name ? String(b.name).slice(0, 120) : null;
      const picture = b.picture ? String(b.picture).slice(0, 500) : null;
      this.db
        .insert(users)
        .values({ email, name, picture, createdAt: now, lastLoginAt: now })
        .onConflictDoUpdate({ target: users.email, set: { name, picture, lastLoginAt: now } })
        .run();
      return json({ ok: true });
    }
    if (path === "/user/docs" && req.method === "GET") {
      const rows = this.db.select().from(userDocs).orderBy(desc(userDocs.createdAt)).limit(500).all();
      return json({ docs: rows });
    }
    if (path === "/user/docs/trash" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { doc?: string; at?: number | null };
      if (!b.doc) return json({ error: "falta doc" }, 400);
      this.db.update(userDocs).set({ trashedAt: typeof b.at === "number" ? b.at : null }).where(eq(userDocs.doc, b.doc)).run();
      return json({ ok: true });
    }
    if (path === "/user/docs" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { doc?: string; title?: string };
      if (!b.doc) return json({ error: "falta doc" }, 400);
      const title = String(b.title || "Sin título").slice(0, 200);
      this.db.insert(userDocs).values({ doc: b.doc, title, createdAt: now }).onConflictDoUpdate({ target: userDocs.doc, set: { title } }).run();
      return json({ ok: true });
    }
    // Plan de cobro del usuario (lo escribe el webhook de Stripe; lo lee el worker para el límite gratis).
    if (path === "/user/plan" && req.method === "GET") {
      const u = this.db.select().from(users).limit(1).get();
      const docsN = this.db.select({ n: count() }).from(userDocs).where(isNull(userDocs.trashedAt)).get()?.n ?? 0;
      const members = this.db.select({ n: count() }).from(teamMembers).get()?.n ?? 0;
      return json({
        email: u?.email ?? null,
        customerId: u?.stripeCustomerId ?? null,
        subId: u?.subId ?? null,
        status: u?.subStatus ?? null,
        periodEnd: u?.periodEnd ?? null,
        docs: docsN,
        seats: u?.seats ?? null,
        members,
        teamOf: u?.teamOf ?? null,
        teamOfName: u?.teamOfName ?? null,
      });
    }
    if (path === "/user/plan" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as {
        customerId?: string;
        subId?: string;
        status?: string;
        periodEnd?: number | null;
        seats?: number;
        teamOf?: string | null;
        teamOfName?: string | null;
        /** Sólo cambia `teamOf` si hoy apunta a este dueño (al quitarlo de un equipo, no pisa otro). */
        ifTeamOf?: string;
      };
      const set: Partial<typeof users.$inferInsert> = {};
      if (typeof b.customerId === "string") set.stripeCustomerId = b.customerId;
      if (typeof b.subId === "string") set.subId = b.subId;
      if (typeof b.status === "string") set.subStatus = b.status;
      if (b.periodEnd === null || typeof b.periodEnd === "number") set.periodEnd = b.periodEnd;
      if (typeof b.seats === "number") set.seats = b.seats;
      if (b.teamOf !== undefined) {
        const cur = this.db.select({ t: users.teamOf }).from(users).limit(1).get()?.t ?? null;
        if (b.ifTeamOf === undefined || cur === b.ifTeamOf) {
          set.teamOf = b.teamOf;
          set.teamOfName = b.teamOf ? (b.teamOfName ?? null) : null;
        }
      }
      if (!Object.keys(set).length) return json({ ok: true });
      // Al invitado puede que aún no le exista la fila (nunca ha entrado): se crea con su correo.
      const exists = this.db.select({ e: users.email }).from(users).limit(1).get();
      if (exists) this.db.update(users).set(set).run();
      else if (b.teamOf && typeof (b as { email?: string }).email === "string")
        this.db.insert(users).values({ email: (b as { email?: string }).email!, createdAt: now, lastLoginAt: now, ...set }).run();
      return json({ ok: true });
    }
    // Equipo del dueño: a quién le paga Pro.
    if (path === "/user/team" && req.method === "GET") {
      return json({ members: this.db.select().from(teamMembers).orderBy(teamMembers.addedAt).all() });
    }
    if (path === "/user/team" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { email?: string; u?: string };
      if (!b.email || !b.u) return json({ error: "falta email" }, 400);
      this.db.insert(teamMembers).values({ email: b.email, u: b.u, addedAt: now }).onConflictDoNothing().run();
      return json({ ok: true });
    }
    if (path === "/user/team" && req.method === "DELETE") {
      this.db.delete(teamMembers).where(eq(teamMembers.email, new URL(req.url).searchParams.get("email") || "")).run();
      return json({ ok: true });
    }
    if (path === "/user/docs" && req.method === "DELETE") {
      const doc = new URL(req.url).searchParams.get("doc") || "";
      this.db.delete(userDocs).where(eq(userDocs.doc, doc)).run();
      return json({ ok: true });
    }
    return json({ error: "no encontrado" }, 404);
  }

  // ── Rutas internas ────────────────────────────────────────────────────────

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const id = url.searchParams.get("id") || "";
    // Rutas entre instancias (el worker nunca las expone): el reloj guarda un despertador y luego despierta al documento.
    if (url.pathname === "/clock" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { at?: number };
      if (!id || typeof b.at !== "number") return json({ error: "bad clock" }, 400);
      this.db.insert(wakeups).values({ doc: id, at: b.at }).onConflictDoUpdate({ target: wakeups.doc, set: { at: b.at } }).run();
      await this.scheduleNext();
      return json({ ok: true });
    }
    if (url.pathname === "/wake" && req.method === "POST") {
      await this.alarm();
      return json({ ok: true });
    }
    // Título y fecha sin cargar el Y.Doc: para «Mis documentos» (ruta interna: el worker sólo la pide para documentos del usuario).
    // Dueño del documento (hash `u` de su cuenta): decide si la exportación lleva marca de agua. Ruta interna
    // del worker, como /meta. POST sólo lo fija si no hay uno (las listas de «Mis documentos» lo rellenan).
    // Límite de uso (lo pide el worker): cuenta en el SQLite de esta instancia, en serie y sin carreras.
    if (url.pathname === "/limit" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { key?: string; name?: LimitName };
      const lim = b.name && LIMITS[b.name];
      if (!b.key || !lim) return json({ error: "límite desconocido" }, 400);
      return json(hit(this.db, rate, `${b.name}:${b.key}`, lim[0], lim[1]));
    }
    // Alertas (sólo en la instancia reloj ""): el worker reporta cada 5xx; con 10 en 5 min avisa a EasyBits,
    // que manda un correo al admin. Como mucho un aviso por hora.
    if (url.pathname === "/alert/hit" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { path?: string; status?: number; error?: string };
      const W = 300_000, h = hit(this.db, rate, "alert:5xx", 1_000_000, W);
      const count = 1_000_000 - h.left;
      const win = Date.now() - (Date.now() % W);
      const box = (await this.ctx.storage.get<{ win: number; samples: unknown[] }>("alert:samples")) ?? { win, samples: [] };
      const samples = box.win === win ? box.samples : [];
      if (samples.length < 10) samples.push({ path: String(b.path || "").slice(0, 120), status: Number(b.status) || 0, error: String(b.error || "").slice(0, 160) });
      await this.ctx.storage.put("alert:samples", { win, samples });
      const sent = (await this.ctx.storage.get<number>("alert:sent")) ?? 0;
      if (count >= 10 && Date.now() - sent > 3_600_000 && this.env.CALLBACK_URL) {
        await this.ctx.storage.put("alert:sent", Date.now());
        const payload = JSON.stringify({ app: "FancyFiles", count, windowMin: 5, samples, at: Date.now() });
        await fetch(new URL("/api/v2/live-docs/alert", this.env.CALLBACK_URL).href, {
          method: "POST",
          headers: { "content-type": "application/json", "x-eb-signature": await signBody(this.env.SECRET, payload) },
          body: payload,
        }).catch(() => null);
      }
      return json({ ok: true, count });
    }
    if (url.pathname === "/owner") {
      const k = `owner:${id}`;
      if (req.method === "POST") {
        const b = (await req.json().catch(() => ({}))) as { u?: string };
        if (b.u && !(await this.ctx.storage.get(k))) await this.ctx.storage.put(k, String(b.u));
        return json({ ok: true });
      }
      return json({ u: (await this.ctx.storage.get<string>(k)) || null });
    }
    if (url.pathname === "/meta") {
      const h = this.head(id);
      return h ? json({ title: h.title, updatedAt: h.updatedAt, trashedAt: h.trashedAt ?? null }) : json({ error: "not found" }, 404);
    }
    // Usuario de FancyFiles (instancia `user:<hash>`; el worker nunca expone estas rutas).
    if (url.pathname.startsWith("/user/")) return this.userRoute(req, url.pathname);
    if (url.pathname === "/index/login" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { email?: string; u?: string; name?: string };
      const email = String(b.email || "").trim().toLowerCase();
      if (!email || !b.u) return json({ error: "faltan datos" }, 400);
      const now = Date.now();
      const name = b.name ? String(b.name).slice(0, 120) : null;
      this.db
        .insert(signups)
        .values({ email, u: String(b.u), name, createdAt: now, lastLoginAt: now })
        .onConflictDoUpdate({ target: signups.email, set: { name, lastLoginAt: now, logins: sql`${signups.logins} + 1` } })
        .run();
      return json({ ok: true });
    }
    if (url.pathname === "/index/share" && req.method === "POST") {
      const b = (await req.json().catch(() => ({}))) as { email?: string; doc?: string; via?: string; role?: string; by?: string };
      const email = String(b.email || "").trim().toLowerCase();
      if (!email || !b.doc || (b.via !== "invite" && b.via !== "link")) return json({ error: "faltan datos" }, 400);
      const row = { via: b.via, role: b.role === "view" ? "view" : "edit", by: b.by ? String(b.by).slice(0, 120) : null, at: Date.now() };
      // Una invitación gana sobre una liga general (nunca se degrada de invite a link).
      this.db
        .insert(shares)
        .values({ email, doc: String(b.doc), ...row })
        .onConflictDoUpdate({ target: [shares.email, shares.doc], set: b.via === "invite" ? row : { at: row.at }, })
        .run();
      return json({ ok: true });
    }
    if (url.pathname === "/index/shares" && req.method === "GET") {
      const email = String(url.searchParams.get("email") || "").toLowerCase();
      return json({ shares: this.db.select().from(shares).where(eq(shares.email, email)).orderBy(desc(shares.at)).limit(300).all() });
    }
    if (url.pathname === "/index/share" && req.method === "DELETE") {
      const email = String(url.searchParams.get("email") || "").toLowerCase();
      this.db.delete(shares).where(and(eq(shares.email, email), eq(shares.doc, String(url.searchParams.get("doc") || "")))).run();
      return json({ ok: true });
    }
    if (url.pathname === "/index/list" && req.method === "GET")
      return json({ users: this.db.select().from(signups).orderBy(desc(signups.createdAt)).limit(1000).all() });

    const ticketRole = (req.headers.get("x-role") || "view") as Role;
    const sub = decodeURIComponent(req.headers.get("x-sub") || "") || undefined;
    const who = whoFromHeaders(req, ticketRole, sub);
    // Las ligas anónimas entran según el acceso general del documento (se revisa en cada petición, así
    // cerrar el acceso apaga también las ligas que ya se repartieron).
    const exists = id && this.head(id);
    const role = exists ? effectiveRole(ticketRole, who.via === "link" || who.via === "account" ? "link" : "personal", this.access(id)) : ticketRole;
    if (!role) return json({ error: "Esta liga ya no da acceso: pide una invitación a quien te la mandó", code: "invited_only" }, 403);
    // En la papelera nadie lo abre (como Drive): sólo el worker (admin) lo restaura o lo borra.
    if (exists && exists.trashedAt && ticketRole !== "admin") return json({ error: "Este documento está en la papelera", code: "trashed" }, 410);

    // Papelera: POST lo manda (y programa su borrado a los 7 días), DELETE lo restaura.
    if (url.pathname === "/trash") {
      if (!exists) return json({ error: "not found" }, 404);
      if (ticketRole !== "admin") return json({ error: "forbidden" }, 403);
      const purgeId = `purge:${id}`;
      if (req.method === "POST") {
        const at = Date.now();
        this.db.update(docs).set({ trashedAt: at }).where(eq(docs.id, id)).run();
        const room = this.rooms.get(id);
        if (room) for (const ws of [...room.conns.keys()]) this.close(room, ws);
        this.db.insert(alarms).values({ id: purgeId, doc: id, at: at + TRASH_MS, action: JSON.stringify({ type: "purge" }) })
          .onConflictDoUpdate({ target: alarms.id, set: { at: at + TRASH_MS } }).run();
        await this.scheduleNext();
        return json({ ok: true, trashedAt: at, purgeAt: at + TRASH_MS });
      }
      if (req.method === "DELETE") {
        this.db.update(docs).set({ trashedAt: null }).where(eq(docs.id, id)).run();
        this.db.delete(alarms).where(eq(alarms.id, purgeId)).run();
        await this.scheduleNext();
        return json({ ok: true });
      }
    }

    if (url.pathname === "/access") {
      if (!exists) return json({ error: "not found" }, 404);
      if (req.method === "POST") {
        // Sólo quien entró verificado (invitación o dueño) cambia el acceso: una liga anónima no puede abrirse a sí misma.
        if (who.via === "link" || who.via === "account" || role === "view") return json({ error: "Sólo quien fue invitado puede cambiar el acceso" }, 403);
        const b = (await req.json().catch(() => ({}))) as { access?: string };
        if (!isAccess(b.access)) return json({ error: "access: invited | view | edit" }, 400);
        this.db.update(docs).set({ access: b.access }).where(eq(docs.id, id)).run();
        // Las conexiones anónimas abiertas se cierran: al reconectar entran con el acceso nuevo.
        const room = this.rooms.get(id);
        if (room) for (const [ws, c] of room.conns) if (c.who.via === "link" || c.who.via === "account") this.close(room, ws);
      }
      return json({ access: this.access(id), role, canChange: who.via !== "link" && who.via !== "account" && role !== "view" });
    }

    // Ligas MCP de agentes (las da el worker a quien entró verificado; aquí sólo se guardan para revocarlas).
    if (url.pathname === "/agents") {
      if (role !== "admin") return json({ error: "forbidden" }, 403);
      if (!exists) return json({ error: "not found" }, 404);
      const k = `agents:${id}`;
      const list = ((await this.ctx.storage.get<AgentGrant[]>(k)) || []).filter((g) => !g.revokedAt);
      if (req.method === "POST") {
        const b = (await req.json().catch(() => ({}))) as Partial<AgentGrant>;
        if (!b.jti || !b.name) return json({ error: "falta jti o name" }, 400);
        list.push({ jti: b.jti, name: String(b.name).slice(0, 60), by: String(b.by || "").slice(0, 120), byId: b.byId ? String(b.byId).slice(0, 200) : undefined, createdAt: Date.now(), robot: Number.isInteger(b.robot) ? b.robot! % 25 : robotFor(String(b.name)) });
        await this.ctx.storage.put(k, list.slice(-50));
        return json({ ok: true });
      }
      if (req.method === "DELETE") {
        const jti = url.searchParams.get("jti");
        await this.ctx.storage.put(k, list.filter((g) => g.jti !== jti));
        return json({ ok: true });
      }
      return json({ items: list.map((g) => ({ ...g, robot: g.robot ?? robotFor(g.name) })) });
    }

    if (url.pathname === "/ws") {
      if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("expected websocket", { status: 426 });
      if (!this.head(id)) return new Response("not found", { status: 404 });
      return this.accept(id, role, who);
    }

    if (url.pathname === "/create" && req.method === "POST") {
      if (role !== "admin") return json({ error: "forbidden" }, 403);
      const body = (await req.json()) as { id: string; title?: string; markdown?: string; blocks?: Block[]; access?: string };
      if (!/^[\w-]{6,40}$/.test(body.id || "")) return json({ error: "bad id" }, 400);
      if (this.head(body.id)) return json({ error: "exists" }, 409);
      const now = Date.now();
      const title = String(body.title || "Sin título").slice(0, 200);
      const access: Access = isAccess(body.access) ? body.access : "edit";
      this.db.insert(docs).values({ id: body.id, title, rev: 0, createdAt: now, updatedAt: now, authors: JSON.stringify(sub ? [sub] : []), access }).run();
      this.serverEdit(body.id, who, (d) => {
        if (sub) d.getMap("meta").set("authors", [sub]);
        seedDoc(d, title, { markdown: body.markdown, blocks: body.blocks });
      });
      return json(this.snapshot(body.id), 201);
    }

    // Copia pintada en el servidor para el primer cuadro del editor (quien ya tiene acceso: la misma regla que /doc).
    if (url.pathname === "/ssr") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      return json(ydocToHtml(this.room(id).doc));
    }
    if (url.pathname === "/doc") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      if (req.method === "DELETE") {
        if (role !== "admin") return json({ error: "forbidden" }, 403);
        await this.wipe(id);
        return json({ ok: true });
      }
      return json(this.snapshot(id));
    }

    if (url.pathname === "/ops" && req.method === "POST") {
      if (role === "view") return json({ error: "forbidden" }, 403);
      const h = this.head(id);
      if (!h) return json({ error: "not found" }, 404);
      const body = (await req.json()) as { ops?: Op[]; baseRev?: number; title?: string };
      if (typeof body.baseRev === "number" && body.baseRev !== h.rev) return json({ error: "stale", rev: h.rev }, 409);
      const ops = Array.isArray(body.ops) ? body.ops.slice(0, 200) : [];
      // Un agente con gente mirando escribe como en un chat (por palabras, con su etiqueta); sin nadie, de golpe.
      const watching = (this.rooms.get(id)?.conns.size ?? 0) > 0;
      const r =
        who.via === "agent" && watching && ops.length
          ? await this.typeOps(id, who, ops, body.title)
          : this.serverEdit(id, who, (d) => {
              if (typeof body.title === "string" && body.title.trim()) d.getMap("meta").set("title", body.title.trim().slice(0, 200));
              return ops.length ? applyOpsY(d, ops, "agent") : { applied: 0, failed: [], changed: [] };
            });
      if (who.via === "agent" && r.changed.length) await this.showAgent(id, who.name, r.changed[r.changed.length - 1]);
      this.maybeUnload(id);
      return json({ rev: this.head(id)!.rev, ...r }, r.applied || !ops.length ? 200 : 422);
    }

    if (url.pathname === "/invites") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      if (req.method === "POST") {
        if (role === "view") return json({ error: "forbidden" }, 403);
        const b = (await req.json()) as { email?: string; name?: string; from?: string };
        const email = String(b.email || "").trim().toLowerCase();
        if (!email) return json({ error: "bad email" }, 400);
        const row = { name: String(b.name || email).slice(0, 80), invitedBy: String(b.from || "").slice(0, 80) || null, invitedAt: Date.now() };
        this.db.insert(invites).values({ doc: id, email, ...row }).onConflictDoUpdate({ target: [invites.doc, invites.email], set: row }).run();
      }
      const items = this.db
        .select()
        .from(invites)
        .where(eq(invites.doc, id))
        .orderBy(desc(sql`COALESCE(${invites.invitedAt}, ${invites.openedAt})`))
        .all()
        .map((r) => ({ email: r.email, name: r.name, invitedBy: r.invitedBy, invitedAt: r.invitedAt, openedAt: r.openedAt, wroteAt: r.wroteAt, status: r.wroteAt ? "wrote" : r.openedAt ? "opened" : "invited" }));
      return json({ items });
    }

    // Texto plano de UN bloque, para revisar ortografía: el texto sale del documento, nunca del navegador.
    if (url.pathname === "/check-text") {
      if (role === "view") return json({ error: "sólo lectura" }, 403);
      if (!this.head(id)) return json({ error: "not found" }, 404);
      const found = findTextBlock(this.room(id).doc.getXmlFragment("default"), url.searchParams.get("block") || "");
      return found ? json(found) : json({ error: "bloque no encontrado" }, 404);
    }
    if (url.pathname === "/authors") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      const clients: Record<number, { name: string; via: Via; verified: boolean }> = {};
      for (const c of this.db.select().from(yclients).where(eq(yclients.doc, id)).all())
        clients[c.client] = { name: c.name, via: c.via as Via, verified: isVerified(c.via as Via) };
      return json({ clients });
    }

    if (url.pathname === "/history") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      const revisions = groupRevisions(this.editRows(id)).reverse().slice(0, 300);
      return json({ revisions });
    }

    if (url.pathname === "/compare") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      const to = Number(url.searchParams.get("to")) || 0;
      const from = Math.min(Number(url.searchParams.get("from")) || 0, to);
      // Quién borró qué entre las dos versiones (para atribuir lo tachado).
      const deletes: Array<[number, number, number, string]> = [];
      const rows = this.db
        .select({ data: edits.data, name: edits.name })
        .from(edits)
        .where(and(eq(edits.doc, id), gt(edits.seq, from), lte(edits.seq, to)))
        .orderBy(asc(edits.seq))
        .all();
      for (const r of rows) for (const [c, k, n] of deletedRanges(r.data)) deletes.push([c, k, n, r.name]);
      return json({ from: b64(this.stateAt(id, from)), to: b64(this.stateAt(id, to)), deletes: deletes.slice(0, 20_000) });
    }

    if (url.pathname === "/evidence") {
      const h = this.head(id);
      if (!h) return json({ error: "not found" }, 404);
      // IP y navegador de cada quien sólo para el dueño (ticket admin: la API de EasyBits).
      const full = role === "admin";
      const chain = this.db
        .select({ seq: edits.seq, at: edits.at, who: edits.who, name: edits.name, via: edits.via, ip: edits.ip, ua: edits.ua, ins: edits.ins, del: edits.del, dataHash: edits.dataHash, hash: edits.hash })
        .from(edits)
        .where(eq(edits.doc, id))
        .orderBy(asc(edits.seq))
        .all()
        .map((e) => ({
          seq: e.seq, doc: id, at: e.at, time: new Date(e.at).toISOString(), who: e.who, name: e.name, via: e.via,
          ...(full ? { ip: e.ip, ua: e.ua } : {}), ipHash: sha256Hex(e.ip ?? ""), uaHash: sha256Hex(e.ua ?? ""),
          ins: e.ins, del: e.del, dataHash: e.dataHash, hash: e.hash,
        }));
      return json({
        doc: id,
        title: h.title,
        generatedAt: new Date().toISOString(),
        head: chain.length ? chain[chain.length - 1].hash : "",
        rule: HASH_RULE,
        markdown: docMarkdown(this.room(id).doc),
        edits: chain,
        ...(full ? {} : { note: "La IP y el navegador de cada cambio sólo los ve el dueño; aquí van como hash (ipHash/uaHash) y la cadena se verifica igual." }),
      });
    }

    if (url.pathname === "/alarms") {
      if (!this.head(id)) return json({ error: "not found" }, 404);
      if (req.method === "GET") {
        const rows = this.db.select().from(alarms).where(eq(alarms.doc, id)).orderBy(asc(alarms.at)).all();
        return json({ items: rows.map((r) => ({ id: r.id, at: r.at, every_s: r.everyS, action: JSON.parse(r.action), last_error: r.lastError })) });
      }
      if (role !== "admin") return json({ error: "forbidden" }, 403);
      if (req.method === "DELETE") {
        this.db.delete(alarms).where(and(eq(alarms.id, url.searchParams.get("alarm") || ""), eq(alarms.doc, id))).run();
        await this.scheduleNext();
        return json({ ok: true });
      }
      const body = (await req.json()) as { at?: number; every_s?: number; action: AlarmAction };
      const a = body.action;
      if (!a || (a.type === "fetch" ? !/^https:\/\//.test(a.url || "") || !a.block : a.type !== "callback")) return json({ error: "bad action" }, 400);
      const every = body.every_s ? Math.max(MIN_EVERY_S, Math.floor(body.every_s)) : null;
      const at = typeof body.at === "number" ? body.at : Date.now() + (every ?? MIN_EVERY_S) * 1000;
      const aid = crypto.randomUUID().slice(0, 12);
      this.db.insert(alarms).values({ id: aid, doc: id, at, everyS: every, action: JSON.stringify(a) }).run();
      await this.scheduleNext();
      return json({ id: aid, at, every_s: every }, 201);
    }

    return json({ error: "not found" }, 404);
  }
}

const textOf = (doc: Y.Doc) => String(doc.getMap("meta").get("title") ?? "") + "\n" + docMarkdown(doc);

interface AgentGrant {
  jti: string;
  name: string;
  by: string;
  /** Quién lo conectó (su correo, del ticket verificado): sólo él o el dueño copian su liga o lo desconectan. */
  byId?: string;
  createdAt: number;
  revokedAt?: number;
  /** Cuál de los 25 robots es su avatar (`/assets/robots.webp`). */
  robot?: number;
}

/** Robot de un agente sin uno guardado (ligas de antes de los avatares): fijo por nombre. */
function robotFor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  const i = h % 24;
  return i >= 7 ? i + 1 : i; // sin el 7 (corazón)
}

/** Quién llama, según lo que verificó el worker (el navegador no puede poner estos encabezados). */
function whoFromHeaders(req: Request, role: Role, sub: string | undefined): Who {
  const ip = req.headers.get("x-ip") || undefined;
  const ua = (req.headers.get("x-ua") || "").slice(0, 300) || undefined;
  const name = decodeURIComponent(req.headers.get("x-name") || "").slice(0, 80);
  if (role === "admin") return { key: `agent:${sub || "EasyBits"}`, name: sub || "EasyBits", via: "agent", ip, ua };
  const via = req.headers.get("x-via");
  if ((via === "personal" || via === "account") && sub) return { key: `mail:${sub.toLowerCase()}`, name: name || sub, via, ip, ua };
  return { key: "link", name: name || "Anónimo", via: "link", ip, ua };
}

/** `{{a.b.0}}` sobre JSON; sin plantilla, el texto (o el JSON) recortado. */
export function renderTemplate(text: string, template?: string): string {
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!template) return (data === null ? text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : JSON.stringify(data)).slice(0, 2000);
  return template.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (_, path: string) => {
    if (path === "now") return new Date().toLocaleString("es-MX", { timeZone: "America/Mexico_City" });
    const v = path.split(".").reduce<any>((o, k) => (o == null ? o : o[k]), data);
    return v == null ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v);
  });
}

export { FIELD };

/** Un párrafo o título (en cualquier nivel: listas, citas, tablas) por su id, con su texto plano. */
function findTextBlock(root: Y.XmlFragment | Y.XmlElement, id: string): { text: string; heading: boolean } | null {
  if (!id) return null;
  for (const child of root.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.getAttribute("id") === id && (child.nodeName === "paragraph" || child.nodeName === "heading")) {
      let text = "";
      for (const t of child.toArray())
        if (t instanceof Y.XmlText) for (const d of t.toDelta() as { insert: unknown }[]) if (typeof d.insert === "string") text += d.insert;
      return { text, heading: child.nodeName === "heading" };
    }
    const deep = findTextBlock(child, id);
    if (deep) return deep;
  }
  return null;
}
