/**
 * Documentos vivos de EasyBits como app de Ghosty Células (FancyFiles: `fancyfiles.app`).
 *
 * API (Bearer = ticket firmado por EasyBits; también `?t=` para el visor y el WebSocket):
 *   POST   /api/docs                    admin   {title, markdown? | blocks?} → documento
 *   GET    /api/docs/:id                todos   → {id, title, rev, blocks, markdown}
 *   PATCH  /api/docs/:id                edit    {ops, baseRev?, title?}
 *   DELETE /api/docs/:id                admin
 *   GET    /api/docs/:id/alarms         todos   · POST admin {at|every_s, action} · DELETE /alarms/:aid admin
 *   POST   /api/docs/:id/share          edit    {role: "view"|"edit"} → {url} (una liga igual o menor a la tuya)
 *   POST   /api/docs/:id/upload         edit    (bytes de una imagen) → {url} en Archivos de EasyBits
 *   POST   /api/docs/:id/invite         edit    {email, name, from?} → EasyBits manda la liga personal a ese correo
 *   GET    /api/docs/:id/invites        edit    → invitados con estado · POST admin {email, name, from} (lo registra EasyBits)
 *   GET    /api/docs/:id/authors        todos   → quién es cada clientID (para pintar quién escribió)
 *   GET    /api/docs/:id/history        edit    → revisiones · /compare?from=&to= · /evidence (bitácora)
 *   GET    /api/docs/:id/ws?t=          edit/view (WebSocket: presencia, cursores, edición)
 *   GET    /d/:id?t=                    el editor (HTML) · /assets/client.js su código
 *   GET/POST /api/docs/:id/agents      verificado → ligas MCP de agentes · DELETE /agents/:jti la revoca
 *   POST   /mcp/<ticket> | /mcp        MCP (Streamable HTTP) de UN documento para un agente (Bearer o en la ruta)
 */
import { normalizeBlock, newId, type Block } from "../src/blocks";
// El editor del navegador (TipTap + Yjs), empaquetado por build.mjs.
import { CLIENT_JS, CLIENT_VERSION } from "virtual:client";
import { Docs } from "./doc-do";
import { clockInstance, docInstance, indexInstance, userInstance, userKey, type Namespace } from "./instances";
import { tooMany, type Hit, type LimitName } from "./limits";
import { pageHtml } from "./page";
import { adminUsersHtml, docsHtml, landingHtml, planHtml } from "./landing";
import { privacyHtml, termsHtml } from "./legal";
import { cookie, finishGoogle, publicOrigin, SESSION_COOKIE, startGoogle, type GoogleEnv } from "./google";

import { signBody, signTicket, ticketDoc, verifySession, verifyTicket, type Session, type Ticket } from "../src/ticket";
import { handleAgentMcp } from "./mcp";
import { textHash, toMatches } from "./spell";
// 25 avatares de robot (una sola imagen 5×5 hecha con MAI Flash); cada agente nuevo toma uno al azar.
import ROBOTS from "./robots.webp";
import PEOPLE from "./people.webp";
import SCENE from "./scene.webp";
import { canCreate, checkoutUrl, currencyFor, isPro, type Currency, MAX_SEATS, planUpdateFromEvent, portalUrl, seatsOf, setSeats, verifyEvent, type BillingEnv, type Plan } from "./billing";
import { accessFor, isAccess, type Access } from "../src/access";

export { Docs };

export type Env = {
  /** Namespace del DO de la app: `getByName(n)` da una instancia con su propio SQLite (una por documento). */
  STATE?: Namespace;
  /** Nombre viejo del binding en `wrangler dev`. */
  LOCAL_STATE?: Namespace;
  SECRET: string;
  CALLBACK_URL?: string;
  /** Ortografía: credencial de partner de Ghosty Studio (gpk_/gps_) y su host. */
  GS_CHECK_KEY?: string;
  GS_CHECK_SECRET?: string;
  GS_URL?: string;
  /** Correos con acceso al panel /admin/users (separados por coma). */
  ADMIN_EMAILS?: string;
  /** Donde EasyBits recibe invitaciones firmadas. Default: el origen de CALLBACK_URL + /api/v2/live-docs/invite. */
  INVITE_URL?: string;
  EXPORT_URL?: string;
  /** Donde EasyBits recibe imágenes firmadas. Default: origen de CALLBACK_URL + /api/v2/live-docs/upload. */
  UPLOAD_URL?: string;
} & Omit<GoogleEnv, "SECRET" | "STATE" | "LOCAL_STATE"> &
  BillingEnv;

const DO_ORIGIN = "http://do";

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "access-control-allow-origin": "*" },
  });

function tokenOf(req: Request, url: URL): string | null {
  const auth = req.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  return url.searchParams.get("t");
}

/** `src` = la petición original (de ahí salen IP y navegador para la bitácora); `raw` = reenviarla tal cual (WebSocket). */
async function toDo(env: Env, path: string, t: Ticket, src: Request, init: RequestInit = {}, raw?: Request) {
  const headers = new Headers(raw ? raw.headers : init.headers);
  // Identidad sólo del ticket verificado: lo que mande el navegador en estos encabezados se descarta.
  headers.set("x-role", t.role);
  for (const h of ["x-sub", "x-name", "x-via", "x-ip", "x-ua"]) headers.delete(h);
  if (t.sub) headers.set("x-sub", encodeURIComponent(t.sub));
  if (t.name) headers.set("x-name", encodeURIComponent(t.name));
  if (t.via === "personal" || t.via === "account") headers.set("x-via", t.via);
  const ip = src.headers.get("cf-connecting-ip");
  if (ip) headers.set("x-ip", ip);
  headers.set("x-ua", (src.headers.get("user-agent") || "").slice(0, 300));
  const id = new URL(DO_ORIGIN + path).searchParams.get("id");
  if (!id) throw new Error(`ruta del DO sin documento: ${path}`);
  return docInstance(env, id).fetch(new Request(DO_ORIGIN + path, raw ? new Request(raw, { headers }) : { ...init, headers }));
}

/** Crea un documento en su instancia (la usan EasyBits por `POST /api/docs` y el login de FancyFiles). */
async function createDoc(env: Env, t: Ticket, src: Request, body: { id?: string; title?: string; markdown?: string; blocks?: Block[]; access?: string }) {
  const blocks = Array.isArray(body.blocks) ? body.blocks.map((b) => normalizeBlock(b, t.sub)).filter((b): b is Block => !!b) : undefined;
  const id = body.id && /^[\w-]{6,40}$/.test(body.id) ? body.id : newId();
  const r = await toDo(env, `/create?id=${id}`, t, src, {
    method: "POST",
    body: JSON.stringify({ id, title: body.title || "Sin título", blocks, markdown: String(body.markdown || ""), ...(isAccess(body.access) ? { access: body.access } : {}) }),
  });
  return { id, r };
}

/** Ortografía: caché por texto (dura lo que el isolate); el tope por documento lo lleva su DO (`limit`). */
const checkCache = new Map<string, unknown>();

/**
 * Límite de uso contado en la instancia dueña del recurso (documento o usuario). Si el DO no responde,
 * deja pasar: un límite caído no debe tumbar el producto.
 */
async function limit(stub: { fetch(r: Request): Promise<Response> }, name: LimitName, key: string): Promise<Hit> {
  const r = await stub.fetch(new Request(`${DO_ORIGIN}/limit`, { method: "POST", body: JSON.stringify({ name, key }) })).catch(() => null);
  return r?.ok ? ((await r.json()) as Hit) : { ok: true, retryAfter: 0, left: 1 };
}
/** IP del visitante como hash (nunca cruda en la base). */
const ipKey = async (req: Request) => {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(req.headers.get("cf-connecting-ip") || "local"));
  return [...new Uint8Array(d).slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
async function hmacHex(secret: string, data: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SESSION_TTL_LINK = 30 * 86400;
/** Liga personal del dueño a su documento: entra verificado, con su nombre (como la invitación por correo). */
async function ownerLink(env: Env, origin: string, s: Session, doc: string) {
  const exp = Math.min(s.exp, Math.floor(Date.now() / 1000) + SESSION_TTL_LINK);
  const token = await signTicket(env.SECRET, { doc, role: "edit", exp, sub: s.email, name: s.name || s.email.split("@")[0], via: "personal" });
  return `${origin}/d/${doc}?t=${token}`;
}

/** Documento nuevo en blanco del usuario de la sesión: lo crea, lo anota en su lista y da su liga. */
async function newDocFor(env: Env, src: Request, origin: string, s: Session) {
  const author = s.name || s.email.split("@")[0];
  const t: Ticket = { doc: "*", role: "admin", exp: Math.floor(Date.now() / 1000) + 60, sub: author };
  const { id, r } = await createDoc(env, t, src, { title: "Sin título", access: "invited" });
  if (!r.ok) throw new Error(`no se pudo crear el documento (${r.status})`);
  await userInstance(env, s.u).fetch(new Request("http://do/user/docs", { method: "POST", body: JSON.stringify({ doc: id, title: "Sin título" }) }));
  await claimOwner(env, id, s.u);
  return ownerLink(env, origin, s, id);
}

/**
 * «Compartidos conmigo» vive en la instancia de quien lo RECIBE (user:<hash del correo>), no en un índice
 * global: así no hay una sola instancia que toquen todas las invitaciones y cada carga de /docs.
 */
const sharesBox = async (env: Env, email: string) => userInstance(env, await userKey(email.trim().toLowerCase()));
/** Anota un documento en «Compartidos conmigo» de un correo (si falla, nada se rompe). */
const indexShare = async (env: Env, b: { email: string; doc: string; via: "invite" | "link"; role?: string; by?: string | null }) =>
  (await sharesBox(env, b.email))
    .fetch(new Request("http://do/index/share", { method: "POST", body: JSON.stringify(b) }))
    .catch(() => null);
const sharesOf = async (env: Env, email: string) =>
  (await (await sharesBox(env, email)).fetch(new Request(`http://do/index/shares?email=${encodeURIComponent(email)}`))).json();

/**
 * Entrar a un documento con la sesión (como Google Docs): si su correo está invitado, con su liga personal;
 * si no, como su cuenta verificada pero según el acceso general, nunca con más permiso que `cap`.
 * null = no tiene acceso.
 */
async function sessionTicket(env: Env, src: Request, s: Session, doc: string, cap: "edit" | "view"): Promise<Ticket | null> {
  const exp = Math.min(s.exp, Math.floor(Date.now() / 1000) + SESSION_TTL_LINK);
  const name = s.name || s.email.split("@")[0];
  const admin: Ticket = { doc, role: "admin", exp: Math.floor(Date.now() / 1000) + 60, sub: "FancyFiles" };
  // La dueña entra siempre con su liga personal.
  const owner = (await docInstance(env, doc).fetch(new Request(`${DO_ORIGIN}/owner?id=${doc}`)).then((r) => r.json()).catch(() => ({}))) as { u?: string | null };
  if (owner.u === s.u) return { doc, role: "edit", exp, sub: s.email, name, via: "personal" };
  const inv = (await toDo(env, `/invites?id=${doc}`, admin, src).then((r) => (r.ok ? r.json() : { items: [] })).catch(() => ({ items: [] }))) as { items: { email: string }[] };
  if (inv.items.some((i) => i.email === s.email.toLowerCase())) {
    await indexShare(env, { email: s.email.toLowerCase(), doc, via: "invite" }); // invitaciones de antes del índice
    return { doc, role: "edit", exp, sub: s.email, name, via: "personal" };
  }
  const probe: Ticket = { doc, role: cap, exp, sub: s.email, name, via: "account" };
  const a = await accessOf(env, doc, probe, src);
  if (!a?.role) return null;
  return { ...probe, role: a.role === "view" || cap === "view" ? "view" : "edit" };
}

/** Borra en EasyBits las imágenes de un documento ya borrado (firmado; reintenta: un blob huérfano no se ve y cuesta). */
async function purgeImages(env: Env, doc: string): Promise<boolean> {
  const target = env.CALLBACK_URL ? new URL("/api/v2/live-docs/purge", env.CALLBACK_URL).href : "";
  if (!target) return false;
  for (let i = 0; i < 3; i++) {
    const payload = JSON.stringify({ doc, at: Date.now() });
    const r = await fetch(target, { method: "POST", headers: { "content-type": "application/json", "x-eb-signature": await signBody(env.SECRET, payload) }, body: payload }).catch(() => null);
    if (r?.ok) return true;
  }
  return false;
}

/** Anota al dueño en el documento (sólo si no tiene): de su plan depende la marca de agua al exportar. */
const claimOwner = (env: Env, doc: string, u: string) =>
  docInstance(env, doc).fetch(new Request(`${DO_ORIGIN}/owner?id=${doc}`, { method: "POST", body: JSON.stringify({ u }) })).catch(() => null);

/** Plan de cobro del usuario (en su instancia `user:<u>`) y cuántos documentos tiene. */
const planOf = async (env: Env, u: string) => (await (await userInstance(env, u).fetch(new Request("http://do/user/plan"))).json()) as Plan;
type Member = { email: string; u: string; addedAt: number };
const teamOf = async (env: Env, owner: string) =>
  ((await (await userInstance(env, owner).fetch(new Request("http://do/user/team"))).json()) as { members: Member[] }).members;
const userPost = (env: Env, u: string, path: string, body: unknown, method = "POST") =>
  userInstance(env, u).fetch(new Request(`http://do${path}`, { method, body: method === "DELETE" ? undefined : JSON.stringify(body) }));

/**
 * El plan que CUENTA para alguien: el suyo, o el de quien le paga en un equipo (si sigue Pro y lo tiene en
 * su lista). Así cancelar o quitar a alguien le apaga el Pro al momento, sin copiar estados.
 */
async function effectivePlan(env: Env, u: string): Promise<Plan & { viaTeam?: boolean }> {
  const own = await planOf(env, u);
  if (isPro(own) || !own.teamOf) return own;
  const owner = await planOf(env, own.teamOf);
  if (!isPro(owner) || !(await teamOf(env, own.teamOf)).some((m) => m.u === u)) return own;
  return { ...own, status: owner.status, periodEnd: owner.periodEnd, viaTeam: true };
}

/** Avisa por correo (lo manda EasyBits, firmado) que alguien te agregó a su equipo. */
async function mailTeamInvite(env: Env, origin: string, to: string, from: string): Promise<boolean> {
  const target = env.CALLBACK_URL ? new URL("/api/v2/live-docs/team-invite", env.CALLBACK_URL).href : "";
  if (!target) return false;
  const payload = JSON.stringify({ to, from, app: "FancyFiles", url: `${origin}/auth/google`, at: Date.now() });
  const r = await fetch(target, { method: "POST", headers: { "content-type": "application/json", "x-eb-signature": await signBody(env.SECRET, payload) }, body: payload }).catch(() => null);
  return !!r?.ok;
}

const session = (env: Env, req: Request) => verifySession(env.SECRET, cookie(req, SESSION_COOKIE));
const html = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

const isLink = (t: Ticket) => t.role !== "admin" && t.via !== "personal";

/** Acceso general del documento y el rol real del ticket (una liga anónima puede valer menos que lo que dice). */
async function accessOf(env: Env, id: string, t: Ticket, src: Request): Promise<{ access: Access; role: Ticket["role"] | null; canChange: boolean } | null> {
  const r = await toDo(env, `/access?id=${id}`, t, src);
  if (r.status === 403) return { access: "invited", role: null, canChange: false };
  if (!r.ok) return null;
  return r.json();
}

/** País de la visita según Cloudflare (no existe en local). */
const cfCountry = (req: Request) => ((req as unknown as { cf?: { country?: string } }).cf?.country ?? null);

const TRASHED_PAGE = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>En la papelera</title>
<body style="font:16px/1.5 Inter,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7f9;color:#111827"><div style="max-width:420px;text-align:center;padding:24px">
<h1 style="font-size:22px;margin:0 0 8px">Este documento está en la papelera</h1><p style="color:#6b7280;margin:0 0 18px">Quien lo creó puede restaurarlo desde «Mis documentos» durante 7 días; después se borra.</p>
<a href="/docs" style="display:inline-block;background:#111827;color:#fff;text-decoration:none;border-radius:999px;padding:.7em 1.3em;font-weight:600">Ir a mis documentos</a></div></body></html>`;

const NO_ACCESS_PAGE = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin acceso</title>
<body style="font:16px/1.5 Inter,system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7f9;color:#111827">
<div style="background:#fff;border-radius:16px;padding:32px;max-width:400px;box-shadow:0 10px 30px rgba(15,23,42,.08);text-align:center">
<div style="font-size:34px">🔒</div><h1 style="font-size:20px;margin:8px 0">Este documento es sólo para personas invitadas</h1>
<p style="color:#6b7280;margin:0">La liga que abriste ya no da acceso. Pídele a quien te la mandó que te invite por correo.</p></div></body></html>`;

const app = {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const p = url.pathname;

    if (req.method === "OPTIONS")
      return new Response(null, {
        status: 204,
        headers: {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
          "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
          "access-control-expose-headers": "mcp-session-id",
        },
      });

    // Entrar con Google (app propia de FancyFiles); usuarios en su instancia y sesión en cookie firmada.
    if (p.startsWith("/auth/") && url.hostname.startsWith("www.")) {
      url.hostname = url.hostname.slice(4);
      return Response.redirect(url.toString(), 302);
    }
    if (p === "/auth/google") return startGoogle(req, env);
    if (p === "/auth/google/callback") return finishGoogle(req, env, (s) => newDocFor(env, req, publicOrigin(url), s));
    if (p === "/logout") {
      return new Response(null, { status: 302, headers: { location: "/", "set-cookie": `${SESSION_COOKIE}=; Path=/; Max-Age=0` } });
    }
    if (p === "/new" && req.method === "POST") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 302);
      // Sólo desde nuestras páginas (la cookie es SameSite=Lax, y esto cierra el resto).
      const origin = req.headers.get("origin");
      if (origin && origin !== publicOrigin(url)) return json({ error: "origen no permitido" }, 403);
      const nh = await limit(userInstance(env, s.u), "newPerUser", "new");
      if (!nh.ok) return tooMany(nh, "Creaste muchos documentos seguidos");
      // Gratis hasta 3 documentos; para más, Pro.
      if (!canCreate(await effectivePlan(env, s.u))) return Response.redirect(`${publicOrigin(url)}/plan?limite=1`, 303);
      return Response.redirect(await newDocFor(env, req, publicOrigin(url), s), 303);
    }
    // Borrar uno de MIS documentos: el documento, sus imágenes en EasyBits (sin blobs huérfanos) y la fila de la lista.
    // Papelera (como Drive): «delete» la manda 7 días, «restore» la saca, «purge» la borra ya del todo.
    if ((p === "/docs/delete" || p === "/docs/restore" || p === "/docs/purge") && req.method === "POST") {
      const s = await session(env, req);
      if (!s) return json({ error: "sin sesión" }, 401);
      const origin = req.headers.get("origin");
      if (origin && origin !== publicOrigin(url)) return json({ error: "origen" }, 403);
      const doc = String((await req.formData().catch(() => null))?.get("doc") || "");
      const mine = (await (await userInstance(env, s.u).fetch(new Request("http://do/user/docs"))).json()) as { docs: { doc: string; title: string }[] };
      const row = mine.docs.find((d) => d.doc === doc);
      if (!row) return json({ error: "no es tuyo" }, 404);
      const wantsJson = (req.headers.get("accept") || "").includes("application/json");
      const t: Ticket = { doc, role: "admin", exp: Math.floor(Date.now() / 1000) + 60, sub: s.email };
      const userTrash = (at: number | null) =>
        userInstance(env, s.u).fetch(new Request("http://do/user/docs/trash", { method: "POST", body: JSON.stringify({ doc, at }) }));
      let out: Record<string, unknown> = { ok: true };
      if (p === "/docs/delete") {
        const r = await toDo(env, `/trash?id=${doc}`, t, req, { method: "POST" });
        if (!r.ok) return json({ error: "no se pudo mandar a la papelera" }, 502);
        const j = (await r.json()) as { trashedAt: number; purgeAt: number };
        await userTrash(j.trashedAt);
        out = { ok: true, ...j };
      } else if (p === "/docs/restore") {
        // Restaurar ocupa un lugar: en el plan gratis, sólo si queda alguno (si no, Pro).
        if (!canCreate(await effectivePlan(env, s.u))) {
          if (wantsJson) return json({ error: "Ya usas tus documentos gratis", code: "limit" }, 402);
          return Response.redirect(`${publicOrigin(url)}/plan?limite=1`, 303);
        }
        const r = await toDo(env, `/trash?id=${doc}`, t, req, { method: "DELETE" });
        if (!r.ok) return json({ error: "no se pudo restaurar" }, 502);
        await userTrash(null);
        const m = (await docInstance(env, doc).fetch(new Request(`${DO_ORIGIN}/meta?id=${doc}`)).then((r) => r.json()).catch(() => ({}))) as { title?: string; updatedAt?: number };
        out = { ok: true, doc, title: m.title || row.title, updatedAt: m.updatedAt || Date.now(), url: await ownerLink(env, publicOrigin(url), s, doc) };
      } else {
        // Primero las imágenes: si EasyBits no responde, no se borra nada (nunca quedan blobs huérfanos).
        if (!(await purgeImages(env, doc))) return wantsJson ? json({ error: "No se pudo borrar ahora" }, 503) : html(`<p style="font:16px system-ui;padding:40px">No se pudo borrar ahora. Intenta en un momento. <a href="/docs">Volver</a></p>`, 503);
        const del = await toDo(env, `/doc?id=${doc}`, t, req, { method: "DELETE" });
        if (!del.ok && del.status !== 404) return json({ error: "no se pudo borrar" }, 502);
        await userInstance(env, s.u).fetch(new Request(`http://do/user/docs?doc=${doc}`, { method: "DELETE" }));
      }
      // La lista anima sin recargar (pide JSON); sin JS, vuelve a /docs.
      if (wantsJson) return json(out);
      return Response.redirect(`${publicOrigin(url)}/docs`, 303);
    }
    // Cobro (Stripe): página del plan, pagar, administrar el pago y el webhook.
    // Panel: quién se ha dado de alta. Sólo los correos de ADMIN_EMAILS.
    if (p === "/admin/users") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 302);
      const admins = (env.ADMIN_EMAILS || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (!admins.includes(s.email.toLowerCase())) return html("<p>No autorizado.</p>", 403);
      const { users: list } = (await (await indexInstance(env).fetch(new Request("http://do/index/list"))).json()) as {
        users: { email: string; u: string; name: string | null; createdAt: number; lastLoginAt: number; logins: number }[];
      };
      const rows = await Promise.all(
        list.slice(0, 300).map(async (r) => {
          const plan = await planOf(env, r.u).catch(() => null);
          return { ...r, plan: plan ? (isPro(plan) ? "Pro" : plan.teamOf ? "Equipo" : "Gratis") : "?", docs: plan?.docs ?? 0 };
        }),
      );
      return html(adminUsersHtml(rows));
    }
    if (p === "/plan") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 302);
      const own = await planOf(env, s.u);
      const members = isPro(own) ? await teamOf(env, s.u) : [];
      return html(planHtml(s, { ...(await effectivePlan(env, s.u)), currency: currencyFor(cfCountry(req)) }, url.searchParams.has("limite"), { members, notice: url.searchParams.get("m") || "" }));
    }
    // Equipo: el dueño invita por correo a quien le paga Pro, lo quita, o cambia cuántos lugares paga.
    if ((p === "/team/invite" || p === "/team/remove" || p === "/billing/seats") && req.method === "POST") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 303);
      const origin = req.headers.get("origin");
      if (origin && origin !== publicOrigin(url)) return json({ error: "origen no permitido" }, 403);
      const back = (m: string) => Response.redirect(`${publicOrigin(url)}/plan?m=${encodeURIComponent(m)}`, 303);
      if (p === "/team/invite") {
        const th = await limit(userInstance(env, s.u), "teamInvitePerUser", "team");
        if (!th.ok) return back(`Mandaste muchas invitaciones hoy; intenta de nuevo en ${Math.ceil(th.retryAfter / 3600)} h.`);
      }
      const own = await planOf(env, s.u);
      if (!isPro(own) || !own.subId) return back("Primero paga tus lugares.");
      const form = await req.formData().catch(() => null);
      const members = await teamOf(env, s.u);
      const seats = seatsOf(own);
      if (p === "/billing/seats") {
        const want = Math.floor(Number(form?.get("seats")));
        if (!(want >= 1 && want <= MAX_SEATS)) return back(`Elige entre 1 y ${MAX_SEATS} lugares.`);
        if (want < members.length + 1) return back(`Tienes ${members.length} personas en tu equipo: quita a alguien antes de bajar a ${want} lugares.`);
        if (want === seats) return back("");
        try {
          await setSeats(env, own.subId, want);
        } catch (e) {
          console.error("stripe seats", (e as Error).message);
          return back("No se pudo cambiar en Stripe. Intenta en un momento.");
        }
        await userPost(env, s.u, "/user/plan", { seats: want });
        return back(want > seats ? `Listo: ahora pagas ${want} lugares. Stripe cobra la diferencia prorrateada.` : `Listo: ahora pagas ${want} lugares.`);
      }
      const email = String(form?.get("email") || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return back("Escribe un correo válido.");
      const mu = await userKey(email);
      if (p === "/team/remove") {
        await userPost(env, s.u, `/user/team?email=${encodeURIComponent(email)}`, null, "DELETE");
        await userPost(env, mu, "/user/plan", { teamOf: null, ifTeamOf: s.u });
        return back(`${email} ya no está en tu equipo.`);
      }
      if (mu === s.u) return back("Tú ya ocupas un lugar.");
      if (members.some((m) => m.u === mu)) return back(`${email} ya está en tu equipo.`);
      if (members.length + 1 >= seats) return back(`Ya ocupaste tus ${seats} lugares: agrega más para invitar a ${email}.`);
      await userPost(env, s.u, "/user/team", { email, u: mu });
      await userPost(env, mu, "/user/plan", { teamOf: s.u, teamOfName: s.name || s.email, email });
      const sent = await mailTeamInvite(env, publicOrigin(url), email, s.name || s.email);
      return back(sent ? `Le mandamos un correo a ${email}: con entrar con Google ya es Pro.` : `${email} ya es Pro: que entre con Google con ese correo.`);
    }
    if ((p === "/billing/checkout" || p === "/billing/portal") && req.method === "POST") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 303);
      const origin = req.headers.get("origin");
      if (origin && origin !== publicOrigin(url)) return json({ error: "origen no permitido" }, 403);
      const plan = await planOf(env, s.u);
      try {
        if (p === "/billing/portal") {
          if (!plan.customerId) return Response.redirect(`${publicOrigin(url)}/plan`, 303);
          return Response.redirect(await portalUrl(env, publicOrigin(url), plan.customerId), 303);
        }
        if (isPro(plan)) return Response.redirect(`${publicOrigin(url)}/plan`, 303);
        const ch = await limit(userInstance(env, s.u), "checkoutPerUser", "checkout");
        if (!ch.ok) return tooMany(ch, "Abriste el pago muchas veces");
        const fd = await req.formData().catch(() => null);
        const seats = Math.floor(Number(fd?.get("seats"))) || 1;
        const currency: Currency = fd?.get("currency") === "usd" ? "usd" : "mxn";
        return Response.redirect(await checkoutUrl(env, publicOrigin(url), s.u, { ...plan, email: plan.email || s.email }, seats, currency), 303);
      } catch (e) {
        console.error("stripe", (e as Error).message);
        return html(`<p style="font:16px system-ui;padding:40px">No se pudo abrir el pago ahora. Intenta en un momento. <a href="/plan">Volver</a></p>`, 502);
      }
    }
    if (p === "/stripe/webhook" && req.method === "POST") {
      const ev = await verifyEvent(env, req);
      if (!ev) return json({ error: "firma inválida" }, 400);
      // Lo que no es de FancyFiles (la cuenta la comparten otras apps) se contesta 200 y no se toca.
      const upd = planUpdateFromEvent(ev);
      if (upd) {
        const r = await userInstance(env, upd.u).fetch(new Request("http://do/user/plan", { method: "POST", body: JSON.stringify(upd.set) }));
        if (!r.ok) return json({ error: "no se guardó" }, 500);
      }
      return json({ ok: true });
    }
    // Abrir un documento de «Compartidos conmigo».
    const om = p.match(/^\/open\/([\w-]{6,40})$/);
    if (om) {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 302);
      const { shares: list } = (await sharesOf(env, s.email)) as { shares: { doc: string; role: string }[] };
      const sh = list.find((x) => x.doc === om[1]);
      const mine = sh ? await sessionTicket(env, req, s, om[1], sh.role === "view" ? "view" : "edit") : null;
      if (!mine) return new Response(NO_ACCESS_PAGE, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      return Response.redirect(`${publicOrigin(url)}/d/${om[1]}?t=${await signTicket(env.SECRET, mine)}`, 302);
    }
    if (p === "/docs") {
      const s = await session(env, req);
      if (!s) return Response.redirect(`${publicOrigin(url)}/auth/google`, 302);
      const r = await userInstance(env, s.u).fetch(new Request("http://do/user/docs"));
      const { docs } = (await r.json()) as { docs: { doc: string; title: string; createdAt: number; trashedAt?: number | null }[] };
      const items = await Promise.all(
        docs.map(async (d) => {
          const m = (await docInstance(env, d.doc).fetch(new Request(`${DO_ORIGIN}/meta?id=${d.doc}`)).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as { title: string; updatedAt: number } | null;
          await claimOwner(env, d.doc, s.u); // documentos de antes de guardar el dueño
          return { ...d, title: m?.title || d.title, createdAt: m?.updatedAt || d.createdAt, url: d.trashedAt ? "" : await ownerLink(env, publicOrigin(url), s, d.doc) };
        }),
      );
      const { shares: list } = (await sharesOf(env, s.email)) as {
        shares: { doc: string; at: number; by: string | null }[];
      };
      const own = new Set(docs.map((d) => d.doc));
      const shared = (
        await Promise.all(
          list
            .filter((x) => !own.has(x.doc))
            .slice(0, 60)
            .map(async (x) => {
              const r = await docInstance(env, x.doc).fetch(new Request(`${DO_ORIGIN}/meta?id=${x.doc}`)).catch(() => null);
              if (!r?.ok) return null; // borrado: no se lista
              const m = (await r.json()) as { title: string; updatedAt: number; trashedAt?: number | null };
              if (m.trashedAt) return null; // en la papelera de su dueño
              return { doc: x.doc, title: m.title, at: m.updatedAt || x.at, by: x.by, url: `/open/${x.doc}` };
            }),
        )
      ).filter((x) => x !== null);
      // Calienta el editor (lo más pesado de abrir un documento) mientras eliges la carpeta.
      return html(docsHtml(s, items.filter((d) => !d.trashedAt), { ...(await effectivePlan(env, s.u)), currency: currencyFor(cfCountry(req)) }, shared, items.filter((d) => d.trashedAt).map((d) => ({ doc: d.doc, title: d.title, trashedAt: d.trashedAt! }))).replace("</head>", `<link rel="modulepreload" href="/assets/client.js?v=${CLIENT_VERSION}">\n</head>`));
    }
    // Search Console: comprueba que fancyfiles.app es nuestro (lo pide Google para verificar la marca del login).
    if (p === "/google670f639721f8e71f.html") return new Response("google-site-verification: google670f639721f8e71f.html", { headers: { "content-type": "text/html; charset=utf-8" } });
    if (p === "/privacidad" || p === "/privacy") return html(privacyHtml());
    if (p === "/terminos" || p === "/terms") return html(termsHtml());
    if (p === "/health") return new Response("ok\n", { headers: { "content-type": "text/plain; charset=utf-8" } });
    if (p === "/") {
      const s = await session(env, req);
      if (s) return html(landingHtml(s));
    }
    if (p === "/") return new Response(landingHtml(), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });

    const IMGS: Record<string, ArrayBuffer | Uint8Array> = { "/assets/robots.webp": ROBOTS, "/assets/people.webp": PEOPLE, "/assets/scene.webp": SCENE };
    if (IMGS[p]) return new Response(IMGS[p], { headers: { "content-type": "image/webp", "cache-control": "public, max-age=86400" } });
    // Caché de un año sólo si piden ESTA versión: en un deploy, un HTML nuevo atendido por un isolate viejo
    // (o al revés) se guardaría un año con el cliente equivocado.
    if (p === "/assets/client.js") {
      const fresh = url.searchParams.get("v") === CLIENT_VERSION;
      return new Response(CLIENT_JS, {
        headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": fresh ? "public, max-age=31536000, immutable" : "no-store" },
      });
    }

    // MCP de un documento para un agente: la liga trae el ticket en la ruta (para clientes que sólo aceptan
    // una URL, como los conectores de Claude) o en `Authorization: Bearer`. Se revisa contra las ligas vivas
    // del documento en cada llamada, así revocarla corta al agente al instante.
    let m = p.match(/^\/mcp(?:\/([\w.-]+))?\/?$/);
    if (m) {
      const token = m[1] || tokenOf(req, url);
      const doc = ticketDoc(token);
      const t = doc ? await verifyTicket(env.SECRET, token, doc) : null;
      const denied = () => json({ jsonrpc: "2.0", error: { code: -32001, message: "Liga de agente inválida, vencida o revocada" }, id: null }, 401);
      if (!t || t.via !== "agent" || !t.jti || t.doc === "*") return denied();
      const admin: Ticket = { doc: t.doc, role: "admin", exp: Math.floor(Date.now() / 1000) + 60, sub: t.name };
      const g = await toDo(env, `/agents?id=${t.doc}`, admin, req);
      const items = g.ok ? ((await g.json()) as { items: { jti: string }[] }).items : [];
      if (!items.some((x) => x.jti === t.jti)) return denied();
      if (req.method === "POST") {
        const ah = await limit(docInstance(env, t.doc), "agentWrites", t.jti);
        if (!ah.ok) return json({ jsonrpc: "2.0", error: { code: -32029, message: `Demasiadas llamadas; espera ${ah.retryAfter} s` }, id: null }, 429);
      }
      const meta = (await docInstance(env, t.doc).fetch(new Request(`${DO_ORIGIN}/meta?id=${t.doc}`)).then((r) => (r.ok ? r.json() : null)).catch(() => null)) as { title: string } | null;
      const r = await handleAgentMcp(req, t, { secret: env.SECRET, origin: publicOrigin(url), self: (q) => app.fetch(q, env), title: meta?.title || "Sin título" });
      const headers = new Headers(r.headers);
      headers.set("access-control-allow-origin", "*");
      headers.set("access-control-expose-headers", "mcp-session-id");
      return new Response(r.body, { status: r.status, headers });
    }

    // Editor: la página no lleva datos; los pide con el mismo ticket por el WebSocket.
    m = p.match(/^\/d\/([\w-]{6,40})$/);
    if (m) {
      const t = await verifyTicket(env.SECRET, url.searchParams.get("t"), m[1]);
      if (!t || t.via === "agent") return new Response("Liga vencida o inválida.", { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
      const ssrP = toDo(env, `/ssr?id=${m[1]}`, t, req).then((r) => (r.ok ? (r.json() as Promise<{ title: string; html: string }>) : null)).catch(() => null);
      const meta = (await docInstance(env, m[1]).fetch(new Request(`${DO_ORIGIN}/meta?id=${m[1]}`)).then((r) => r.json()).catch(() => ({}))) as { trashedAt?: number | null };
      if (meta.trashedAt) return new Response(TRASHED_PAGE, { status: 410, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      // Con sesión abriendo una liga general: entra como su cuenta (sin pedir nombre) y queda en sus compartidos.
      const s = !t.via && t.role !== "admin" ? await session(env, req) : null;
      if (s) {
        const mine = await sessionTicket(env, req, s, m[1], t.role === "view" ? "view" : "edit");
        if (!mine) return new Response(NO_ACCESS_PAGE, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
        if (mine.via === "account") await indexShare(env, { email: s.email, doc: m[1], via: "link", role: t.role === "view" ? "view" : "edit" });
        return Response.redirect(`${publicOrigin(url)}/d/${m[1]}?t=${await signTicket(env.SECRET, mine)}`, 302);
      }
      if (isLink(t)) {
        const jh = await limit(docInstance(env, m[1]), "linkJoinPerIp", await ipKey(req));
        if (!jh.ok) return new Response(`Demasiadas aperturas desde tu red; espera ${jh.retryAfter} s.`, { status: 429, headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(jh.retryAfter) } });
      }
      if (isLink(t) && (await accessOf(env, m[1], t, req))?.role === null)
        return new Response(NO_ACCESS_PAGE, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
      // Primer cuadro con el documento real (título y cuerpo) pintado en el servidor; si falla, sin copia.
      const [ssr, signed] = await Promise.all([ssrP, session(env, req)]);
      return new Response(pageHtml(m[1], CLIENT_VERSION, !!signed, ssr && ssr.html.length < 1_500_000 ? ssr : null, t.role === "view" ? "view" : "edit"), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" },
      });
    }

    if (p === "/api/docs" && req.method === "POST") {
      const t = await verifyTicket(env.SECRET, tokenOf(req, url), "*");
      if (t?.role !== "admin") return json({ error: "no autorizado" }, 401);
      const body = (await req.json().catch(() => ({}))) as { id?: string; title?: string; markdown?: string; blocks?: Block[]; access?: string };
      return (await createDoc(env, t, req, body)).r;
    }

    m = p.match(/^\/api\/docs\/([\w-]{6,40})(\/ws|\/access|\/export|\/upload|\/check|\/share|\/invites?|\/authors|\/history|\/compare|\/evidence|\/alarms(?:\/([\w-]+))?|\/agents(?:\/([\w-]+))?)?$/);
    if (!m) return json({ error: "no encontrado" }, 404);
    const [, id, sub, alarmId, agentId] = m;
    const verified = await verifyTicket(env.SECRET, tokenOf(req, url), id);
    // Una liga de agente sólo vale en /mcp (ahí se revisa que no esté revocada).
    if (!verified || verified.via === "agent") return json({ error: "no autorizado" }, 401);
    let t: Ticket = verified;

    // El DO aplica el acceso general por su cuenta; aquí sólo hace falta para lo que decide el worker.
    if (sub === "/ws") return toDo(env, `/ws?id=${id}`, t, req, {}, req);
    if (sub === "/access") return toDo(env, `/access?id=${id}`, t, req, req.method === "POST" ? { method: "POST", body: await req.text() } : {});
    if (isLink(t)) {
      const a = await accessOf(env, id, t, req);
      if (!a?.role) return json({ error: "Esta liga ya no da acceso: pide una invitación a quien te la mandó", code: "invited_only" }, 403);
      t = { ...t, role: a.role };
    }

    // Compartir desde el editor: quien puede editar reparte ligas de edición o de sólo lectura; nunca más
    // permiso ni más vigencia que la suya.
    if (sub === "/share" && req.method === "POST") {
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      const body = (await req.json().catch(() => ({}))) as { role?: string };
      const role = body.role === "view" ? "view" : "edit";
      // Una liga anónima sólo sirve si el acceso general la deja pasar: quien entró verificado lo abre al
      // pedirla; una liga anónima no puede abrirlo (409 con el acceso actual).
      const a = await accessOf(env, id, t, req);
      if (!a) return json({ error: "no encontrado" }, 404);
      let access = a.access;
      if (accessFor(access, role) !== access) {
        if (!a.canChange) return json({ error: "El acceso general no permite esa liga", access }, 409);
        const r = await toDo(env, `/access?id=${id}`, t, req, { method: "POST", body: JSON.stringify({ access: role }) });
        access = ((await r.json()) as { access: Access }).access;
      }
      const exp = Math.min(t.exp, Math.floor(Date.now() / 1000) + 30 * 86400);
      const token = await signTicket(env.SECRET, { doc: id, role, exp });
      return json({ url: `${url.origin}/d/${id}?t=${token}`, role, exp, access });
    }

    // Invitar por correo: la liga personal la arma y la manda EasyBits; aquí nunca se ve (por eso vale
    // como prueba de quién escribió).
    if (sub === "/invite" && req.method === "POST") {
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      const body = (await req.json().catch(() => ({}))) as { email?: string; name?: string; from?: string };
      const email = String(body.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: "Escribe un correo válido" }, 400);
      // Cada invitación es un correo: tope por documento y, en liga anónima, por red.
      const ih = await limit(docInstance(env, id), "invitePerDoc", id);
      if (!ih.ok) return tooMany(ih, "Este documento mandó muchas invitaciones");
      if (isLink(t)) {
        const ip = await limit(docInstance(env, id), "invitePerIp", await ipKey(req));
        if (!ip.ok) return tooMany(ip, "Mandaste muchas invitaciones");
      }
      const target = env.INVITE_URL || (env.CALLBACK_URL ? new URL("/api/v2/live-docs/invite", env.CALLBACK_URL).href : "");
      if (!target) return json({ error: "Las invitaciones por correo no están configuradas" }, 503);
      // Quién invita: el del ticket si es personal o admin; en liga compartida, el nombre que puso (sin verificar).
      const from = t.via === "personal" || t.via === "account" ? t.name || t.sub : t.role === "admin" ? t.sub : `${String(body.from || "Alguien").slice(0, 60)} (liga compartida)`;
      const payload = JSON.stringify({ doc: id, email, name: String(body.name || "").trim().slice(0, 80), from, at: Date.now() });
      const r = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", "x-eb-signature": await signBody(env.SECRET, payload) },
        body: payload,
      }).catch(() => null);
      if (!r) return json({ error: "No se pudo contactar a EasyBits" }, 502);
      const text = await r.text();
      if (r.ok) {
        const inv = JSON.parse(text) as { invited: string; name: string };
        await toDo(env, `/invites?id=${id}`, t, req, { method: "POST", body: JSON.stringify({ email: inv.invited, name: inv.name, from }) });
        await indexShare(env, { email: inv.invited, doc: id, via: "invite", by: from });
      }
      return new Response(text, { status: r.status, headers: { "content-type": "application/json; charset=utf-8" } });
    }

    // Exportar (PDF, Word, Excel, CSV): lo convierte EasyBits, que lee el documento por su cuenta (aquí
    // sólo se firma qué documento y qué formato). Cualquiera con acceso al documento puede descargarlo.
    if (sub === "/export" && req.method === "GET") {
      const format = url.searchParams.get("format") || "";
      if (!["pdf", "docx", "xlsx", "csv"].includes(format)) return json({ error: "format: pdf | docx | xlsx | csv" }, 400);
      const target = env.EXPORT_URL || (env.CALLBACK_URL ? new URL("/api/v2/live-docs/export", env.CALLBACK_URL).href : "");
      if (!target) return json({ error: "Exportar no está configurado" }, 503);
      // Como Veed: el plan gratis exporta con marca «Hecho con FancyFiles» y Pro exporta limpio. Cuenta el
      // plan del DUEÑO, así sus clientes también descargan limpio.
      const owner = (await docInstance(env, id).fetch(new Request(`${DO_ORIGIN}/owner?id=${id}`)).then((r) => r.json()).catch(() => ({}))) as { u?: string | null };
      const clean = owner.u ? isPro(await effectivePlan(env, owner.u)) : false;
      const payload = JSON.stringify({ doc: id, format, at: Date.now(), ...(clean ? {} : { brand: { text: "Hecho con FancyFiles", url: publicOrigin(url) } }) });
      const r = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json", "x-eb-signature": await signBody(env.SECRET, payload) },
        body: payload,
      }).catch(() => null);
      if (!r) return json({ error: "No se pudo contactar a EasyBits" }, 502);
      const headers = new Headers({ "cache-control": "no-store" });
      for (const h of ["content-type", "content-disposition"]) { const v = r.headers.get(h); if (v) headers.set(h, v); }
      return new Response(r.body, { status: r.status, headers });
    }

    // Subir una imagen: la guarda EasyBits en Archivos (de quien es dueño del documento) y regresa la liga
    // del CDN. Aquí sólo se valida y se firma qué documento, qué tipo y el sha256 de los bytes.
    if (sub === "/upload" && req.method === "POST") {
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      const type = (req.headers.get("content-type") || "").split(";")[0].trim();
      if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(type)) return json({ error: "Sólo imágenes PNG, JPG, GIF o WebP" }, 415);
      const bytes = new Uint8Array(await req.arrayBuffer());
      if (!bytes.length) return json({ error: "imagen vacía" }, 400);
      if (bytes.length > 10 * 1024 * 1024) return json({ error: "La imagen pasa de 10 MB" }, 413);
      const uh = await limit(docInstance(env, id), "uploadPerDoc", id);
      if (!uh.ok) return tooMany(uh, "Subiste muchas imágenes a este documento");
      const target = env.UPLOAD_URL || (env.CALLBACK_URL ? new URL("/api/v2/live-docs/upload", env.CALLBACK_URL).href : "");
      if (!target) return json({ error: "Subir imágenes no está configurado" }, 503);
      const sha = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
      const name = decodeURIComponent(req.headers.get("x-file-name") || "imagen").replace(/[^\w .-]+/g, "").slice(0, 60) || "imagen";
      const meta = JSON.stringify({ doc: id, type, size: bytes.length, sha256: sha, name, at: Date.now() });
      const r = await fetch(target, {
        method: "POST",
        headers: { "content-type": type, "x-eb-meta": meta, "x-eb-signature": await signBody(env.SECRET, meta) },
        body: bytes,
      }).catch(() => null);
      if (!r) return json({ error: "No se pudo contactar a EasyBits" }, 502);
      return new Response(r.body, { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }

    // Conectar un agente: sólo quien entró verificado (dueño o invitación personal) da y revoca ligas MCP.
    // La liga escribe a nombre del agente, con el nombre que se le puso aquí.
    if (sub?.startsWith("/agents")) {
      if (t.role === "view" || (t.via !== "personal" && t.via !== "account" && t.role !== "admin")) return json({ error: "Sólo quien fue invitado puede conectar agentes" }, 403);
      const admin: Ticket = { doc: id, role: "admin", exp: Math.floor(Date.now() / 1000) + 60, sub: t.name || t.sub };
      // Todos los invitados ven qué agentes hay; copiar su liga o desconectarlo, sólo quien lo conectó o el dueño.
      const owner = (await docInstance(env, id).fetch(new Request(`${DO_ORIGIN}/owner?id=${id}`)).then((r) => r.json()).catch(() => ({}))) as { u?: string | null };
      const isOwner = t.role === "admin" || (!!owner.u && !!t.sub && owner.u === (await userKey(t.sub)));
      // Ligas de antes de guardar `byId`: se reconoce a quien la creó por su nombre.
      const mine = (g: { byId?: string; by?: string }) => isOwner || (g.byId ? g.byId === t.sub : !!g.by && g.by === (t.name || t.sub));
      const grants = async () =>
        ((await (await toDo(env, `/agents?id=${id}`, admin, req)).json()) as { items: { jti: string; name: string; by: string; byId?: string; createdAt: number; robot?: number }[] }).items;
      if (req.method === "DELETE" && agentId) {
        const g = (await grants()).find((x) => x.jti === agentId);
        if (g && !mine(g)) return json({ error: "Sólo quien conectó a este agente (o el dueño) puede desconectarlo" }, 403);
        return toDo(env, `/agents?id=${id}&jti=${agentId}`, admin, req, { method: "DELETE" });
      }
      if (req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as { name?: string };
        const name = String(body.name || "").trim().slice(0, 60) || `Agente de ${String(t.name || t.sub || "").split(/[\s@]/)[0] || "alguien"}`.slice(0, 60);
        const jti = newId();
        // El 7 (corazón) no se reparte: a bliss no le gustó.
        const r24 = Math.floor(Math.random() * 24);
        const robot = r24 >= 7 ? r24 + 1 : r24;
        const r = await toDo(env, `/agents?id=${id}`, admin, req, { method: "POST", body: JSON.stringify({ jti, name, by: t.name || t.sub, byId: t.sub, robot }) });
        if (!r.ok) return r;
        const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
        const token = await signTicket(env.SECRET, { doc: id, role: "edit", exp, sub: name, name, via: "agent", jti });
        return json({ jti, name, url: `${publicOrigin(url)}/mcp/${token}`, expiresAt: new Date(exp * 1000).toISOString() });
      }
      // La lista trae la liga de cada agente (se vuelve a firmar con su mismo jti) para poder copiarla otra vez.
      const items = await grants();
      return json({
        items: await Promise.all(
          items.map(async ({ byId, ...g }) => {
            // La liga es una credencial: sólo se le da a quien conectó al agente (o al dueño).
            if (!mine({ byId, by: g.by })) return { ...g, mine: false };
            const exp = Math.floor(g.createdAt / 1000) + 365 * 86400;
            const token = await signTicket(env.SECRET, { doc: id, role: "edit", exp, sub: g.name, name: g.name, via: "agent", jti: g.jti });
            return { ...g, mine: true, url: `${publicOrigin(url)}/mcp/${token}` };
          }),
        ),
      });
    }

    // Invitados y su estado. POST lo usa EasyBits al invitar por API/MCP/CLI (ticket admin).
    if (sub === "/invites") {
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      if (req.method === "POST" && t.role !== "admin") return json({ error: "no autorizado" }, 403);
      if (req.method !== "POST") return toDo(env, `/invites?id=${id}`, t, req);
      const body = await req.text();
      const r = await toDo(env, `/invites?id=${id}`, t, req, { method: "POST", body });
      const b = JSON.parse(body || "{}") as { email?: string; from?: string };
      if (r.ok && b.email) await indexShare(env, { email: String(b.email).trim().toLowerCase(), doc: id, via: "invite", by: b.from || null });
      return r;
    }

    if (sub === "/authors" && req.method === "GET") return toDo(env, `/authors?id=${id}`, t, req);

    // Ortografía de UN bloque: el texto lo saca el documento (no lo manda el navegador) y lo revisa el
    // LanguageTool de Ghosty Studio, firmado con la llave de partner de FancyFiles.
    if (sub === "/check" && req.method === "POST") {
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      if (!env.GS_CHECK_KEY || !env.GS_CHECK_SECRET) return json({ error: "ortografía no configurada" }, 503);
      const kh = await limit(docInstance(env, id), "checkPerDoc", id);
      if (!kh.ok) return tooMany(kh, "Demasiadas revisiones");
      const { block } = (await req.json().catch(() => ({}))) as { block?: string };
      const r = await toDo(env, `/check-text?id=${id}&block=${encodeURIComponent(String(block || ""))}`, t, req);
      if (!r.ok) return r;
      const { text, heading } = (await r.json()) as { text: string; heading: boolean };
      const hash = await textHash(text);
      if (text.trim().length < 2) return json({ hash, matches: [] });
      if (text.length > 8000) return json({ hash, matches: [], skipped: "largo" });
      const key = `${heading ? "h" : "p"}:${hash}`;
      let raw = checkCache.get(key);
      if (!raw) {
        const body = JSON.stringify({ text, language: "es" });
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = await hmacHex(env.GS_CHECK_SECRET, `${ts}.${env.GS_CHECK_KEY}.${body}`);
        const res = await fetch(new URL("/api/v2/check", env.GS_URL || "https://www.ghosty.studio").href, {
          method: "POST",
          headers: { "content-type": "application/json", "x-ghosty-key": env.GS_CHECK_KEY, "x-ghosty-ts": ts, "x-ghosty-sig": sig },
          body,
        }).catch(() => null);
        if (!res?.ok) return json({ error: `ortografía no disponible (${res?.status ?? "red"})` }, 502);
        raw = await res.json();
        checkCache.set(key, raw);
        if (checkCache.size > 500) checkCache.delete(checkCache.keys().next().value!);
      }
      return json({ hash, matches: toMatches(raw, { heading }) });
    }
    if ((sub === "/history" || sub === "/compare" || sub === "/evidence") && req.method === "GET") {
      // El historial lo ven quienes editan (el dueño incluido); una liga de sólo lectura no.
      if (t.role === "view") return json({ error: "sólo lectura" }, 403);
      return toDo(env, `${sub}?id=${id}&${url.searchParams.toString().replace(/(^|&)t=[^&]*/g, "")}`, t, req);
    }

    if (sub?.startsWith("/alarms")) {
      const q = `/alarms?id=${id}${alarmId ? `&alarm=${alarmId}` : ""}`;
      if (req.method === "GET") return toDo(env, q, t, req);
      return toDo(env, q, t, req, { method: req.method, body: req.method === "POST" ? await req.text() : undefined });
    }

    if (req.method === "GET") return toDo(env, `/doc?id=${id}`, t, req);
    if (req.method === "DELETE") return toDo(env, `/doc?id=${id}`, t, req, { method: "DELETE" });
    if (req.method === "PATCH") return toDo(env, `/ops?id=${id}`, t, req, { method: "POST", body: await req.text() });
    return json({ error: "método no soportado" }, 405);
  },
};

/** Cada respuesta 5xx (o excepción) se reporta al reloj, que avisa al admin si se juntan muchas. */
function reportError(env: Env, ctx: { waitUntil?(p: Promise<unknown>): void } | undefined, req: Request, status: number, error?: string) {
  const path = new URL(req.url).pathname.replace(/\/d\/[\w-]+|\/api\/docs\/[\w-]+|\/mcp\/[\w.-]+/g, (m) => m.replace(/\/[\w.-]+$/, "/:id"));
  const p = clockInstance(env)
    .fetch(new Request(`${DO_ORIGIN}/alert/hit`, { method: "POST", body: JSON.stringify({ path, status, error }) }))
    .catch(() => null);
  if (ctx?.waitUntil) ctx.waitUntil(p);
}

export default {
  async fetch(req: Request, env: Env, ctx?: { waitUntil?(p: Promise<unknown>): void }): Promise<Response> {
    try {
      const r = await app.fetch(req, env);
      if (r.status >= 500) reportError(env, ctx, req, r.status);
      return r;
    } catch (e) {
      console.log(JSON.stringify({ level: "error", where: "fetch", path: new URL(req.url).pathname, error: String(e) }));
      reportError(env, ctx, req, 500, String(e));
      return json({ error: "Algo falló de nuestro lado; intenta de nuevo" }, 500);
    }
  },
};
