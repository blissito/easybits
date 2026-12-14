// Esquema del SQLite de la célula (Drizzle, migraciones versionadas en cell/drizzle).
// Cada fila lleva `doc`: así el mismo esquema sirve en una instancia por documento (escala horizontal:
// `getByName(docId)`) o en una sola instancia con muchos documentos (wrangler dev / respaldo).
import { customType, index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/** BLOB ⇄ Uint8Array (SqlStorage regresa ArrayBuffer). */
const bytes = customType<{ data: Uint8Array; driverData: ArrayBuffer | Uint8Array }>({
  dataType: () => "blob",
  toDriver: (v) => v,
  fromDriver: (v) => (v instanceof Uint8Array ? v : new Uint8Array(v)),
});

export const docs = sqliteTable("docs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  rev: integer("rev").notNull().default(0),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
  /** JSON: nombres de quienes escribieron (para «X con A y B»). */
  authors: text("authors").notNull().default("[]"),
  /** Acceso general de las ligas anónimas: invited | view | edit. */
  access: text("access").notNull().default("edit"),
  /** En la papelera desde (ms): nadie lo abre; una alarma lo borra del todo a los 7 días. */
  trashedAt: integer("trashed_at"),
});

/** Estado del Y.Doc: un update por fila, compactado cada tanto. */
export const yupdates = sqliteTable(
  "yupdates",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    doc: text("doc").notNull(),
    data: bytes("data").notNull(),
  },
  (t) => [index("yupdates_doc").on(t.doc, t.seq)],
);

/** Bitácora de autoría: nunca se borra ni se compacta; cada fila encadena el hash de la anterior. */
export const edits = sqliteTable(
  "edits",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    doc: text("doc").notNull(),
    at: integer("at").notNull(),
    who: text("who").notNull(),
    name: text("name").notNull(),
    via: text("via").notNull(),
    ip: text("ip"),
    ua: text("ua"),
    ins: integer("ins").notNull(),
    del: integer("del").notNull(),
    data: bytes("data").notNull(),
    dataHash: text("data_hash").notNull(),
    hash: text("hash").notNull(),
  },
  (t) => [index("edits_doc").on(t.doc, t.seq)],
);

/** clientID de Yjs → identidad que lo usó primero. */
export const yclients = sqliteTable(
  "yclients",
  {
    doc: text("doc").notNull(),
    client: integer("client").notNull(),
    who: text("who").notNull(),
    name: text("name").notNull(),
    via: text("via").notNull(),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.doc, t.client] })],
);

/** Estado completo cada N eslabones, para reconstruir versiones rápido. */
export const checkpoints = sqliteTable(
  "checkpoints",
  {
    doc: text("doc").notNull(),
    seq: integer("seq").notNull(),
    state: bytes("state").notNull(),
  },
  (t) => [primaryKey({ columns: [t.doc, t.seq] })],
);

/** Invitaciones personales y su estado (invitado / abrió / escribió). */
export const invites = sqliteTable(
  "invites",
  {
    doc: text("doc").notNull(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    invitedBy: text("invited_by"),
    invitedAt: integer("invited_at"),
    openedAt: integer("opened_at"),
    wroteAt: integer("wrote_at"),
  },
  (t) => [primaryKey({ columns: [t.doc, t.email] })],
);

/**
 * Despertadores que la instancia default (el reloj) guarda para los documentos cuya instancia no pudo
 * poner su propia alarma. Al vencer, el reloj llama `/wake` en la instancia del documento.
 */
export const wakeups = sqliteTable("wakeups", {
  doc: text("doc").primaryKey(),
  at: integer("at").notNull(),
});

/** Alarmas de cada documento (en su instancia). */
export const alarms = sqliteTable(
  "alarms",
  {
    id: text("id").primaryKey(),
    doc: text("doc").notNull(),
    at: integer("at").notNull(),
    everyS: integer("every_s"),
    action: text("action").notNull(),
    lastError: text("last_error"),
  },
  (t) => [index("alarms_at").on(t.at), index("alarms_doc").on(t.doc)],
);

/**
 * Usuarios de FancyFiles: cada uno en su propia instancia `user:<sha256(correo) corto>` (nunca el correo
 * crudo en el nombre: sale en registros y paneles). Una fila por instancia.
 */
export const users = sqliteTable("users", {
  email: text("email").primaryKey(),
  name: text("name"),
  picture: text("picture"),
  createdAt: integer("created_at").notNull(),
  lastLoginAt: integer("last_login_at").notNull(),
  /** Cobro (Stripe, cuenta de fixtergeek): lo escribe el webhook. */
  stripeCustomerId: text("stripe_customer_id"),
  subId: text("sub_id"),
  subStatus: text("sub_status"),
  periodEnd: integer("period_end"),
  /** Lugares pagados (quantity de la suscripción): el dueño ocupa uno, el resto es para su equipo. */
  seats: integer("seats"),
  /** Si alguien más le paga: el `u` del dueño del equipo y su nombre (para «Pro por el equipo de X»). */
  teamOf: text("team_of"),
  teamOfName: text("team_of_name"),
});

/** Equipo del dueño (en SU instancia): a quién le paga Pro. El lugar lo da el correo; `u` = userKey(correo). */
export const teamMembers = sqliteTable("team_members", {
  email: text("email").primaryKey(),
  u: text("u").notNull(),
  addedAt: integer("added_at").notNull(),
});

/** Índice global de cuentas (sólo en la instancia `index:signups`): para ver quién se dio de alta. */
export const signups = sqliteTable("signups", {
  email: text("email").primaryKey(),
  u: text("u").notNull(),
  name: text("name"),
  createdAt: integer("created_at").notNull(),
  lastLoginAt: integer("last_login_at").notNull(),
  logins: integer("logins").notNull().default(1),
});

/**
 * «Compartidos conmigo» (instancia `index:signups`): se escribe al invitar por correo (como Drive: aparece
 * en cuanto la persona entra con ese correo, sin haber abierto la liga) y al abrir una liga general con sesión.
 */
export const shares = sqliteTable(
  "shares",
  {
    email: text("email").notNull(),
    doc: text("doc").notNull(),
    /** invite = invitación por correo (entra verificado); link = abrió una liga general (entra según el acceso). */
    via: text("via").notNull(),
    role: text("role").notNull().default("edit"),
    by: text("by"),
    at: integer("at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.email, t.doc] }), index("shares_email").on(t.email, t.at)],
);

/** Documentos de ese usuario (el índice para «Mis documentos»; el documento vive en `doc:<id>`). */
export const userDocs = sqliteTable("user_docs", {
  doc: text("doc").primaryKey(),
  title: text("title").notNull(),
  role: text("role").notNull().default("owner"),
  createdAt: integer("created_at").notNull(),
  /** En la papelera desde (ms); no cuenta para el límite gratis. */
  trashedAt: integer("trashed_at"),
});

/** Límites de uso (ventana fija): llave → cuántas veces en la ventana que empezó en `window` (ms). */
export const rate = sqliteTable("rate", {
  key: text("key").primaryKey(),
  window: integer("window").notNull(),
  n: integer("n").notNull(),
});
