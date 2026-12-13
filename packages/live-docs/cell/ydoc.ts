// Puente entre el documento colaborativo (Yjs con el esquema de TipTap, el que editan las personas) y
// los BLOQUES que ven los agentes y el CLI (`src/blocks.ts`: id + tipo + markdown). Sin ProseMirror en el
// servidor: se escribe directo sobre el `Y.XmlFragment` con los mismos nombres de nodo y atributos que
// usa y-prosemirror, así que el editor lo ve como si alguien lo hubiera tecleado.
//
// Cada nodo de primer nivel lleva `id` (lo pone UniqueID en el navegador y aquí al crear): es la llave
// de `replace`/`delete`/`insert after` de las ops.
import * as Y from "yjs";
import { BLOCK_TYPES, blocksFromMarkdown, imageMd, newId, parseGallery, parseImage, type Block, type BlockType, type Op, type OpFail, type OpsResult } from "../src/blocks";

export const FIELD = "default";

// ── Markdown en línea ↔ delta de Y.XmlText ─────────────────────────────────────

type Delta = Array<{ insert: string; attributes?: Record<string, unknown> }>;

const INLINE = /(\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*([^*\s][^*]*)\*|_([^_\s][^_]*)_)/;

export function inlineToDelta(md: string, marks: Record<string, unknown> = {}): Delta {
  const out: Delta = [];
  let rest = md;
  while (rest) {
    const m = rest.match(INLINE);
    if (!m || m.index === undefined) {
      out.push(attrs(rest, marks));
      break;
    }
    if (m.index > 0) out.push(attrs(rest.slice(0, m.index), marks));
    if (m[2] ?? m[3]) out.push(...inlineToDelta((m[2] ?? m[3])!, { ...marks, bold: {} }));
    else if (m[4]) out.push(...inlineToDelta(m[4], { ...marks, strike: {} }));
    else if (m[5]) out.push(attrs(m[5], { ...marks, code: {} }));
    else if (m[6]) out.push(...inlineToDelta(m[6], { ...marks, link: { href: m[7], target: "_blank", rel: "noopener noreferrer nofollow", class: null } }));
    else if (m[8] ?? m[9]) out.push(...inlineToDelta((m[8] ?? m[9])!, { ...marks, italic: {} }));
    rest = rest.slice(m.index + m[0].length);
  }
  return out.filter((d) => d.insert);
}
const attrs = (insert: string, marks: Record<string, unknown>) => (Object.keys(marks).length ? { insert, attributes: marks } : { insert });

export function deltaToInline(delta: Delta): string {
  return delta
    .map((d) => {
      let t = typeof d.insert === "string" ? d.insert : "";
      const a = d.attributes || {};
      if (a.code) t = "`" + t + "`";
      if (a.bold) t = `**${t}**`;
      if (a.italic) t = `*${t}*`;
      if (a.strike) t = `~~${t}~~`;
      if (a.link && typeof a.link === "object") t = `[${t}](${(a.link as { href?: string }).href ?? ""})`;
      return t;
    })
    .join("");
}

// ── Bloque → nodo Y ───────────────────────────────────────────────────────────

function textEl(name: string, md: string, at: Record<string, unknown> = {}): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(at)) if (v !== undefined) el.setAttribute(k, v as any);
  const t = new Y.XmlText();
  t.applyDelta(inlineToDelta(md));
  el.insert(0, [t]);
  return el;
}

function para(md: string, at: Record<string, unknown> = {}) {
  return textEl("paragraph", md, at);
}

function wrap(name: string, children: Y.XmlElement[], at: Record<string, unknown> = {}) {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(at)) if (v !== undefined) el.setAttribute(k, v as any);
  el.insert(0, children);
  return el;
}

function tableRows(md: string): string[][] {
  return md
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("|") && !/^\|\s*:?-{2,}/.test(l))
    .map((l) => l.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim()));
}

/** Un bloque (o varios ítems de lista en uno, separados por línea) → nodo de primer nivel con `id`. */
export function blockToY(b: { id?: string; type: BlockType; md: string; status?: string; checked?: boolean }): Y.XmlElement {
  const id = b.id || newId();
  const pending = b.status === "pending" ? true : undefined;
  const items = (b.md || "").split("\n");
  switch (b.type) {
    case "h1":
    case "h2":
    case "h3":
      return textEl("heading", b.md, { id, level: Number(b.type[1]), pending });
    case "li":
      return wrap("bulletList", items.map((t) => wrap("listItem", [para(t)])), { id });
    case "ol":
      return wrap("orderedList", items.map((t) => wrap("listItem", [para(t)])), { id, start: 1, type: null });
    case "todo":
      return wrap("taskList", items.map((t) => wrap("taskItem", [para(t)], { checked: !!b.checked })), { id });
    case "quote":
      return wrap("blockquote", [para(b.md)], { id });
    case "code": {
      const el = new Y.XmlElement("codeBlock");
      el.setAttribute("id", id);
      el.setAttribute("language", null as any);
      const t = new Y.XmlText();
      t.insert(0, b.md);
      el.insert(0, [t]);
      return el;
    }
    case "img": {
      // Una imagen sin liga https válida queda como párrafo con su texto (nunca un <img> roto o con otra URL).
      const im = parseImage(b.md);
      if (!im) return textEl("paragraph", b.md, { id });
      const el = new Y.XmlElement("image");
      el.setAttribute("id", id);
      el.setAttribute("src", im.src);
      el.setAttribute("alt", im.alt);
      if (im.width) el.setAttribute("width", im.width as any);
      return el;
    }
    case "gallery": {
      // Imágenes lado a lado; si no son al menos 2 imágenes https válidas, queda como párrafo.
      const imgs = parseGallery(b.md);
      if (!imgs) return textEl("paragraph", b.md, { id });
      return wrap(
        "gallery",
        imgs.map((im) => {
          const el = new Y.XmlElement("image");
          el.setAttribute("src", im.src);
          el.setAttribute("alt", im.alt);
          return el;
        }),
        { id },
      );
    }
    case "hr": {
      const el = new Y.XmlElement("horizontalRule");
      el.setAttribute("id", id);
      return el;
    }
    case "table": {
      const rows = tableRows(b.md);
      const width = Math.max(1, ...rows.map((r) => r.length));
      return wrap(
        "table",
        rows.map((r, ri) =>
          wrap(
            "tableRow",
            Array.from({ length: width }, (_, ci) => wrap(ri === 0 ? "tableHeader" : "tableCell", [para(r[ci] ?? "")], { colspan: 1, rowspan: 1, colwidth: null })),
          ),
        ),
        { id },
      );
    }
    default:
      return para(b.md, { id, pending });
  }
}

/** Bloques seguidos del mismo tipo de lista se juntan en una sola lista (como al escribir markdown). */
export function markdownToY(md: string): Y.XmlElement[] {
  const blocks = blocksFromMarkdown(md);
  const out: Array<{ type: BlockType; md: string; checked?: boolean; items?: Array<{ md: string; checked?: boolean }> }> = [];
  for (const b of blocks) {
    const last = out[out.length - 1];
    if (last && (b.type === "li" || b.type === "ol" || b.type === "todo") && last.type === b.type) {
      last.items!.push({ md: b.md, checked: b.checked });
      continue;
    }
    out.push({ ...b, items: [{ md: b.md, checked: b.checked }] });
  }
  return out.map((b) => {
    if (b.type === "todo" && b.items!.length) {
      return wrap("taskList", b.items!.map((it) => wrap("taskItem", [para(it.md)], { checked: !!it.checked })), { id: newId() });
    }
    return blockToY({ type: b.type, md: b.items!.map((i) => i.md).join("\n") });
  });
}

// ── Nodo Y → bloque ───────────────────────────────────────────────────────────

function textOf(el: Y.XmlElement | Y.XmlText): string {
  if (el instanceof Y.XmlText) return deltaToInline(el.toDelta() as Delta);
  return el
    .toArray()
    .map((c) => textOf(c as Y.XmlElement | Y.XmlText))
    .join(el.nodeName === "listItem" || el.nodeName === "taskItem" || el.nodeName === "blockquote" ? "\n" : "");
}

export function yToBlock(el: Y.XmlElement): Block {
  const id = (el.getAttribute("id") as string) || "";
  const pending = el.getAttribute("pending") ? "pending" : "ok";
  const kids = el.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
  switch (el.nodeName) {
    case "heading":
      return { id, type: `h${Math.min(3, Number(el.getAttribute("level")) || 1)}` as BlockType, md: textOf(el), status: pending };
    case "bulletList":
      return { id, type: "li", md: kids.map(textOf).join("\n"), status: "ok" };
    case "orderedList":
      return { id, type: "ol", md: kids.map(textOf).join("\n"), status: "ok" };
    case "taskList":
      return {
        id,
        type: "todo",
        md: kids.map((k) => `[${k.getAttribute("checked") ? "x" : " "}] ${textOf(k)}`).join("\n"),
        status: "ok",
      };
    case "blockquote":
      return { id, type: "quote", md: textOf(el), status: "ok" };
    case "codeBlock":
      return { id, type: "code", md: el.toArray().map((c) => (c instanceof Y.XmlText ? c.toString() : "")).join(""), status: "ok" };
    case "horizontalRule":
      return { id, type: "hr", md: "", status: "ok" };
    case "image":
      return { id, type: "img", md: imageMd(String(el.getAttribute("src") || ""), String(el.getAttribute("alt") || ""), Number(el.getAttribute("width")) || null), status: "ok" };
    case "gallery":
      return { id, type: "gallery", md: kids.map((k) => imageMd(String(k.getAttribute("src") || ""), String(k.getAttribute("alt") || ""))).join(" "), status: "ok" };
    case "table": {
      const rows = kids.map((r) => r.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement).map((c) => textOf(c).replace(/\|/g, "\\|").replace(/\n/g, " ")));
      const lines = rows.map((r) => `| ${r.join(" | ")} |`);
      if (lines.length) lines.splice(1, 0, `| ${rows[0].map(() => "---").join(" | ")} |`);
      return { id, type: "table", md: lines.join("\n"), status: "ok" };
    }
    default:
      return { id, type: "p", md: textOf(el), status: pending };
  }
}

export function docBlocks(doc: Y.Doc): Block[] {
  return doc
    .getXmlFragment(FIELD)
    .toArray()
    .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
    .map(yToBlock);
}

export function docMarkdown(doc: Y.Doc): string {
  return docBlocks(doc)
    .map((b) => {
      switch (b.type) {
        case "h1": return `# ${b.md}`;
        case "h2": return `## ${b.md}`;
        case "h3": return `### ${b.md}`;
        case "li": return b.md.split("\n").map((l) => `- ${l}`).join("\n");
        case "ol": return b.md.split("\n").map((l, i) => `${i + 1}. ${l}`).join("\n");
        case "todo": return b.md.split("\n").map((l) => `- ${l}`).join("\n");
        case "quote": return b.md.split("\n").map((l) => `> ${l}`).join("\n");
        case "code": return "```\n" + b.md + "\n```";
        case "hr": return "---";
        default: return b.status === "pending" ? "_(escribiendo…)_" : b.md;
      }
    })
    .join("\n\n");
}

// ── Ops de agente sobre el documento ──────────────────────────────────────────

function indexOf(frag: Y.XmlFragment, id: string): number {
  const arr = frag.toArray();
  for (let i = 0; i < arr.length; i++) if (arr[i] instanceof Y.XmlElement && (arr[i] as Y.XmlElement).getAttribute("id") === id) return i;
  return -1;
}

/** Aplica ops en UNA transacción (un solo update para todos los conectados). */
export function applyOpsY(doc: Y.Doc, ops: Op[], origin: unknown): Omit<OpsResult, "blocks"> {
  const frag = doc.getXmlFragment(FIELD);
  const failed: OpFail[] = [];
  const changed: string[] = [];
  let applied = 0;
  doc.transact(() => {
    ops.forEach((op, index) => {
      if (!op || typeof op !== "object") return void failed.push({ index, reason: "invalid" });
      if (op.op === "insert") {
        const type = (op.block?.type ?? "p") as BlockType;
        if (!op.block || !(BLOCK_TYPES as readonly string[]).includes(type))
          return void failed.push({ index, reason: "invalid" });
        let at = frag.length;
        if (op.after === null) at = 0;
        else if (op.after !== undefined) {
          const i = indexOf(frag, op.after);
          if (i === -1) return void failed.push({ index, ref: op.after, reason: "missing" });
          at = i + 1;
        }
        const id = op.block.id && /^[\w-]{1,40}$/.test(op.block.id) && indexOf(frag, op.block.id) === -1 ? op.block.id : newId();
        frag.insert(at, [blockToY({ id, type, md: op.block.md ?? "", status: op.block.status, checked: op.block.checked })]);
        changed.push(id);
        applied++;
      } else if (op.op === "replace") {
        const i = indexOf(frag, op.id);
        if (i === -1) return void failed.push({ index, ref: op.id, reason: "missing" });
        if (op.md === undefined && op.type === undefined && op.status === undefined && op.checked === undefined)
          return void failed.push({ index, ref: op.id, reason: "empty" });
        const cur = yToBlock(frag.get(i) as Y.XmlElement);
        const status = op.status ?? (op.md !== undefined ? "ok" : cur.status);
        const next = blockToY({ id: op.id, type: (op.type ?? cur.type) as BlockType, md: op.md ?? cur.md.replace(/^\[[ x]\] /gm, ""), status, checked: op.checked });
        frag.delete(i, 1);
        frag.insert(i, [next]);
        changed.push(op.id);
        applied++;
      } else if (op.op === "delete") {
        const i = indexOf(frag, op.id);
        if (i === -1) return void failed.push({ index, ref: op.id, reason: "missing" });
        frag.delete(i, 1);
        applied++;
      } else failed.push({ index, reason: "invalid" });
    });
  }, origin);
  return { applied, failed, changed };
}

/** Contenido inicial (markdown o bloques) en un documento vacío. */
export function seedDoc(doc: Y.Doc, title: string, input: { markdown?: string; blocks?: Block[] }) {
  doc.transact(() => {
    doc.getMap("meta").set("title", title);
    const els = input.blocks?.length ? input.blocks.map((b) => blockToY(b)) : markdownToY(input.markdown || "");
    if (!els.length) els.push(para("", { id: newId() }));
    doc.getXmlFragment(FIELD).insert(0, els);
  }, "seed");
}

// ── Escribir como en un chat: el texto de un bloque aparece por pedazos ───────

export type { Delta };
const TYPABLE = new Set(["p", "h1", "h2", "h3", "quote"]);
/** Un bloque cuyo texto se puede «teclear» (una sola línea en párrafo, título o cita). */
export const typable = (type: string, md: string) => TYPABLE.has(type) && !md.includes("\n");

/** El Y.XmlText de un bloque de texto simple (párrafo, título o cita), o null si es otra cosa. */
export function blockText(doc: Y.Doc, id: string): Y.XmlText | null {
  const frag = doc.getXmlFragment(FIELD);
  const i = indexOf(frag, id);
  if (i < 0) return null;
  let el = frag.get(i) as Y.XmlElement | Y.XmlText;
  if (el instanceof Y.XmlElement && el.nodeName === "blockquote") el = el.get(0) as Y.XmlElement;
  if (!(el instanceof Y.XmlElement) || !["paragraph", "heading"].includes(el.nodeName) || el.length !== 1) return null;
  const t = el.get(0);
  return t instanceof Y.XmlText ? t : null;
}

/** Los pedazos de un delta a partir del carácter `from`, de `size` letras cada uno (cortando en palabras). */
export function deltaChunks(delta: Delta, from: number, size: number): Delta {
  const out: Delta = [];
  let pos = 0;
  for (const d of delta) {
    const s = d.insert;
    const start = Math.max(0, from - pos);
    pos += s.length;
    for (let i = start; i < s.length; ) {
      let j = Math.min(s.length, i + size);
      // Corta después de un espacio si hay uno cerca: se ve escribir por palabras, no a la mitad de una.
      const sp = s.lastIndexOf(" ", j);
      if (j < s.length && sp > i) j = sp + 1;
      out.push({ insert: s.slice(i, j), ...(d.attributes ? { attributes: d.attributes } : {}) });
      i = j;
    }
  }
  return out;
}
