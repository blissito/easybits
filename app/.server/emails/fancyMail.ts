// Plantilla de marca para TODOS los correos de FancyFiles (invitación, resumen de comentarios, equipo).
// Misma cabecera (logo FF en PNG: Gmail quita los SVG) y mismo pie; cada correo sólo pone su contenido.
// Tablas y estilos inline. Todo lo que viene de fuera se escapa, y una imagen sólo entra si es https del
// mismo origen que la liga del botón (la célula): nunca un `data:` ni un host ajeno.

const INK = "#16130f";
const TEXT = "#4a443c";
const GRAY = "#857d72";
const LINE = "#eae6df";
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** HTML ya seguro (armado con `h`). Un string suelto siempre se escapa. */
export type Html = { readonly __html: string };

export const esc = (s: string) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const isHtml = (v: unknown): v is Html => !!v && typeof v === "object" && "__html" in (v as object);
const part = (v: string | number | Html | Html[] | null | undefined): string =>
  v == null ? "" : Array.isArray(v) ? v.map(part).join("") : isHtml(v) ? v.__html : esc(String(v));

/** Plantilla etiquetada: el marcado es literal y cada valor interpolado se escapa (salvo otro `Html`). */
export function h(strs: TemplateStringsArray, ...vals: (string | number | Html | Html[] | null | undefined)[]): Html {
  return { __html: strs.reduce((out, s, i) => out + s + (i < vals.length ? part(vals[i]) : ""), "") };
}

/** Negritas en tinta dentro de un párrafo. */
export const strong = (s: string) => h`<b style="color:${INK}">${s}</b>`;

/** Los mismos colores que la app (cell/email-avatar.ts): si no llega el color, sale igual por el nombre. */
const AVATAR_COLORS = ["#e11d48", "#7c3aed", "#0891b2", "#16a34a", "#ea580c", "#db2777", "#2563eb", "#ca8a04"];
export const colorFor = (s: string) => {
  let x = 0;
  for (let i = 0; i < s.length; i++) x = (x * 31 + s.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[x % AVATAR_COLORS.length];
};
const initials = (n: string) =>
  (n || "?").trim().split(/\s+/).slice(0, 2).map((s) => [...s][0] || "").join("").toUpperCase() || "?";

/** URL de imagen aceptable: https, del mismo origen que la app, sin comillas ni espacios. */
export function safeImg(u: unknown, origin: string): string | null {
  if (typeof u !== "string" || !/^https:\/\/[^\s"'<>()]+$/.test(u)) return null;
  try {
    return new URL(u).origin === origin ? u : null;
  } catch {
    return null;
  }
}

export type MailWho = { name: string; avatar?: string; color?: string };

/** Avatar de 40 px: la foto (o el logo del agente) o las iniciales sobre su color. */
export function avatarHtml(who: MailWho, origin: string): Html {
  const src = safeImg(who.avatar, origin);
  if (src)
    return h`<img src="${src}" width="40" height="40" alt="${who.name}" style="display:block;width:40px;height:40px;border-radius:20px;border:0;box-shadow:0 0 0 1px ${LINE};object-fit:cover">`;
  const color = /^#[0-9a-f]{6}$/i.test(who.color || "") ? who.color! : colorFor(who.name);
  return h`<table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="40" height="40" align="center" valign="middle" style="width:40px;height:40px;border-radius:20px;background:${color};color:#ffffff;font-size:15px;font-weight:700;font-family:${FONT};line-height:40px;text-align:center">${initials(who.name)}</td></tr></table>`;
}

export interface FancyMail {
  /** Texto de vista previa en la bandeja (oculto en el cuerpo). */
  preheader: string;
  /** Ilustración arriba de la tarjeta (`/og/tpl-<slug>.jpg` o `/og/doc.jpg`). */
  art?: string;
  /** Quién manda (foto o iniciales) y qué hizo, en frase natural: «te invitó a <b>llenar</b>». */
  who?: MailWho & { verb: string | Html; /** Sin avatar en el renglón (cuando el cuerpo ya lo muestra). */ noAvatar?: boolean };
  /** Línea chica bajo esa frase (el permiso, como Google Docs): «Puedes editar». */
  note?: string;
  title: string;
  body: Html;
  cta: { label: string; url: string };
  /** Letra chica bajo el botón. */
  foot?: Html | string;
}

/** El correo completo. `origin` sale de la liga del botón: la marca, la portada y las fotos son de ahí. */
export function fancyMail(m: FancyMail): string {
  const origin = new URL(m.cta.url).origin;
  const art = safeImg(m.art, origin);
  const note = m.note ? h`<br><span style="display:inline-block;margin-top:2px;font-size:12.5px;color:${GRAY}">${m.note}</span>` : null;
  const who = m.who
    ? h`<tr><td style="padding:26px 28px 8px">
          <table role="presentation" cellpadding="0" cellspacing="0"><tr>
            ${m.who.noAvatar ? null : h`<td style="vertical-align:middle;padding-right:10px">${avatarHtml(m.who, origin)}</td>`}
            <td style="vertical-align:middle;font-size:14px;color:${TEXT};line-height:1.35"><b style="color:${INK}">${m.who.name}</b> ${m.who.verb}${note}</td>
          </tr></table>
        </td></tr>`
    : null;
  const doc = h`<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${m.title}</title></head>
<body style="margin:0;padding:0;background:#faf8f4">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;font-size:1px;line-height:1px">${m.preheader}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf8f4;font-family:${FONT};color:${INK}">
<tr><td align="center" style="padding:28px 16px 36px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
    <tr><td style="padding:0 4px 18px">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:middle;padding-right:8px"><img src="${origin}/brand/mark-96.png" width="28" height="28" alt="FancyFiles" style="display:block;width:28px;height:28px;border:0"></td>
        <td style="vertical-align:middle;font-size:17px;font-weight:600;letter-spacing:-.02em;color:${INK}">FancyFiles</td>
      </tr></table>
    </td></tr>
    <tr><td style="background:#ffffff;border:1px solid ${LINE};border-radius:18px;overflow:hidden">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        ${art ? h`<tr><td style="background:#fbf3e6;padding:0;line-height:0;border-radius:18px 18px 0 0;overflow:hidden"><img src="${art}" width="520" alt="Ilustración del documento" style="display:block;width:100%;height:auto;border:0;border-radius:18px 18px 0 0"></td></tr>` : null}
        ${who}
        <tr><td style="padding:${m.who ? "12px" : "26px"} 28px 0">
          <h1 style="margin:0;font-size:26px;line-height:1.2;letter-spacing:-.02em;font-weight:700;color:${INK}">${m.title}</h1>
          ${m.body}
        </td></tr>
        <tr><td style="padding:24px 28px 8px">
          <a href="${m.cta.url}" style="display:inline-block;background:${INK};color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:14px 22px;border-radius:12px">${m.cta.label}&nbsp;&nbsp;→</a>
        </td></tr>
        ${m.foot ? h`<tr><td style="padding:16px 28px 26px"><p style="margin:0;padding-top:16px;border-top:1px solid ${LINE};font-size:12.5px;line-height:1.55;color:${GRAY}">${m.foot}</p></td></tr>` : h`<tr><td style="padding:0 0 18px"></td></tr>`}
      </table>
    </td></tr>
    <tr><td align="center" style="padding:20px 8px 0;font-size:12px;line-height:1.6;color:${GRAY}">
      <b style="color:${TEXT}">FancyFiles</b> · documentos que se llenan entre dos, en vivo<br>
      <a href="${origin}" style="color:${GRAY}">${new URL(origin).host}</a> · un producto de EasyBits
    </td></tr>
  </table>
</td></tr>
</table>
</body></html>`;
  return doc.__html;
}

/** Párrafo estándar del cuerpo (15 px, texto cálido). */
export const para = (content: Html | string, first = false) =>
  h`<p style="margin:${first ? "12px" : "10px"} 0 0;font-size:15px;line-height:1.6;color:${TEXT}">${content}</p>`;

// ── Remitente de los correos de FancyFiles (14-dic-2026, aprobado por bliss) ──
// «<Nombre> vía FancyFiles» cuando hay una persona detrás (invitación, mención, resumen); «FancyFiles» en los
// avisos de sistema. ⚠️ La dirección tiene que estar verificada en la región de SES de EasyBits (SES_REGION,
// us-east-2): fancyfiles.app sólo lo está en us-east-1, y con ella SES rechazó TODOS los correos (14-dic).
// Hasta verificarla allá sale de no-reply@easybits.cloud; FANCY_FROM_ADDRESS la cambia sin deploy de código.
export const FANCY_FROM_ADDRESS = process.env.FANCY_FROM_ADDRESS || "no-reply@easybits.cloud";

/** Nombre seguro para el encabezado From: sin comillas, `<>`, `\`, CR/LF ni controles; espacios juntos; ≤ 60. */
export function safeSenderName(name: unknown): string {
  return String(name ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f"<>\\,;:@()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .trim();
}

/** El From: `{name, address}` (nodemailer lo codifica). Sin nombre útil, sólo «FancyFiles». */
export function fancySender(person?: unknown, app = "FancyFiles"): { name: string; address: string } {
  const who = safeSenderName(person);
  const brand = safeSenderName(app) || "FancyFiles";
  const room = 60 - ` vía ${brand}`.length;
  return { name: who ? `${who.slice(0, room).trim()} vía ${brand}` : brand, address: FANCY_FROM_ADDRESS };
}

/** Reply-To: el correo de quien invita o comenta, sólo si es una dirección limpia. */
export function safeReplyTo(email: unknown): string | undefined {
  const e = String(email ?? "").trim().toLowerCase();
  return /^[^\s@"<>,;:()\\]+@[^\s@"<>,;:()\\]+\.[a-z0-9-]{2,}$/.test(e) && e.length <= 254 ? e : undefined;
}
