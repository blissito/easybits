// Servicio de documentos vivos «por cuenta»: lo que usan REST, MCP y CLI de una app. Todo lo propio
// de la app (de quién es cada documento, límites del plan, el nombre de quien escribe) entra por el
// ADAPTADOR; el núcleo no importa ni base de datos ni sesión.
import type { LiveDocsClient, EditInput, ScheduleInput, ShareLink } from "./client";
import type { Block } from "./blocks";
import { accessFor, isAccess, type Access } from "./access";

/** Lo que la app necesita para mandar una invitación personal (la liga va SÓLO al correo). */
export interface LiveDocInvite {
  to: string;
  name: string;
  url: string;
  title: string;
  role: "edit" | "comment" | "view";
  expiresAt: string;
  /** Quién invita, como lo ve quien recibe. */
  from: string;
}

/** Un documento visto por la app: `id` es el SUYO (p. ej. un ObjectId), `docId` el de la célula. */
export interface LiveDocRecord {
  id: string;
  docId: string;
  title: string;
  createdAt?: string | Date;
  updatedAt?: string | Date;
}

export interface LiveDocsAdapter {
  client: LiveDocsClient;
  /** Nombre que firma los cambios de esta cuenta (lo ven los demás en el documento). */
  author(): string;
  /** Correo verificado del dueño de la cuenta: `open` le da su propia liga personal (no anónima). */
  ownerEmail?(): string | undefined;
  /** Documentos de la cuenta. */
  list(): Promise<LiveDocRecord[]>;
  /** Busca por id o título SÓLO entre los de la cuenta. `null` si no es suyo o no existe. */
  find(ref: string): Promise<LiveDocRecord | null>;
  /** Antes de crear: lanza si el plan no da para otro. */
  assertCanCreate?(): Promise<void>;
  /** Guarda que el documento es de la cuenta. */
  save(doc: { docId: string; title: string }): Promise<LiveDocRecord>;
  rename?(id: string, title: string): Promise<void>;
  touch?(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Manda la liga personal por correo (sin esto no hay invitaciones). */
  invite?(input: LiveDocInvite): Promise<void>;
  /** Exporta a PDF, Word, Excel o CSV y regresa dónde descargarlo (sin esto no hay exportar). */
  exportDoc?(doc: { title: string; markdown: string; blocks?: Block[] }, format: "pdf" | "docx" | "xlsx" | "csv"): Promise<unknown>;
  /** Cómo se le dice al que llama que algo no existe (cada app tiene su error HTTP). */
  notFound?(message: string): Error;
}

const pub = (d: LiveDocRecord) => ({ id: d.id, title: d.title, createdAt: d.createdAt, updatedAt: d.updatedAt });

export function createLiveDocsService(a: LiveDocsAdapter) {
  const missing = (msg = "Documento vivo no encontrado") => (a.notFound ? a.notFound(msg) : Object.assign(new Error(msg), { status: 404 }));
  const owned = async (ref: string) => {
    const d = await a.find(ref);
    if (!d) throw missing();
    return d;
  };

  async function invite(d: LiveDocRecord, input: { to: string; name?: string; role?: "edit" | "comment" | "view"; days?: number; from: string; fromCell?: boolean }): Promise<InviteResult> {
    if (!a.invite) throw Object.assign(new Error("Esta app no manda invitaciones por correo"), { status: 501 });
    const to = String(input.to).trim().toLowerCase();
    const name = String(input.name || "").trim().slice(0, 80) || to.split("@")[0];
    const link = await a.client.shareLink(d.docId, { email: to, name, role: input.role, days: input.days });
    await a.invite({ to, name, url: link.url, title: d.title, role: link.role, expiresAt: link.expiresAt, from: input.from });
    // Desde el editor la registra la célula; desde API/MCP/CLI, aquí (si falla, el correo ya salió).
    if (!input.fromCell) await a.client.registerInvite(d.docId, { email: to, name, from: input.from }).catch(() => {});
    return { invited: to, name, role: link.role, expiresAt: link.expiresAt };
  }

  return {
    /** Invitación pedida desde el editor (la app ya verificó la firma de la célula). */
    inviteToDoc: invite,

    async list() {
      return (await a.list()).map(pub);
    },

    /**
     * `access` = quién entra con una liga anónima: `edit` (default, regresa la liga para editar), `view`
     * (regresa liga de sólo lectura) o `invited` (sin liga: sólo invitaciones personales, para contratos).
     */
    async create(input: { title?: string; markdown?: string; access?: Access }) {
      await a.assertCanCreate?.();
      const title = String(input.title || "Sin título").trim().slice(0, 200) || "Sin título";
      const access: Access = isAccess(input.access) ? input.access : "edit";
      const snap = await a.client.create({ title, markdown: input.markdown ?? "", author: a.author(), access, owner: a.ownerEmail?.() });
      const rec = await a.save({ docId: snap.id, title });
      const share = access === "invited" ? null : await a.client.shareLink(snap.id, { role: access });
      return { ...pub(rec), rev: snap.rev, blocks: snap.blocks, access, share };
    },

    async get(ref: string) {
      const d = await owned(ref);
      const snap = await a.client.get(d.docId);
      return { ...pub(d), title: snap.title, rev: snap.rev, blocks: snap.blocks, markdown: snap.markdown };
    },

    async edit(ref: string, input: EditInput) {
      const d = await owned(ref);
      const r = await a.client.edit(d.docId, input, a.author());
      const title = typeof input.title === "string" && input.title.trim() ? input.title.trim().slice(0, 200) : undefined;
      if (title) await a.rename?.(d.id, title);
      else await a.touch?.(d.id);
      return { ...pub(d), ...(title ? { title } : {}), ...r };
    },

    /**
     * Liga del documento. Con `to` (correo) es una INVITACIÓN personal: la liga se manda a ese correo y
     * no se regresa, así lo que escriba quien la abra queda a nombre de esa persona (verificado).
     */
    async share(
      ref: string,
      input: { role?: "edit" | "view"; days?: number; to?: string; name?: string; access?: Access } = {},
    ): Promise<(ShareLink & { access: Access }) | InviteResult | { access: Access }> {
      const d = await owned(ref);
      // Sólo cambiar el acceso general (p. ej. cerrar el documento a las ligas anónimas).
      if (input.access !== undefined && !input.to) {
        if (!isAccess(input.access)) throw new Error("access: invited | view | edit");
        return a.client.setAccess(d.docId, input.access);
      }
      if (!input.to) {
        // Pedir una liga es abrirla: si el acceso general estaba más cerrado, se sube al rol pedido.
        const role = input.role === "view" ? "view" : "edit";
        const { access: current } = await a.client.access(d.docId);
        const access = accessFor(current, role);
        if (access !== current) await a.client.setAccess(d.docId, access);
        return { ...(await a.client.shareLink(d.docId, input)), access };
      }
      return invite(d, { to: input.to, name: input.name, role: input.role, days: input.days, from: a.author() });
    },

    /**
     * Abrir el documento como su dueño: liga personal a su nombre (cuenta como verificado y NO cambia el
     * acceso general). Pedir una liga anónima para uno mismo abriría el documento a cualquiera con ella.
     */
    async open(ref: string) {
      const d = await owned(ref);
      const email = a.ownerEmail?.();
      if (!email) throw new Error("Sin correo de la cuenta: comparte con `share` para obtener una liga");
      // Documentos de antes de mandar `owner` al crear: se anota ahora (si ya tiene dueño, no cambia).
      await a.client.claimOwner(d.docId, email).catch(() => null);
      return { ...pub(d), ...(await a.client.shareLink(d.docId, { email, name: a.author(), role: "edit" })) };
    },

    /** El documento como archivo: pdf, docx (Word), xlsx (Excel, una hoja por tabla) o csv (las tablas). */
    async export(ref: string, input: { format?: string } = {}) {
      const d = await owned(ref);
      const format = input.format;
      if (format !== "pdf" && format !== "docx" && format !== "xlsx" && format !== "csv") throw new Error("format: pdf | docx | xlsx | csv");
      if (!a.exportDoc) throw new Error("Exportar no está disponible aquí");
      const snap = await a.client.get(d.docId);
      return { ...pub(d), format, ...((await a.exportDoc({ title: snap.title || d.title, markdown: snap.markdown ?? "", blocks: snap.blocks }, format)) as object) };
    },

    /** Revisiones (quién cambió qué y cuándo); con `evidence`, la bitácora completa con su cadena de hashes. */
    async history(ref: string, input: { evidence?: boolean } = {}) {
      const d = await owned(ref);
      if (input.evidence) return a.client.evidence(d.docId);
      return { ...pub(d), ...(await a.client.history(d.docId)) };
    },

    async schedule(ref: string, input: ScheduleInput) {
      const d = await owned(ref);
      return a.client.schedule(d.docId, input);
    },

    async alarms(ref: string) {
      const d = await owned(ref);
      return a.client.alarms(d.docId);
    },

    async unschedule(ref: string, alarmId: string) {
      const d = await owned(ref);
      return a.client.deleteAlarm(d.docId, alarmId);
    },

    async delete(ref: string) {
      const d = await owned(ref);
      await a.client.delete(d.docId).catch((e: { status?: number }) => {
        if (e?.status !== 404) throw e;
      });
      await a.remove(d.id);
      return { ok: true as const, id: d.id };
    },
  };
}

export interface InviteResult {
  invited: string;
  name: string;
  role: "edit" | "comment" | "view";
  expiresAt: string;
}

export type LiveDocsService = ReturnType<typeof createLiveDocsService>;
