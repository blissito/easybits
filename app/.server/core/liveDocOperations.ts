// Documentos vivos en EasyBits = el paquete `packages/live-docs` (@easybits.cloud/live-docs) + este
// ADAPTADOR: de quién es cada documento (Prisma `LiveDoc`), el límite del plan y el nombre que firma.
// El contenido vive en la app de la célula (LIVE_DOCS_URL + LIVE_DOCS_SECRET). Fuente única de REST
// (/api/v2/live-docs), MCP (live_doc_*) y CLI (`easybits live`). Ghosty Studio y los partners usan el
// mismo paquete con su propio adaptador.
import type { LiveDoc } from "@prisma/client";
import {
  createLiveDocsClient,
  createLiveDocsService,
  type LiveDocRecord,
  type LiveDocsClient,
  type LiveDocsService,
  type LiveDocInvite,
  verifyBody,
} from "../../../packages/live-docs/src/index";
import { sendTransactional } from "../emails/sendTransactional";
import { avatarHtml, fancyMail, fancySender, h, para, safeReplyTo, strong, type Html } from "../emails/fancyMail";
import { db } from "../db";
import type { AuthContext } from "../apiAuth";
import { requireScope } from "../apiAuth";
import { getUserPlan, type PlanKey } from "~/lib/plans";
import { exportHtmlPdf, exportLiveDoc, isExportFormat, PRINT_HTML_MAX, type ExportFormat } from "./liveDocExport";
import { storeRender } from "./fleetRender";
import { ownerContext } from "./hostingMonitorOperations";
import { createHash } from "node:crypto";

export const LIVE_DOC_LIMITS: Record<PlanKey, number> = { Byte: 10, Mega: 100, Tera: 1000 };

const bad = (error: string, status = 400) => Response.json({ error }, { status });

let client: LiveDocsClient | null = null;
function liveDocsClient(): LiveDocsClient {
  const baseUrl = process.env.LIVE_DOCS_URL || "";
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!baseUrl || !secret) throw bad("Los documentos vivos no están configurados en este servidor (LIVE_DOCS_URL/LIVE_DOCS_SECRET).", 503);
  return (client ??= createLiveDocsClient({ baseUrl, secret }));
}

/**
 * El documento que pide la célula. Los que se crean por EasyBits (API, MCP, CLI) tienen fila con dueño;
 * los que nacen en FancyFiles con su propio login viven sólo en la célula: para esos, los servicios
 * (imágenes, invitar, exportar) corren a nombre de la cuenta de servicio de la app (LIVE_DOCS_OWNER_EMAIL).
 */
async function cellDoc(cellDocId: string): Promise<LiveDoc> {
  const d = await db.liveDoc.findFirst({ where: { cellDocId } });
  if (d) return d;
  const email = (process.env.LIVE_DOCS_OWNER_EMAIL || "").trim().toLowerCase();
  const owner = email ? await db.user.findUnique({ where: { email }, select: { id: true } }) : null;
  if (!owner) throw bad("Documento no encontrado", 404);
  const now = new Date();
  return { id: `cell:${cellDocId}`, ownerId: owner.id, cellDocId, title: "Documento", createdAt: now, updatedAt: now };
}

const record = (d: LiveDoc): LiveDocRecord => ({ id: d.id, docId: d.cellDocId, title: d.title, createdAt: d.createdAt, updatedAt: d.updatedAt });

/** El servicio de documentos vivos de ESTA cuenta. Los errores del cliente salen como Response HTTP. */
export function liveDocs(ctx: AuthContext): LiveDocsService & { download(ref: string, format: string): ReturnType<typeof exportLiveDoc> } {
  const ownerId = ctx.user.id;
  const service = createLiveDocsService({
    client: liveDocsClient(),
    author: () => (ctx.user as any).displayName || String(ctx.user.email || "").split("@")[0] || "EasyBits",
    ownerEmail: () => ctx.user.email || undefined,
    list: async () => (await db.liveDoc.findMany({ where: { ownerId }, orderBy: { updatedAt: "desc" }, take: 500 })).map(record),
    find: async (ref) => {
      const byId = /^[a-f0-9]{24}$/i.test(ref) ? await db.liveDoc.findFirst({ where: { id: ref, ownerId } }) : null;
      const d = byId ?? (await db.liveDoc.findFirst({ where: { ownerId, title: ref }, orderBy: { createdAt: "desc" } }));
      return d ? record(d) : null;
    },
    assertCanCreate: async () => {
      const plan = getUserPlan(ctx.user as any);
      const count = await db.liveDoc.count({ where: { ownerId } });
      if (count >= LIVE_DOC_LIMITS[plan]) throw bad(`Tu plan ${plan} incluye ${LIVE_DOC_LIMITS[plan]} documentos vivos y ya los usaste. Borra uno o sube de plan.`, 402);
    },
    save: async ({ docId, title }) => record(await db.liveDoc.create({ data: { ownerId, cellDocId: docId, title } })),
    rename: async (id, title) => void (await db.liveDoc.update({ where: { id }, data: { title } })),
    touch: async (id) => void (await db.liveDoc.update({ where: { id }, data: { updatedAt: new Date() } })),
    remove: async (id) => {
      const d = await db.liveDoc.delete({ where: { id } });
      await purgeDocImages(d.ownerId, d.cellDocId);
    },
    invite: sendInvite,
    // El archivo lleva el contenido del documento: privado, liga firmada de 24 h.
    exportDoc: async (doc, format) => {
      const f = await exportLiveDoc(doc, format, { images: await imagesOf(doc) });
      const stored = await storeRender(ctx, f.bytes, f.contentType, doc.title, f.ext, { access: "private" });
      return { filename: f.filename, ...stored };
    },
    notFound: (message) => bad(message, 404) as unknown as Error,
  });

  // Scopes de la API key + errores del cliente (LiveDocsError {status}) → Response, como el resto de la API.
  const scoped = <A extends unknown[], R>(scope: "READ" | "WRITE" | "DELETE", fn: (...a: A) => Promise<R>) =>
    async (...a: A): Promise<R> => {
      requireScope(ctx, scope);
      try {
        return await fn(...a);
      } catch (e) {
        if (e instanceof Response) throw e;
        const status = (e as { status?: number }).status;
        if (status) throw bad((e as Error).message, status >= 500 ? 502 : status);
        throw e;
      }
    };
  return {
    list: scoped("READ", service.list),
    create: scoped("WRITE", service.create),
    get: scoped("READ", service.get),
    edit: scoped("WRITE", service.edit),
    // Compartir pide WRITE: invitar manda correo a nombre de la cuenta y una liga anónima puede abrir el
    // acceso general del documento. Abrirlo uno mismo (liga personal, sin cambiar el acceso) basta con READ.
    share: scoped("WRITE", service.share),
    open: scoped("READ", service.open),
    history: scoped("READ", service.history),
    export: scoped("WRITE", service.export),
    /** Los bytes, para descargar directo (REST): no se guarda copia. */
    download: scoped("READ", async (ref: string, format: string) => {
      if (!isExportFormat(format)) throw bad("format: pdf | docx | xlsx | csv");
      const doc = await service.get(ref);
      return exportLiveDoc({ title: doc.title, markdown: doc.markdown ?? "", blocks: doc.blocks }, format, { images: await imagesOf(doc) });
    }),
    inviteToDoc: scoped("WRITE", service.inviteToDoc),
    schedule: scoped("WRITE", service.schedule),
    alarms: scoped("READ", service.alarms),
    unschedule: scoped("WRITE", service.unschedule),
    delete: scoped("DELETE", service.delete),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Cómo se dice la invitación según el rol: «te invitó a llenar», «te compartió»; y el permiso, como Google Docs. */
const ROLE_VERB: Record<LiveDocInvite["role"], () => Html> = {
  edit: () => h`te invitó a ${strong("llenar")}`,
  comment: () => h`te invitó a ${strong("comentar")}`,
  view: () => h`te compartió`,
};
const ROLE_NOTE: Record<LiveDocInvite["role"], string> = { edit: "Puedes editar", comment: "Puedes comentar", view: "Puedes ver" };
const ROLE_ART: Record<LiveDocInvite["role"], string> = { edit: "doc", comment: "doc-comment", view: "doc-view" };
const ROLE_LEDE: Record<LiveDocInvite["role"], string> = {
  edit: "Es un documento en vivo: lo llenan juntos en tiempo real.",
  comment: "Es un documento en vivo: puedes dejar comentarios en cualquier parte y ver las respuestas en tiempo real.",
  view: "Es un documento en vivo: lo ves cambiar en tiempo real.",
};
/** Qué queda a tu nombre con esta liga (quien sólo ve no escribe nada). */
const ROLE_OWN: Record<LiveDocInvite["role"], string> = {
  edit: "todo lo que escribas queda a tu nombre, con fecha y hora.",
  comment: "cada comentario queda a tu nombre, con fecha y hora.",
  view: "entras con tu nombre.",
};
const ROLE_FWD: Record<LiveDocInvite["role"], string> = {
  edit: "quien la abra escribirá como tú",
  comment: "quien la abra comentará como tú",
  view: "quien la abra entrará como tú",
};

/** Lo que manda la célula para vestir el correo: foto o color de quien invita y la portada. */
export type MailExtras = {
  who?: { avatar?: string; color?: string };
  art?: string;
  replyTo?: string;
  /** La invitación nació de un comentario (`@correo` en un hilo): el texto resaltado, el comentario y su hilo. */
  comment?: { quote?: string; body: string; thread?: string };
  /** Mensaje opcional que escribió quien invita desde «Compartir». */
  message?: string;
};

/** Corta en palabra y pone «…» (como Google Docs en sus correos de comentarios). */
export function cutWords(s: string, max: number): string {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.6 ? cut.slice(0, at) : t.slice(0, max)).replace(/[\s.,;:¡!¿?-]+$/, "")}…`;
}

/** Lo que dijo alguien, con su avatar: la cita del comentario o del mensaje. */
function saidBlock(name: string, said: string, x: MailExtras, origin: string, quote?: string): Html {
  const q = quote ? h`<div style="margin:0 0 12px;padding:2px 0 2px 12px;border-left:3px solid #d9d3c7;color:#857d72;font-size:14px;line-height:1.5">${cutWords(quote, 140)}</div>` : null;
  return h`<div style="margin:16px 0 0">${q}<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
    <td width="40" valign="top" style="padding:0 12px 0 0;width:40px">${avatarHtml({ name, avatar: x.who?.avatar, color: x.who?.color }, origin)}</td>
    <td valign="top" style="font-size:15px;line-height:1.55;color:#16130f"><b>${name}</b><br><span style="color:#4a443c">${said}</span></td>
  </tr></table></div>`;
}

/** El correo de invitación: la liga personal va SÓLO aquí (nunca regresa a quien invita). */
export function inviteHtml(i: LiveDocInvite, x: MailExtras = {}): string {
  const until = new Date(i.expiresAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
  const origin = new URL(i.url).origin;
  const hello = i.name ? `Hola ${i.name}. ` : "";
  const role = ROLE_NOTE[i.role] ? i.role : "edit";
  const small = (t: Html | string) => h`<p style="margin:14px 0 0;font-size:13px;line-height:1.5;color:#857d72">${t}</p>`;
  const foot = `No la reenvíes: ${ROLE_FWD[role]}. Vence el ${until}. Si no esperabas este correo, ignóralo.`;
  // Nació de un comentario: el correo ES el comentario (lo resaltado, lo que dijo y «Responder» al hilo).
  if (x.comment?.body) {
    const thread = /^th_[\w-]{4,40}$/.test(String(x.comment.thread || "")) ? `#${x.comment.thread}` : "";
    return fancyMail({
      preheader: `${i.from}: ${cutWords(x.comment.body, 90)}`,
      art: x.art || `${origin}/og/mail-${ROLE_ART[role]}.jpg`,
      who: { name: i.from, verb: h`te mencionó en un comentario`, noAvatar: true }, // su foto va una vez: en el comentario
      note: ROLE_NOTE[role],
      title: i.title,
      body: h`${saidBlock(i.from, cutWords(x.comment.body, 280), x, origin, x.comment.quote)}${small(`Es un documento en vivo: ${ROLE_OWN[role]}`)}`,
      cta: { label: "Responder", url: `${i.url}${thread}` },
      foot,
    });
  }
  const message = x.message ? cutWords(x.message, 500) : "";
  if (message)
    return fancyMail({
      preheader: `${i.from}: ${cutWords(message, 90)}`,
      art: x.art || `${origin}/og/mail-${ROLE_ART[role]}.jpg`,
      who: { name: i.from, verb: ROLE_VERB[role](), noAvatar: true },
      note: ROLE_NOTE[role],
      title: i.title,
      body: h`${saidBlock(i.from, message, x, origin)}${small(`Es un documento en vivo: ${ROLE_OWN[role]}`)}`,
      cta: { label: "Abrir el documento", url: i.url },
      foot,
    });
  return fancyMail({
    preheader: `${i.from} te invitó a «${i.title}»`,
    art: x.art || `${origin}/og/mail-${ROLE_ART[role]}.jpg`,
    who: { name: i.from, avatar: x.who?.avatar, color: x.who?.color, verb: ROLE_VERB[role]() },
    note: ROLE_NOTE[role],
    title: i.title,
    body: para(h`${hello}${ROLE_LEDE[role]} Esta liga es ${strong("sólo tuya")}: ${ROLE_OWN[role]}`, true),
    cta: { label: "Abrir el documento", url: i.url },
    foot: `No la reenvíes: ${ROLE_FWD[role]}. Vence el ${until}. Si no esperabas este correo, ignóralo.`,
  });
}

async function sendInvite(i: LiveDocInvite, x: MailExtras = {}): Promise<void> {
  const subject = x.comment?.body ? `${i.from} te mencionó en «${i.title}»` : `${i.from} te invitó a «${i.title}»`;
  await sendTransactional({ to: i.to, subject, html: inviteHtml(i, x), from: fancySender(i.from), replyTo: safeReplyTo(x.replyTo) });
}

/** Invitaciones a la hora: tope por documento para que una liga compartida no sirva para mandar spam. */
const INVITES_PER_HOUR = 20;
const inviteLog = new Map<string, number[]>();

/**
 * Invitación pedida DESDE EL EDITOR (la app de la célula la firma con LIVE_DOCS_SECRET). El documento
 * tiene dueño en EasyBits; se invita a su nombre y con la misma pieza que usan REST/MCP/CLI.
 */
/** Descarga pedida desde el editor de la célula (firmada): EasyBits lee el documento y lo convierte. */
export async function exportFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; format: string; at: number; brand?: { text?: string; url?: string }; html?: unknown };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  if (!isExportFormat(b.format)) throw bad("format: pdf | docx | xlsx | csv");
  const d = await cellDoc(String(b.doc));
  const snap = await liveDocsClient().get(d.cellDocId);
  // `brand`: la app pide marca de agua (p. ej. FancyFiles en su plan gratis); la decide la app, no EasyBits.
  const brand = b.brand?.text ? { text: String(b.brand.text).slice(0, 60), url: /^https:\/\//.test(String(b.brand.url)) ? String(b.brand.url).slice(0, 120) : undefined } : undefined;
  // PDF con el HTML que pintó la célula (firmado con el resto del cuerpo): EasyBits sólo lo imprime.
  if (b.format === "pdf" && typeof b.html === "string" && b.html && Buffer.byteLength(b.html) <= PRINT_HTML_MAX)
    return exportHtmlPdf({ title: snap.title || d.title, html: b.html }, { brand, images: await privateImages(d, b.html) });
  const markdown = snap.markdown ?? "";
  return exportLiveDoc({ title: snap.title || d.title, markdown, blocks: snap.blocks }, b.format as ExportFormat, { brand, images: await privateImages(d, markdown) });
}

/**
 * Las imágenes de un documento viven y mueren con él: `uploadFromCell` las nombra `doc-<id>-…` y al borrar
 * el documento se borran de verdad (sin papelera). Mientras el documento exista se quedan aunque ya no
 * aparezcan en el texto: el historial puede volver a mostrarlas.
 */
export async function purgeDocImages(ownerId: string, cellDocId: string): Promise<number> {
  const id = String(cellDocId).replace(/[^\w]/g, "");
  if (!id) return 0;
  const ctx = await ownerContext(ownerId);
  if (!ctx) return 0;
  // `doc-<id>-nombre.png` o, si el nombre quedó vacío al limpiarlo, `doc-<id>.png`; nunca `doc-<id>x…` (otro documento).
  const files = (await db.file.findMany({ where: { ownerId, name: { startsWith: `doc-${id}` } }, select: { id: true, name: true } })).filter((f) =>
    /^[-.]/.test(f.name.slice(`doc-${id}`.length)),
  );
  const { bulkDeleteFiles } = await import("./operations");
  for (let i = 0; i < files.length; i += 100) {
    await bulkDeleteFiles(ctx, files.slice(i, i + 100).map((f) => f.id), { permanent: true });
  }
  return files.length;
}

/** La célula avisa (firmado) que borró un documento: se van sus imágenes y, si tenía fila, la fila. */
export async function purgeFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; at: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  const d = await cellDoc(String(b.doc));
  const purged = await purgeDocImages(d.ownerId, d.cellDocId);
  if (!d.id.startsWith("cell:")) await db.liveDoc.delete({ where: { id: d.id } }).catch(() => {});
  return { purged };
}

const IMAGE_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** El tipo real por sus primeros bytes (el encabezado lo pone quien sube: no se le cree). */
export function imageTypeOf(b: Buffer): string | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (b.length >= 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

/**
 * Imagen que alguien sube desde el editor: la célula firma {doc, type, size, sha256, at} y manda los bytes.
 * Se guarda en Archivos del DUEÑO del documento (pública por CDN, como cualquier imagen que se comparte).
 */
export async function uploadFromCell(bytes: Buffer, metaRaw: string | null, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!metaRaw || !(await verifyBody(secret, metaRaw, signature))) throw bad("Firma inválida", 401);
  const m = JSON.parse(metaRaw) as { doc: string; type: string; size: number; sha256: string; name?: string; at: number };
  if (!m.at || Math.abs(Date.now() - m.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  const ext = IMAGE_EXT[m.type];
  if (!ext) throw bad("Sólo imágenes PNG, JPG, GIF o WebP", 415);
  if (bytes.length !== m.size || bytes.length > 10 * 1024 * 1024) throw bad("Tamaño inválido", 400);
  if (createHash("sha256").update(bytes).digest("hex") !== m.sha256) throw bad("La imagen no coincide con la firma", 401);
  if (imageTypeOf(bytes) !== m.type) throw bad("El archivo no es una imagen PNG, JPG, GIF o WebP", 415);
  const d = await cellDoc(String(m.doc));
  const ctx = await ownerContext(d.ownerId);
  if (!ctx) throw bad("Dueño no encontrado", 404);
  // 🔒 Privada (14-dic-2026): en contratos van firmas, INE y comprobantes. La célula la sirve en
  // `fancyfiles.app/f/<doc>/<fileId>` sólo a quien tiene acceso al documento (pide la liga firmada abajo).
  const { url, fileId } = await storeRender(ctx, bytes, m.type, `doc-${d.cellDocId}-${String(m.name || "imagen")}`, ext, { access: "private" });
  return { url, fileId, private: true };
}

/** Igual que `privateImages`, a partir de lo que regresa el servicio (`docId` = id del documento en la célula). */
async function imagesOf(doc: { docId?: string; markdown?: string | null }): Promise<Record<string, string>> {
  if (!doc.docId || !doc.markdown?.includes("/f/")) return {};
  const d = await cellDoc(doc.docId).catch(() => null);
  return d ? privateImages(d, doc.markdown) : {};
}

/** Imágenes privadas que usa el markdown (`https://<app>/f/<doc>/<fileId>`) → liga firmada de 10 min. */
export async function privateImages(d: LiveDoc, markdown: string): Promise<Record<string, string>> {
  const re = new RegExp(`https://[\\w.-]+/f/${d.cellDocId}/([a-f0-9]{24})`, "g");
  const found = [...new Set([...markdown.matchAll(re)].map((m) => m[0]))].slice(0, 40);
  if (!found.length) return {};
  const ctx = await ownerContext(d.ownerId);
  if (!ctx) return {};
  const out: Record<string, string> = {};
  for (const url of found) {
    const f = await docFile(d, url.slice(-24));
    if (f) out[url] = await readUrl(ctx, f, 600);
  }
  return out;
}

/** No borrado. En Mongo `deletedAt: null` NO casa con el campo ausente (archivos nunca borrados). */
const LIVE = [{ deletedAt: null }, { deletedAt: { isSet: false } }];

/** Archivo de la cuenta dueña que pertenece a ESTE documento (lo subió su editor o la migración). */
async function docFile(d: LiveDoc, fileId: string) {
  if (!/^[a-f0-9]{24}$/.test(fileId)) return null;
  const f = await db.file.findFirst({ where: { id: fileId, ownerId: d.ownerId, OR: LIVE } });
  return f && f.name.startsWith(`doc-${d.cellDocId}-`) ? f : null;
}

async function readUrl(ctx: AuthContext, f: { storageKey: string; storageProviderId: string | null; access: string; url: string }, ttl: number) {
  if (f.access === "public" && f.url) return f.url;
  const { getClientForFile, getReadClientForPlatformFile } = await import("../storage");
  const client = f.storageProviderId ? await getClientForFile(f.storageProviderId, ctx.user.id) : getReadClientForPlatformFile(f as never);
  return client.getReadUrl(f.storageKey, ttl);
}

/**
 * Ligas firmadas de lectura para imágenes privadas de un documento. La célula ya revisó que quien pide
 * tiene acceso al documento; aquí se revisa la firma y que cada archivo sea DE ese documento.
 * `ttl` en segundos: 1 h para verlas en el editor, hasta 7 días para exportar o pasar a un agente.
 */
export async function fileUrlsFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; files: string[]; ttl?: number; at: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  const ids = [...new Set((Array.isArray(b.files) ? b.files : []).map(String))].slice(0, 100);
  const ttl = Math.min(7 * 24 * 3600, Math.max(60, Number(b.ttl) || 3600));
  const d = await cellDoc(String(b.doc));
  const ctx = await ownerContext(d.ownerId);
  if (!ctx) throw bad("Dueño no encontrado", 404);
  const urls: Record<string, string> = {};
  for (const id of ids) {
    const f = await docFile(d, id);
    if (f) urls[id] = await readUrl(ctx, f, ttl);
  }
  return { urls, expiresAt: new Date(Date.now() + ttl * 1000).toISOString() };
}

/**
 * Migración a imágenes privadas, en dos pasos que pide la célula:
 *  - copiar (default): copia a privado cada imagen PÚBLICA de la cuenta dueña que usa el documento y regresa
 *    {url → fileId}; la célula cambia la liga en el documento.
 *  - `remove: true`: borra de verdad las públicas que subió el editor de ESE documento (`doc-<id>-…`). Se
 *    corre cuando ningún documento las usa ya. Las que se subieron por otro lado (p. ej. imágenes del blog)
 *    pueden estar en otros sitios y nunca se borran aquí.
 */
export async function privatizeFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; urls: string[]; remove?: boolean; at: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  const d = await cellDoc(String(b.doc));
  const ctx = await ownerContext(d.ownerId);
  if (!ctx) throw bad("Dueño no encontrado", 404);
  const urls = [...new Set((Array.isArray(b.urls) ? b.urls : []).map(String))].slice(0, 50);
  if (b.remove) {
    const { deleteFile } = await import("./operations");
    const removed: string[] = [];
    for (const url of urls) {
      const f = await db.file.findFirst({ where: { url, ownerId: d.ownerId, access: "public", OR: LIVE } });
      if (!f || !f.name.startsWith(`doc-${d.cellDocId}-`)) continue;
      await deleteFile(ctx, f.id, { permanent: true }).then(() => removed.push(f.id)).catch(() => {});
    }
    return { removed };
  }
  const files: Record<string, string> = {};
  const skipped: Record<string, string> = {};
  for (const url of urls) {
    const f = await db.file.findFirst({ where: { url, ownerId: d.ownerId, OR: LIVE } });
    if (!f || !IMAGE_EXT[f.contentType]) {
      skipped[url] = f ? "no es imagen" : "no es de la cuenta dueña";
      continue;
    }
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (!res?.ok) {
      skipped[url] = `descarga ${res?.status ?? "falló"}`;
      continue;
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length || bytes.length > 10 * 1024 * 1024 || imageTypeOf(bytes) !== f.contentType) {
      skipped[url] = "bytes inválidos";
      continue;
    }
    const base = f.name.replace(/\.[a-z0-9]+$/i, "").replace(`doc-${d.cellDocId}-`, "");
    const { fileId } = await storeRender(ctx, bytes, f.contentType, `doc-${d.cellDocId}-${base}`, IMAGE_EXT[f.contentType], { access: "private" });
    files[url] = fileId;
  }
  return { files, skipped };
}

export async function inviteFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; email: string; name?: string; from?: string; role?: string; title?: string; at: number } & MailExtras;
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Invitación vencida", 401);
  const role = b.role === "view" || b.role === "comment" ? b.role : "edit";
  const d = await cellDoc(String(b.doc));
  const now = Date.now();
  const recent = (inviteLog.get(d.id) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= INVITES_PER_HOUR) throw bad("Demasiadas invitaciones en una hora para este documento. Intenta más tarde.", 429);
  inviteLog.set(d.id, [...recent, now]);
  const service = createLiveDocsService({
    client: liveDocsClient(),
    author: () => String(b.from || "Alguien").slice(0, 80),
    list: async () => [],
    find: async () => record(d),
    save: async () => record(d),
    remove: async () => {},
    invite: (i) => sendInvite(i, { who: b.who, art: b.art, replyTo: b.replyTo, comment: cleanComment(b.comment), message: typeof b.message === "string" ? b.message.slice(0, 2000) : undefined }),
  });
  // El título vive en la célula (aquí un doc de la célula sólo se llama «Documento»).
  const title = typeof b.title === "string" && b.title.trim() ? b.title.trim().slice(0, 200) : d.title;
  return service.inviteToDoc({ ...record(d), title }, { to: b.email, name: b.name, role, from: String(b.from || "Alguien").slice(0, 80), fromCell: true });
}

/** El comentario que viene de la célula: texto plano y con tope (se escapa al pintarlo). */
function cleanComment(c: unknown): MailExtras["comment"] {
  if (!c || typeof c !== "object") return undefined;
  const o = c as Record<string, unknown>;
  const body = typeof o.body === "string" ? o.body.trim().slice(0, 4000) : "";
  if (!body) return undefined;
  return { body, quote: typeof o.quote === "string" ? o.quote.trim().slice(0, 600) : undefined, thread: typeof o.thread === "string" ? o.thread.slice(0, 48) : undefined };
}

/** Correos de «te agregaron a un equipo» por remitente y hora (tope anti-spam, como las invitaciones). */
const teamInviteLog = new Map<string, number[]>();

/**
 * La app de la célula (firmada) avisa que alguien te pagó un lugar en su equipo (p. ej. FancyFiles Pro).
 * EasyBits sólo manda el correo: quién paga y quién es Pro lo decide la app.
 */
export async function teamInviteFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { to: string; from?: string; app?: string; url: string; at: number } & MailExtras;
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Invitación vencida", 401);
  const to = String(b.to || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad("Correo inválido");
  if (!/^https:\/\//.test(String(b.url))) throw bad("Liga inválida");
  const from = String(b.from || "Alguien").slice(0, 80);
  const app = String(b.app || "Documentos vivos").slice(0, 40);
  const now = Date.now();
  const recent = (teamInviteLog.get(from) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= 30) throw bad("Demasiadas invitaciones en una hora. Intenta más tarde.", 429);
  teamInviteLog.set(from, [...recent, now]);
  const html = teamInviteHtml({ to, from, app, url: String(b.url), who: b.who, art: b.art });
  await sendTransactional({ to, subject: `${from} te agregó a su equipo en ${app}`, html, from: fancySender(from, app), replyTo: safeReplyTo(b.replyTo) });
  return { ok: true };
}

/** El correo de «te agregaron a un equipo» (separado para probarlo). */
export function teamInviteHtml(b: { to: string; from: string; app: string; url: string } & MailExtras): string {
  return fancyMail({
    preheader: `${b.from} te pagó un lugar en ${b.app} Pro`,
    art: b.art,
    who: { name: b.from, avatar: b.who?.avatar, color: b.who?.color, verb: h`te agregó a su equipo en ${strong(`${b.app} Pro`)}` },
    title: `Ya tienes ${b.app} Pro`,
    body: para(h`Documentos sin límite y exportas sin marca de agua. Lo paga ${strong(b.from)}. Sólo entra con Google con este correo: ${strong(b.to)}.`, true),
    cta: { label: `Entrar a ${b.app}`, url: b.url },
    foot: "Si no esperabas este correo, ignóralo.",
  });
}

/**
 * La célula (firmada) avisa que algo está fallando (muchos 5xx seguidos o el webhook de pagos).
 * El destinatario NO lo elige la célula: va a LIVE_DOCS_ALERT_TO o al primer ADMIN_EMAILS.
 */
export async function alertFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { app?: string; count?: number; windowMin?: number; samples?: { path: string; status: number; error?: string }[]; at: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Aviso vencido", 401);
  const to = (process.env.LIVE_DOCS_ALERT_TO || (process.env.ADMIN_EMAILS || "").split(",")[0] || "").trim();
  if (!to) throw bad("Sin destinatario de alertas", 503);
  const app = String(b.app || "Documentos vivos").slice(0, 40);
  const rows = (b.samples || []).slice(0, 10).map((s) => `<tr><td style="padding:4px 8px;font-family:monospace">${esc(String(s.status))}</td><td style="padding:4px 8px;font-family:monospace">${esc(String(s.path).slice(0, 120))}</td><td style="padding:4px 8px;color:#6b7280">${esc(String(s.error || "").slice(0, 160))}</td></tr>`).join("");
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6f9;font-family:Inter,Arial,sans-serif;color:#1f2328">
<div style="max-width:620px;margin:32px auto;background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:28px">
<h1 style="margin:0 0 10px;font-size:20px">${esc(app)}: ${Number(b.count) || 0} errores en ${Number(b.windowMin) || 5} min</h1>
<p style="margin:0 0 16px;font-size:14px;color:#4b5563">Revisa con <code>ghosty cells logs ${esc(app.toLowerCase())} --errors</code>. No vuelve a avisar en una hora.</p>
<table style="border-collapse:collapse;font-size:13px">${rows}</table></div></body></html>`;
  await sendTransactional({ to, subject: `⚠️ ${app}: ${Number(b.count) || 0} errores en ${Number(b.windowMin) || 5} min`, html });
  return { ok: true };
}

/** Correos de avisos de comentarios por destinatario y hora (tope anti-spam: la célula ya los agrupa). */
const notifyLog = new Map<string, number[]>();
export const NOTIFY_PER_HOUR = 30;
export const NOTIFY_MAX_ITEMS = 20;

type NotifyItem = { kind?: string; actor?: string; actorEmail?: string; avatar?: string; color?: string; quote?: string; excerpt?: string; url?: string };
const NOTIFY_VERB: Record<string, string> = {
  mention: "te mencionó",
  reply: "respondió",
  assigned: "te asignó un comentario",
  resolved: "resolvió un comentario",
};

/** El HTML del resumen (separado para probarlo): todo el texto viene escapado. */
export function notifyHtml(b: { title: string; app: string; url: string; offUrl?: string; art?: string; items: NotifyItem[] }): string {
  const origin = new URL(b.url).origin;
  const rows = b.items.map((it) => {
    const actor = String(it.actor || "Alguien").slice(0, 80);
    const verb = NOTIFY_VERB[String(it.kind)] || "comentó";
    const quote = it.quote ? h`<div style="margin:6px 0 0;padding:2px 0 2px 10px;border-left:3px solid #f5a623;color:#857d72;font-size:13px;line-height:1.5">${String(it.quote).slice(0, 160)}</div>` : null;
    const excerpt = it.excerpt ? h`<div style="margin:6px 0 0;font-size:14.5px;line-height:1.55;color:#16130f">${String(it.excerpt).slice(0, 300)}</div>` : null;
    const link = /^https:\/\//.test(String(it.url || "")) ? h`<a href="${String(it.url)}" style="display:inline-block;margin-top:8px;color:#b8740a;font-size:13px;font-weight:600;text-decoration:none">Abrir el hilo →</a>` : null;
    return h`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;border-top:1px solid #eae6df"><tr>
      <td width="40" valign="top" style="padding:14px 12px 0 0;width:40px">${avatarHtml({ name: actor, avatar: it.avatar, color: it.color }, origin)}</td>
      <td valign="top" style="padding:14px 0 0;font-size:14px;color:#4a443c;line-height:1.45"><b style="color:#16130f">${actor}</b> ${verb}${quote}${excerpt}${link}</td>
    </tr></table>`;
  });
  const first = b.items[0];
  const n = b.items.length;
  const off = b.offUrl && /^https:\/\//.test(b.offUrl) ? h`¿Muchos avisos? <a href="${b.offUrl}" style="color:#857d72">Deja de recibir correos de este documento</a>.` : undefined;
  return fancyMail({
    preheader: n === 1 ? `${String(first.actor || "Alguien").slice(0, 60)} ${NOTIFY_VERB[String(first.kind)] || "comentó"}: ${String(first.excerpt || "").slice(0, 90)}` : `${n} avisos nuevos en «${b.title}»`,
    art: b.art,
    title: b.title,
    body: h`<p style="margin:8px 0 0;font-size:15px;line-height:1.6;color:#4a443c">${n === 1 ? "Un aviso nuevo" : `${n} avisos nuevos`} en este documento.</p>${rows}`,
    cta: { label: "Abrir el documento", url: b.url },
    foot: off,
  });
}

/**
 * La célula (firmada) manda el resumen de avisos de comentarios de UNA persona en UN documento (menciones,
 * respuestas, asignaciones, resueltos). La célula decide a quién y agrupa; aquí sólo se valida y se manda.
 */
export async function notifyFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { to?: string; title?: string; app?: string; url?: string; offUrl?: string; art?: string; items?: NotifyItem[]; at?: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Aviso vencido", 401);
  const to = String(b.to || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad("Correo inválido");
  if (!/^https:\/\//.test(String(b.url))) throw bad("Liga inválida");
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, NOTIFY_MAX_ITEMS);
  if (!items.length) throw bad("Sin avisos");
  const now = Date.now();
  const recent = (notifyLog.get(to) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= NOTIFY_PER_HOUR) throw bad("Demasiados avisos en una hora para este correo", 429);
  notifyLog.set(to, [...recent, now]);
  const title = String(b.title || "Sin título").slice(0, 200);
  const app = String(b.app || "Documentos vivos").slice(0, 40);
  const html = notifyHtml({ title, app, url: String(b.url), offUrl: b.offUrl, art: b.art, items });
  const first = items[0];
  const subject = items.length === 1
    ? `${String(first.actor || "Alguien").slice(0, 60)} ${NOTIFY_VERB[String(first.kind)] || "comentó"} en «${title.slice(0, 80)}»`
    : `${items.length} avisos nuevos en «${title.slice(0, 80)}»`;
  // Una sola persona detrás de todos los avisos: va como remitente (y Reply-To si la célula mandó su correo).
  const actors = new Set(items.map((it) => String(it.actor || "")));
  const one = actors.size === 1 ? String(first.actor || "") : "";
  const emails = new Set(items.map((it) => safeReplyTo(it.actorEmail) || ""));
  await sendTransactional({ to, subject, html, from: fancySender(one, app), replyTo: one && emails.size === 1 ? safeReplyTo(first.actorEmail) : undefined });
  return { ok: true, sent: items.length };
}
