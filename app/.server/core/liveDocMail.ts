// Correos de sistema de FancyFiles (y de cualquier app de documentos vivos). La célula decide A QUIÉN y CUÁNDO
// (bienvenida al primer login, «abrió», «terminó», «la invitación vence»); EasyBits sólo pinta con
// `fancyMail()` y manda, con tope por destinatario. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`).
import { verifyBody } from "../../../packages/live-docs/src/index";
import { sendTransactional } from "../emails/sendTransactional";
import { fancyMail, fancySender, h, para, safeReplyTo, strong, type Html } from "../emails/fancyMail";

export const MAIL_KINDS = ["welcome", "opened", "finished", "expiring", "accepted"] as const;
export type MailKind = (typeof MAIL_KINDS)[number];

export interface CellMail {
  kind: MailKind;
  to: string;
  /** Liga del botón (https). */
  url: string;
  app?: string;
  /** Título del documento (todos menos `welcome`). */
  title?: string;
  /** La persona de quien se avisa: invitada que abrió o terminó, o a quien vence la invitación. */
  actor?: { name?: string; email?: string; avatar?: string; color?: string };
  /** `expiring`: cuándo vence (ISO). */
  expiresAt?: string;
  /** `accepted`: total ya formateado por la célula («$34,800.00 MXN»). */
  total?: string;
  /** Baja de un clic de ESTE tipo de aviso en ESTE documento. */
  offUrl?: string;
  art?: string;
  /** Nombre de quien entra (bienvenida). */
  name?: string;
}

const https = (u: unknown) => (typeof u === "string" && /^https:\/\//.test(u) ? u.slice(0, 600) : undefined);
const day = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(+d) ? d.toLocaleDateString("es-MX", { day: "numeric", month: "long" }) : null;
};

/** Asunto y HTML de cada tipo (separado para probarlo): todo el texto viene escapado por `h`. */
export function cellMailHtml(m: CellMail): { subject: string; html: string } {
  const app = String(m.app || "FancyFiles").slice(0, 40);
  const title = String(m.title || "Sin título").slice(0, 200);
  const actor = String(m.actor?.name || m.actor?.email?.split("@")[0] || "Alguien").slice(0, 80);
  const off = https(m.offUrl);
  const offLine = (what: string) => (off ? h`¿Muchos avisos? <a href="${off}" style="color:#857d72">Deja de recibir ${what} de este documento</a>.` : undefined);
  const who = (verb: string | Html) => ({ name: actor, avatar: m.actor?.avatar, color: m.actor?.color, verb });
  switch (m.kind) {
    case "welcome": {
      const first = String(m.name || "").trim().split(/\s+/)[0]?.slice(0, 40);
      return {
        subject: `Te damos la bienvenida a ${app}`,
        html: fancyMail({
          preheader: "Crea un documento, invita a quien lo llena y ve cada cambio con su nombre.",
          art: m.art,
          title: first ? `Hola, ${first}` : `Te damos la bienvenida a ${app}`,
          body: h`${para(h`En ${strong(app)} creas un documento, invitas a quien lo tiene que llenar y lo ven juntos en vivo. Cada cambio queda con su nombre, fecha y hora.`, true)}${para(
            "Empieza con una plantilla (cotización, contrato, minuta) o en blanco. Si usas un agente de IA, conéctalo desde «Compartir» y escribe en el documento contigo.",
          )}`,
          cta: { label: "Crear un documento", url: m.url },
          foot: "Recibiste este correo porque entraste con Google. Sólo se manda una vez.",
        }),
      };
    }
    case "opened":
      return {
        subject: `${actor} abrió «${title.slice(0, 80)}»`,
        html: fancyMail({
          preheader: `${actor} abrió tu invitación. Cuando escriba, lo verás con su nombre.`,
          art: m.art,
          who: who(h`abrió tu invitación`),
          title,
          body: para("Cuando escriba, cada cambio aparece con su nombre, fecha y hora. Te avisamos cuando termine.", true),
          cta: { label: "Ver el documento", url: m.url },
          foot: offLine("«abrió»"),
        }),
      };
    case "finished":
      return {
        subject: `${actor} terminó de escribir en «${title.slice(0, 80)}»`,
        html: fancyMail({
          preheader: `${actor} escribió en el documento y lo cerró.`,
          art: m.art,
          who: who(h`terminó de ${strong("escribir")}`),
          title,
          body: para("Escribió en el documento y lo cerró. En «Autoría» ves qué escribió cada quien.", true),
          cta: { label: "Ver lo que escribió", url: m.url },
          foot: offLine("«terminó»"),
        }),
      };
    case "accepted": {
      const total = String(m.total || "").slice(0, 40) || undefined;
      return {
        subject: `${actor} aceptó tu cotización «${title.slice(0, 80)}»`,
        html: fancyMail({
          preheader: `${actor} aceptó${total ? ` por ${total}` : ""}. Quedó firmada con su nombre, fecha y huella.`,
          art: m.art,
          who: who(h`aceptó tu ${strong("cotización")}`),
          note: total ? `Total aceptado: ${total}` : undefined,
          title,
          body: para("La cotización quedó cerrada con su nombre, correo, fecha y hora, y una huella del documento en el historial. Ya no se puede cambiar.", true),
          cta: { label: "Ver la cotización", url: m.url },
          foot: offLine("«aceptó»"),
        }),
      };
    }
    case "expiring": {
      const until = day(m.expiresAt);
      return {
        subject: `La invitación de ${actor} a «${title.slice(0, 80)}» vence pronto`,
        html: fancyMail({
          preheader: `${actor} todavía no escribe${until ? ` y su liga vence el ${until}` : ""}.`,
          art: m.art,
          who: who(h`todavía no escribe`),
          note: until ? `Su liga vence el ${until}` : undefined,
          title,
          body: para("Si aún lo necesitas, reenvíale la invitación: le llega una liga nueva, sólo suya.", true),
          cta: { label: "Reenviar la invitación", url: m.url },
          foot: offLine("«vence pronto»"),
        }),
      };
    }
  }
}

/** Tope por destinatario y tipo (la bienvenida: una al día). */
const mailLog = new Map<string, number[]>();
const PER_HOUR: Record<MailKind, number> = { welcome: 1, opened: 20, finished: 20, expiring: 20, accepted: 20 };

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function mailFromCell(rawBody: string, signature: string | null) {
  const secret = process.env.LIVE_DOCS_SECRET || "";
  if (!(await verifyBody(secret, rawBody, signature))) throw bad("Firma inválida", 401);
  const b = JSON.parse(rawBody) as Partial<CellMail> & { at?: number };
  if (!b.at || Math.abs(Date.now() - b.at) > 5 * 60_000) throw bad("Aviso vencido", 401);
  if (!MAIL_KINDS.includes(b.kind as MailKind)) throw bad(`kind: ${MAIL_KINDS.join(" | ")}`);
  const kind = b.kind as MailKind;
  const to = String(b.to || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) throw bad("Correo inválido");
  const url = https(b.url);
  if (!url) throw bad("Liga inválida");
  const now = Date.now();
  const key = `${kind}:${to}`;
  const window = kind === "welcome" ? 86_400_000 : 3_600_000;
  const recent = (mailLog.get(key) ?? []).filter((t) => now - t < window);
  if (recent.length >= PER_HOUR[kind]) throw bad("Demasiados avisos para este correo", 429);
  mailLog.set(key, [...recent, now]);
  const { subject, html } = cellMailHtml({ ...(b as CellMail), kind, to, url, art: https(b.art), offUrl: https(b.offUrl) });
  const app = String(b.app || "FancyFiles").slice(0, 40);
  // De la persona de quien se avisa (y Reply-To a su correo): el dueño le contesta directo, como Google Docs.
  const person = kind === "welcome" ? undefined : String(b.actor?.name || "").slice(0, 80) || undefined;
  await sendTransactional({ to, subject, html, from: fancySender(person, app), replyTo: kind === "welcome" ? undefined : safeReplyTo(b.actor?.email) });
  return { ok: true };
}
