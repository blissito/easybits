// Cliente del servidor de documentos vivos (la app `cell/` publicada en una célula). Sin base de datos y
// sin nada de la app que lo usa: habla por HTTP con un ticket `admin` firmado con el mismo SECRET.
// Funciona en Node 18+, Workers y navegadores con WebCrypto (pero el SECRET nunca va al navegador).
import { blocksFromMarkdown, type Block, type BlockInput, type Op, type OpFail } from "./blocks";
import { signTicket, type Role } from "./ticket";
import type { Access } from "./access";

export interface LiveDocsClientOptions {
  /** URL pública de la app, p. ej. `https://fancyfiles.app`. */
  baseUrl: string;
  /** El mismo `SECRET` que tiene la app en la célula. */
  secret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export interface LiveDocSnapshot {
  id: string;
  title: string;
  rev: number;
  updatedAt: number;
  blocks: Block[];
  markdown?: string;
}

export interface EditInput {
  ops?: Op[];
  /** Markdown que se agrega al final (se convierte en bloques). */
  append?: string;
  title?: string;
  baseRev?: number;
}
export interface EditResult {
  rev: number;
  applied: number;
  failed: OpFail[];
  changed: string[];
}

export interface ScheduleInput {
  /** Trae esta URL (https) y escribe el resultado en el bloque `block`. */
  url: string;
  block: string;
  /** Texto con `{{ruta.en.json}}` y `{{now}}`. */
  template?: string;
  everyMinutes?: number;
  /** Fecha (ISO o ms). Sin `everyMinutes`, una sola vez. Default: en 5 s. */
  at?: string | number;
}

export interface ShareLink {
  url: string;
  role: "edit" | "comment" | "view";
  expiresAt: string;
}

export interface Revision {
  from: number;
  to: number;
  start: number;
  end: number;
  name: string;
  /** personal = entró con la liga de su correo · link = liga compartida (nombre declarado) · agent · alarm · import */
  via: string;
  verified: boolean;
  ins: number;
  del: number;
  edits: number;
  hash: string;
}

export interface Evidence {
  doc: string;
  title: string;
  generatedAt: string;
  head: string;
  rule: string;
  markdown: string;
  edits: Array<{ seq: number; doc: string; at: number; time: string; who: string; name: string; via: string; ip?: string | null; ua?: string | null; ipHash: string; uaHash: string; ins: number; del: number; dataHash: string; hash: string }>;
}

export class LiveDocsError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const SHARE_DAYS_DEFAULT = 30;
const SHARE_DAYS_MAX = 365;
const nowS = () => Math.floor(Date.now() / 1000);

export function newDocId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Array.from(bytes, (b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("") + Date.now().toString(36).slice(-3);
}

export function createLiveDocsClient(opts: LiveDocsClientOptions) {
  const base = opts.baseUrl.replace(/\/$/, "");
  const doFetch = opts.fetch ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 15_000;

  async function call<T>(path: string, init: RequestInit & { author?: string } = {}): Promise<T> {
    const token = await signTicket(opts.secret, { doc: "*", role: "admin", exp: nowS() + 120, ...(init.author ? { sub: init.author } : {}) });
    let r: Response;
    try {
      r = await doFetch(base + path, {
        ...init,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new LiveDocsError(`El servidor de documentos no respondió (${(e as Error).message})`, 502);
    }
    const body = (await r.json().catch(() => ({}))) as any;
    // 422 = ninguna op aplicó: no es error de transporte, el resultado trae `failed`.
    if (!r.ok && r.status !== 422) throw new LiveDocsError(body?.error || `HTTP ${r.status}`, r.status);
    return body as T;
  }

  return {
    /** `owner` = correo de la cuenta dueña: en FancyFiles ve «Personas» (quién entró) y su plan quita la marca. */
    async create(input: { id?: string; title?: string; markdown?: string; blocks?: BlockInput[]; author?: string; access?: Access; owner?: string }): Promise<LiveDocSnapshot> {
      return call("/api/docs", {
        method: "POST",
        author: input.author,
        body: JSON.stringify({ id: input.id ?? newDocId(), title: input.title || "Sin título", markdown: input.markdown ?? "", ...(input.blocks ? { blocks: input.blocks } : {}), ...(input.access ? { access: input.access } : {}), ...(input.owner ? { owner: input.owner } : {}) }),
      });
    },

    /** Anota al dueño de un documento que aún no tiene (documentos de antes); no cambia uno existente. */
    async claimOwner(docId: string, email: string): Promise<{ ok: boolean }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/owner`, { method: "POST", body: JSON.stringify({ email }) });
    },

    get(docId: string): Promise<LiveDocSnapshot> {
      return call(`/api/docs/${encodeURIComponent(docId)}`);
    },

    async edit(docId: string, input: EditInput, author?: string): Promise<EditResult> {
      const ops: Op[] = Array.isArray(input.ops) ? [...input.ops] : [];
      if (typeof input.append === "string" && input.append.trim())
        for (const block of blocksFromMarkdown(input.append)) ops.push({ op: "insert", block });
      const title = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 200) : undefined;
      if (!ops.length && !title) throw new LiveDocsError("Nada que cambiar: pasa ops, append o title", 400);
      return call(`/api/docs/${encodeURIComponent(docId)}`, {
        method: "PATCH",
        author,
        body: JSON.stringify({ ops, ...(title ? { title } : {}), ...(typeof input.baseRev === "number" ? { baseRev: input.baseRev } : {}) }),
      });
    },

    /**
     * Liga del documento. Con `email` es PERSONAL: quien la abre queda registrado como esa persona (con
     * `name`). Mándala sólo a su correo: el registro vale porque nadie más la tiene.
     */
    async shareLink(docId: string, input: { role?: "edit" | "comment" | "view"; days?: number; email?: string; name?: string } = {}): Promise<ShareLink> {
      const role: Role = input.role === "view" ? "view" : input.role === "comment" ? "comment" : "edit";
      const days = Math.min(Math.max(1, Math.floor(input.days ?? SHARE_DAYS_DEFAULT)), SHARE_DAYS_MAX);
      const exp = nowS() + days * 86400;
      const email = input.email?.trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new LiveDocsError("email no es un correo válido", 400);
      const name = input.name?.trim().slice(0, 80);
      const t = await signTicket(opts.secret, { doc: docId, role, exp, ...(email ? { sub: email, via: "personal" as const, name: name || email } : {}) });
      return { url: `${base}/d/${encodeURIComponent(docId)}?t=${t}`, role: role as "edit" | "comment" | "view", expiresAt: new Date(exp * 1000).toISOString() };
    },

    /** Acceso general: quién entra con una liga anónima (`invited` = nadie; sólo invitaciones personales). */
    access(docId: string): Promise<{ access: Access }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/access`);
    },

    setAccess(docId: string, access: Access): Promise<{ access: Access }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/access`, { method: "POST", body: JSON.stringify({ access }) });
    },

    /** Registra una invitación enviada fuera del editor (para la lista de invitados y su estado). */
    registerInvite(docId: string, input: { email: string; name: string; from: string }): Promise<{ items: unknown[] }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/invites`, { method: "POST", body: JSON.stringify(input) });
    },

    /** Revisiones: quién cambió qué y cuándo (más nuevas primero). */
    history(docId: string): Promise<{ revisions: Revision[] }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/history`);
    },

    /** La bitácora completa con su cadena de hashes, IP y navegador de cada cambio (evidencia). */
    evidence(docId: string): Promise<Evidence> {
      return call(`/api/docs/${encodeURIComponent(docId)}/evidence`);
    },

    schedule(docId: string, input: ScheduleInput): Promise<{ id: string; at: number; every_s: number | null }> {
      if (!/^https:\/\//.test(String(input.url || ""))) throw new LiveDocsError("url debe ser https://", 400);
      if (!input.block) throw new LiveDocsError("block: el id del bloque que se actualiza", 400);
      const every = input.everyMinutes ? Math.max(1, Number(input.everyMinutes)) : undefined;
      const at = input.at !== undefined ? new Date(input.at).getTime() : Date.now() + 5_000;
      if (!Number.isFinite(at)) throw new LiveDocsError("at no es una fecha válida", 400);
      return call(`/api/docs/${encodeURIComponent(docId)}/alarms`, {
        method: "POST",
        body: JSON.stringify({ at, ...(every ? { every_s: Math.round(every * 60) } : {}), action: { type: "fetch", url: input.url, block: input.block, template: input.template } }),
      });
    },

    alarms(docId: string): Promise<{ items: Array<{ id: string; at: number; every_s: number | null; action: unknown; last_error: string | null }> }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/alarms`);
    },

    deleteAlarm(docId: string, alarmId: string): Promise<{ ok: true }> {
      return call(`/api/docs/${encodeURIComponent(docId)}/alarms/${encodeURIComponent(alarmId)}`, { method: "DELETE" });
    },

    delete(docId: string): Promise<{ ok: true }> {
      return call(`/api/docs/${encodeURIComponent(docId)}`, { method: "DELETE" });
    },
  };
}

export type LiveDocsClient = ReturnType<typeof createLiveDocsClient>;
