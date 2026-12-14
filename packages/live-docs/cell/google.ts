// «Entrar con Google» de FancyFiles, con su propia app de Google (la pantalla dice FancyFiles).
// Todo pasa en la célula: el usuario vive en su instancia `user:<hash del correo>` y la sesión es una
// cookie firmada. EasyBits no interviene (sólo da servicios: correo, PDF, archivos).
import { signSession, type Session } from "../src/ticket";
import { indexInstance, userInstance, userKey, type HasState } from "./instances";

export type GoogleEnv = HasState & {
  SECRET: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
};

/** Lo que hace el worker al terminar el login: crear el documento nuevo y devolver a dónde ir. */
export type AfterLogin = (s: Session) => Promise<string>;

export const SESSION_COOKIE = "ff_session";
const SESSION_DAYS = 30;

const STATE_COOKIE = "ff_oauth";
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

/** Origen público: detrás del proxy de la célula la petición llega como http; fuera de localhost siempre es https. */
export const publicOrigin = (url: URL) =>
  /^(localhost|127\.0\.0\.1)$/.test(url.hostname) ? url.origin : `https://${url.host}`;
const redirectUri = (url: URL) => `${publicOrigin(url)}/auth/google/callback`;
export const cookie = (req: Request, name: string) =>
  (req.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1) ?? "";
const page = (msg: string, status = 400) =>
  new Response(`<!doctype html><meta charset="utf-8"><title>FancyFiles</title><body style="font:16px system-ui;padding:40px;color:#16130f"><p>${msg}</p><p><a href="/">Volver</a></p>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });

/** GET /auth/google → a Google, con un `state` de un solo uso en cookie (contra CSRF del login). */
export function startGoogle(req: Request, env: GoogleEnv): Response {
  if (!env.GOOGLE_CLIENT_ID) return page("Entrar con Google no está configurado todavía.", 503);
  const url = new URL(req.url);
  const state = crypto.randomUUID();
  const to = new URL(AUTH_URL);
  to.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(url),
    response_type: "code",
    scope: "openid email profile",
    state,
    prompt: "select_account",
  }).toString();
  const secure = publicOrigin(url).startsWith("https:") ? "; Secure" : "";
  return new Response(null, {
    status: 302,
    headers: { location: to.toString(), "set-cookie": `${STATE_COOKIE}=${state}; Path=/auth; HttpOnly; SameSite=Lax; Max-Age=600${secure}` },
  });
}

/** GET /auth/google/callback → cambia el código, pide la cuenta a EasyBits y abre el documento nuevo. */
export async function finishGoogle(req: Request, env: GoogleEnv, after: AfterLogin): Promise<Response> {
  const url = new URL(req.url);
  if (url.searchParams.get("error")) return Response.redirect(`${publicOrigin(url)}/`, 302);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state || state !== cookie(req, STATE_COOKIE)) return page("El inicio de sesión venció. Inténtalo de nuevo.");
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return page("Entrar con Google no está configurado todavía.", 503);

  const tok = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri(url), grant_type: "authorization_code" }),
  }).then((r) => r.json() as Promise<{ access_token?: string }>).catch(() => ({}) as { access_token?: string });
  if (!tok.access_token) return page("Google no confirmó la cuenta. Inténtalo de nuevo.");
  const me = await fetch(USERINFO_URL, { headers: { authorization: `Bearer ${tok.access_token}` } })
    .then((r) => r.json() as Promise<{ email?: string; email_verified?: boolean; name?: string; picture?: string }>)
    .catch(() => ({}) as { email?: string; email_verified?: boolean; name?: string; picture?: string });
  if (!me.email || me.email_verified !== true) return page("Tu cuenta de Google no tiene un correo verificado.", 403);

  const email = me.email.trim().toLowerCase();
  const u = await userKey(email);
  const name = typeof me.name === "string" ? me.name.slice(0, 120) : undefined;
  const up = await userInstance(env, u).fetch(
    new Request("http://do/user/login", { method: "POST", body: JSON.stringify({ email, name, picture: me.picture }) }),
  );
  if (!up.ok) return page("No pudimos guardar tu cuenta. Inténtalo de nuevo.", 502);
  // Índice de altas (para el panel de administración): si falla, el login sigue.
  await indexInstance(env)
    .fetch(new Request("http://do/index/login", { method: "POST", body: JSON.stringify({ email, u, name }) }))
    .catch(() => null);
  const session: Session = { u, email, name, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 };
  const to = await after(session);
  const secure = publicOrigin(url).startsWith("https:") ? "; Secure" : "";
  const headers = new Headers({ location: to });
  headers.append("set-cookie", `${SESSION_COOKIE}=${await signSession(env.SECRET, session)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${secure}`);
  headers.append("set-cookie", `${STATE_COOKIE}=; Path=/auth; Max-Age=0`);
  return new Response(null, { status: 302, headers });
}
