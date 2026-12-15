// La verdad de un documento vivo: una LISTA de bloques con id. Copiado y aplanado de ghosty-teams
// (`src/lib/doc-blocks.ts` + `doc-patch.ts`): editar es un patch por id con fallos tipados, y si no
// aplicó nada no hay versión nueva. Sin Yjs: last-writer-wins por bloque, y cada escritor (persona o
// agente) suele tener su propio bloque, así que no hay conflicto que resolver.
// Puro y sin imports: lo prueban los tests de node y lo usa el DO.

export const BLOCK_TYPES = ["p", "h1", "h2", "h3", "li", "ol", "todo", "quote", "code", "hr", "table", "img", "gallery"] as const;

/**
 * `![texto alterno](https://…)` en una línea sola: un bloque de imagen. El ancho en píxeles va como en
 * Obsidian, `![texto|400](https://…)`, para que no se pierda al pasar por markdown (agentes, API, exportar).
 */
export const IMAGE_MD = /^!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)$/;
export function parseImage(md: string): { alt: string; src: string; width?: number } | null {
  const m = md.trim().match(IMAGE_MD);
  if (!m) return null;
  const w = m[1].match(/^(.*?)\|(\d{2,4})$/);
  return w ? { alt: w[1].trim(), src: m[2], width: Number(w[2]) } : { alt: m[1], src: m[2] };
}
/** Galería: 2 a 4 imágenes en UNA línea, separadas por espacio (`![a](…) ![b](…)`): van lado a lado. */
export function parseGallery(md: string): { alt: string; src: string }[] | null {
  const parts = md.trim().match(/!\[[^\]]*\]\(https:\/\/[^\s)]+\)/g);
  if (!parts || parts.length < 2 || parts.join(" ") !== md.trim().replace(/\s+(?=!\[)/g, " ")) return null;
  return parts.slice(0, 4).map((p) => parseImage(p)!).map(({ alt, src }) => ({ alt, src }));
}
export const imageMd = (src: string, alt = "", width?: number | null) =>
  `![${alt.replace(/[\[\]\n|]/g, " ").trim()}${width && width > 0 ? `|${Math.round(width)}` : ""}](${src})`;
export type BlockType = (typeof BLOCK_TYPES)[number];

export interface Block {
  id: string;
  type: BlockType;
  md: string;
  /** `pending` = alguien (casi siempre un agente) lo está escribiendo; se pinta como hueco que se llena. */
  status: "ok" | "pending";
  /** Sólo para `todo`. */
  checked?: boolean;
  /** Sólo para `pricing`: los datos de la cotización (centavos, conceptos, IVA, aceptación), para exportarla. */
  quote?: unknown;
  author?: string;
  updatedAt?: number;
}

export type BlockInput = Partial<Omit<Block, "updatedAt">> & { md?: string };

export type Op =
  | { op: "insert"; after?: string | null; block: BlockInput }
  | { op: "replace"; id: string; md?: string; type?: BlockType; status?: Block["status"]; checked?: boolean }
  | { op: "delete"; id: string };

export type OpFailReason = "missing" | "empty" | "invalid";
export interface OpFail {
  index: number;
  ref?: string;
  reason: OpFailReason;
}
export interface OpsResult {
  blocks: Block[];
  applied: number;
  failed: OpFail[];
  /** ids nuevos o modificados (para resaltar el cambio en el visor). */
  changed: string[];
}

const MAX_MD = 20_000;

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 12);
}

function cleanType(t: unknown): BlockType | null {
  return typeof t === "string" && (BLOCK_TYPES as readonly string[]).includes(t) ? (t as BlockType) : null;
}

/** Normaliza un bloque que viene de afuera (agente, CLI). `null` si no sirve. */
export function normalizeBlock(input: BlockInput, author?: string, now = Date.now()): Block | null {
  const type = input.type === undefined ? "p" : cleanType(input.type);
  if (!type) return null;
  const md = typeof input.md === "string" ? input.md.slice(0, MAX_MD) : "";
  const status = input.status === "pending" ? "pending" : "ok";
  const b: Block = { id: input.id && /^[\w-]{1,40}$/.test(input.id) ? input.id : newId(), type, md, status, author, updatedAt: now };
  if (type === "todo") b.checked = !!input.checked;
  return b;
}

/**
 * Markdown sencillo → bloques: `#`/`##`/`###`, `- ` / `* `, `- [ ]`/`- [x]`, `> `, ``` ``` ```, `---`.
 * Lo demás son párrafos (separados por línea en blanco). Sirve para que un agente o el CLI creen un
 * documento de un jalón sin pensar en bloques.
 */
export function blocksFromMarkdown(md: string, author?: string): Block[] {
  const out: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(normalizeBlock({ type: "p", md: para.join("\n") }, author)!);
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("```")) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      out.push(normalizeBlock({ type: "code", md: code.join("\n") }, author)!);
      continue;
    }
    let m: RegExpMatchArray | null;
    if (/^\s*\|.*\|\s*$/.test(line)) {
      flush();
      const rows: string[] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++].trim());
      i--;
      out.push(normalizeBlock({ type: "table", md: rows.join("\n") }, author)!);
      continue;
    }
    if (!line.trim()) flush();
    else if ((m = line.match(/^(#{1,3})\s+(.*)$/))) {
      flush();
      out.push(normalizeBlock({ type: `h${m[1].length}` as BlockType, md: m[2] }, author)!);
    } else if ((m = line.match(/^\s*[-*]\s+\[( |x|X)\]\s+(.*)$/))) {
      flush();
      out.push(normalizeBlock({ type: "todo", md: m[2], checked: m[1] !== " " }, author)!);
    } else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flush();
      out.push(normalizeBlock({ type: "li", md: m[1] }, author)!);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flush();
      out.push(normalizeBlock({ type: "ol", md: m[1] }, author)!);
    } else if ((m = line.match(/^>\s?(.*)$/))) {
      flush();
      out.push(normalizeBlock({ type: "quote", md: m[1] }, author)!);
    } else if (parseGallery(line)) {
      flush();
      out.push(normalizeBlock({ type: "gallery", md: line.trim() }, author)!);
    } else if (IMAGE_MD.test(line.trim())) {
      flush();
      out.push(normalizeBlock({ type: "img", md: line.trim() }, author)!);
    } else if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      flush();
      out.push(normalizeBlock({ type: "hr", md: "" }, author)!);
    } else para.push(line);
  }
  flush();
  return out;
}

/** Bloques → markdown (lo que lee un agente o `easybits vivos ver`). */
export function blocksToMarkdown(blocks: Block[]): string {
  const isItem = (b?: Block) => b?.type === "li" || b?.type === "todo" || b?.type === "ol";
  return blocks
    .map((b, i) => (i === 0 ? "" : isItem(b) && isItem(blocks[i - 1]) ? "\n" : "\n\n") + mdOf(b))
    .join("");
}

function mdOf(b: Block): string {
  return (() => {
      switch (b.type) {
        case "h1": return `# ${b.md}`;
        case "h2": return `## ${b.md}`;
        case "h3": return `### ${b.md}`;
        case "li": return `- ${b.md}`;
        case "ol": return `1. ${b.md}`;
        case "table": return b.md;
        case "todo": return `- [${b.checked ? "x" : " "}] ${b.md}`;
        case "quote": return `> ${b.md}`;
        case "code": return "```\n" + b.md + "\n```";
        case "hr": return "---";
        default: return b.md;
      }
  })();
}

/** Aplica las ops en orden sobre una COPIA. Las que fallan se reportan y no tumban a las demás. */
export function applyOps(blocks: Block[], ops: Op[], author?: string, now = Date.now()): OpsResult {
  const list = blocks.map((b) => ({ ...b }));
  const failed: OpFail[] = [];
  const changed: string[] = [];
  let applied = 0;
  ops.forEach((op, index) => {
    if (!op || typeof op !== "object") return void failed.push({ index, reason: "invalid" });
    if (op.op === "insert") {
      const b = op.block && normalizeBlock(op.block, author, now);
      if (!b) return void failed.push({ index, reason: "invalid" });
      if (list.some((x) => x.id === b.id)) b.id = newId();
      let at = list.length;
      if (op.after === null) at = 0;
      else if (op.after !== undefined) {
        const i = list.findIndex((x) => x.id === op.after);
        if (i === -1) return void failed.push({ index, ref: op.after, reason: "missing" });
        at = i + 1;
      }
      list.splice(at, 0, b);
      changed.push(b.id);
      applied++;
    } else if (op.op === "replace") {
      const b = list.find((x) => x.id === op.id);
      if (!b) return void failed.push({ index, ref: op.id, reason: "missing" });
      if (op.md === undefined && op.type === undefined && op.status === undefined && op.checked === undefined)
        return void failed.push({ index, ref: op.id, reason: "empty" });
      if (op.type !== undefined) {
        const t = cleanType(op.type);
        if (!t) return void failed.push({ index, ref: op.id, reason: "invalid" });
        b.type = t;
      }
      if (typeof op.md === "string") b.md = op.md.slice(0, MAX_MD);
      // Escribir en un bloque pendiente lo da por terminado, salvo que digan lo contrario.
      b.status = op.status === "pending" ? "pending" : op.status === "ok" || typeof op.md === "string" ? "ok" : b.status;
      if (op.checked !== undefined) b.checked = !!op.checked;
      b.author = author ?? b.author;
      b.updatedAt = now;
      changed.push(b.id);
      applied++;
    } else if (op.op === "delete") {
      const i = list.findIndex((x) => x.id === op.id);
      if (i === -1) return void failed.push({ index, ref: op.id, reason: "missing" });
      list.splice(i, 1);
      applied++;
    } else failed.push({ index, reason: "invalid" });
  });
  return { blocks: list, applied, failed, changed };
}
