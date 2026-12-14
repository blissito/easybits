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
import { db } from "../db";
import type { AuthContext } from "../apiAuth";
import { requireScope } from "../apiAuth";
import { getUserPlan, type PlanKey } from "~/lib/plans";
import { exportLiveDoc, isExportFormat, type ExportFormat } from "./liveDocExport";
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
      const f = await exportLiveDoc(doc, format);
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
      return exportLiveDoc({ title: doc.title, markdown: doc.markdown ?? "" }, format);
    }),
    inviteToDoc: scoped("WRITE", service.inviteToDoc),
    schedule: scoped("WRITE", service.schedule),
    alarms: scoped("READ", service.alarms),
    unschedule: scoped("WRITE", service.unschedule),
    delete: scoped("DELETE", service.delete),
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** El correo de invitación: la liga personal va SÓLO aquí (nunca regresa a quien invita). */
async function sendInvite(i: LiveDocInvite): Promise<void> {
  const until = new Date(i.expiresAt).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" });
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6f9;font-family:Inter,Arial,sans-serif;color:#1f2328">
<div style="max-width:520px;margin:32px auto;background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:28px">
<p style="margin:0 0 6px;color:#6b7280;font-size:14px">Hola ${esc(i.name)},</p>
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3">${esc(i.from)} te invitó a ${i.role === "view" ? "ver" : "llenar"} «${esc(i.title)}»</h1>
<p style="margin:0 0 22px;font-size:15px;line-height:1.6">Es un documento en vivo: lo editan juntos en tiempo real. Esta liga es <b>sólo tuya</b>: todo lo que escribas quedará registrado a tu nombre, con fecha y hora.</p>
<a href="${esc(i.url)}" style="display:inline-block;background:#1d6fe0;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:10px">Abrir el documento</a>
<p style="margin:22px 0 0;color:#6b7280;font-size:12.5px;line-height:1.5">No la reenvíes: quien la abra escribirá como tú. Vence el ${esc(until)}. Si no esperabas este correo, ignóralo.</p>
</div></body></html>`;
  await sendTransactional({ to: i.to, subject: `${i.from} te invitó a «${i.title}»`, html });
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
  const b = JSON.parse(rawBody) as { doc: string; format: string; at: number; brand?: { text?: string; url?: string } };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Petición vencida", 401);
  if (!isExportFormat(b.format)) throw bad("format: pdf | docx | xlsx | csv");
  const d = await cellDoc(String(b.doc));
  const snap = await liveDocsClient().get(d.cellDocId);
  // `brand`: la app pide marca de agua (p. ej. FancyFiles en su plan gratis); la decide la app, no EasyBits.
  const brand = b.brand?.text ? { text: String(b.brand.text).slice(0, 60), url: /^https:\/\//.test(String(b.brand.url)) ? String(b.brand.url).slice(0, 120) : undefined } : undefined;
  return exportLiveDoc({ title: snap.title || d.title, markdown: snap.markdown ?? "" }, b.format as ExportFormat, { brand });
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
  const { url, fileId } = await storeRender(ctx, bytes, m.type, `doc-${d.cellDocId}-${String(m.name || "imagen")}`, ext);
  return { url, fileId };
}

export async function inviteFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as { doc: string; email: string; name?: string; from?: string; at: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Invitación vencida", 401);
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
    invite: sendInvite,
  });
  return service.inviteToDoc(record(d), { to: b.email, name: b.name, role: "edit", from: String(b.from || "Alguien").slice(0, 80), fromCell: true });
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
  const b = JSON.parse(rawBody) as { to: string; from?: string; app?: string; url: string; at: number };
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
  const html = `<!doctype html><html><body style="margin:0;background:#f3f6f9;font-family:Inter,Arial,sans-serif;color:#1f2328">
<div style="max-width:520px;margin:32px auto;background:#fff;border:1px solid #e6e8eb;border-radius:14px;padding:28px">
<h1 style="margin:0 0 14px;font-size:22px;line-height:1.3">${esc(from)} te agregó a su equipo en ${esc(app)}</h1>
<p style="margin:0 0 22px;font-size:15px;line-height:1.6">Ya tienes ${esc(app)} Pro: documentos sin límite y exportas sin marca de agua. Lo paga ${esc(from)}. Sólo entra con Google con este correo (<b>${esc(to)}</b>).</p>
<a href="${esc(String(b.url))}" style="display:inline-block;background:#16130f;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:999px">Entrar a ${esc(app)}</a>
<p style="margin:22px 0 0;color:#6b7280;font-size:12.5px;line-height:1.5">Si no esperabas este correo, ignóralo.</p>
</div></body></html>`;
  await sendTransactional({ to, subject: `${from} te agregó a su equipo en ${app}`, html });
  return { ok: true };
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
