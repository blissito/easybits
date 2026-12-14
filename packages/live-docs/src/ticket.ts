// Ticket firmado `<payloadB64Url>.<sigB64Url>` (HMAC-SHA256 con SECRET). Lo firma EasyBits
// (`app/.server/core/liveDocOperations.ts`, mismo formato) y lo verifica la app sin llamar a nadie.
//   role `admin` + doc `*` = el servidor de EasyBits (crear, programar, leer todo).
//   role `edit` / `comment` / `view` = una liga del documento (`comment` comenta sin editar). `view` es sólo lectura y se aplica AQUÍ.

export type Role = "admin" | "edit" | "comment" | "view";
export interface Ticket {
  doc: string;
  role: Role;
  exp: number;
  /** Quién (para el autor de los cambios). En una liga personal, su correo. */
  sub?: string;
  /** Nombre fijo de quien recibió una liga personal. */
  name?: string;
  /** `personal` = liga enviada al correo de `sub`: quien la abre queda registrado como esa persona.
   *  `account` = alguien con sesión de Google que abrió una liga general: es su correo verificado, pero
   *  entra según el acceso general del documento (como Google Docs).
   *  `agent` = liga MCP de un agente (sólo vale en `/mcp`; se revoca por `jti`). */
  via?: "personal" | "agent" | "account";
  /** Id de la liga de agente (para revocarla). */
  jti?: string;
}

const enc = new TextEncoder();
const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

async function key(secret: string) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

export async function signTicket(secret: string, t: Ticket): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify(t)));
  const sig = await crypto.subtle.sign("HMAC", await key(secret), enc.encode(payload));
  return `${payload}.${b64url(sig)}`;
}

export async function verifyTicket(secret: string, token: string | null, doc: string): Promise<Ticket | null> {
  if (!secret || !token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(payload));
  } catch {
    return null;
  }
  if (!ok) return null;
  let t: Ticket;
  try {
    t = JSON.parse(new TextDecoder().decode(fromB64url(payload)));
  } catch {
    return null;
  }
  if (!t?.doc || !t.role || !t.exp || t.exp < Math.floor(Date.now() / 1000)) return null;
  if (t.doc !== "*" && t.doc !== doc) return null;
  if (t.doc === "*" && t.role !== "admin") return null;
  return t;
}

/** Documento al que dice ir un ticket, SIN verificar (sólo para luego llamar a `verifyTicket`). */
export function ticketDoc(token: string | null): string | null {
  try {
    return JSON.parse(new TextDecoder().decode(fromB64url(String(token).split(".")[0]))).doc ?? null;
  } catch {
    return null;
  }
}

/** Verifica la firma de un cuerpo (lado EasyBits: callbacks e invitaciones que manda la app). */
export async function verifyBody(secret: string, body: string, sig: string | null): Promise<boolean> {
  if (!secret || !sig) return false;
  try {
    return await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(body));
  } catch {
    return false;
  }
}

/** Firma de un cuerpo (callback de alarmas hacia EasyBits). */
export async function signBody(secret: string, body: string): Promise<string> {
  return b64url(await crypto.subtle.sign("HMAC", await key(secret), enc.encode(body)));
}

/** Sesión de FancyFiles (cookie `ff_session`): quién entró con Google. Mismo formato y HMAC que el ticket. */
export interface Session {
  /** Llave de su instancia (`user:<u>`). */
  u: string;
  email: string;
  name?: string;
  exp: number;
}

export async function signSession(secret: string, s: Session): Promise<string> {
  const payload = b64url(enc.encode(JSON.stringify({ ...s, k: "session" })));
  const sig = await crypto.subtle.sign("HMAC", await key(secret), enc.encode(payload));
  return `${payload}.${b64url(sig)}`;
}

export async function verifySession(secret: string, token: string | null | undefined): Promise<Session | null> {
  if (!secret || !token) return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await key(secret), fromB64url(sig), enc.encode(payload));
    if (!ok) return null;
    const s = JSON.parse(new TextDecoder().decode(fromB64url(payload))) as Session & { k?: string };
    // `k` separa sesiones de tickets: un ticket de documento nunca sirve como sesión (y al revés no tiene u/email).
    if (s.k !== "session" || !s.u || !s.email || typeof s.exp !== "number" || s.exp < Math.floor(Date.now() / 1000)) return null;
    return { u: s.u, email: s.email, name: s.name, exp: s.exp };
  } catch {
    return null;
  }
}
