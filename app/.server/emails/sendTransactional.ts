import { getSesTransport, getSesRemitent } from "./sendgridTransport";

const FALLBACK_ADDRESS = "no-reply@easybits.cloud";
/** SES: «Email address is not verified … identities failed the check in region …». */
export const isUnverifiedSender = (e: unknown) => {
  const x = e as { name?: string; Code?: string; message?: string } | null;
  return (x?.name === "MessageRejected" || x?.Code === "MessageRejected") && /not verified/i.test(x?.message || "");
};

/**
 * Generic transactional send over SES (backs the `send_email` MCP tool and the
 * broadcast sender). Returns the SES messageId. Throws on failure so callers
 * can surface the error.
 */
export async function sendTransactional(opts: {
  to: string | string[];
  subject: string;
  html: string;
  /** Texto ya armado o `{name, address}` (nodemailer codifica el nombre en RFC 2047 si lleva acentos). */
  from?: string | { name: string; address: string };
  replyTo?: string;
}): Promise<{ messageId: string }> {
  const mail = {
    from: opts.from ?? getSesRemitent(),
    to: opts.to,
    subject: opts.subject,
    html: opts.html,
    ...(opts.replyTo ? { replyTo: opts.replyTo } : {}),
  };
  try {
    const result = (await getSesTransport().sendMail(mail)) as { messageId: string };
    return { messageId: result.messageId };
  } catch (e) {
    // Remitente propio sin verificar en esta región de SES: el correo sale igual, con el mismo nombre y la
    // dirección de siempre (antes un remitente mal configurado tiraba cada invitación con un 500).
    if (!opts.from || !isUnverifiedSender(e)) throw e;
    const name = typeof opts.from === "string" ? undefined : opts.from.name;
    console.warn(`[sendTransactional] remitente sin verificar en SES, sale de ${FALLBACK_ADDRESS}`);
    const result = (await getSesTransport().sendMail({ ...mail, from: name ? { name, address: FALLBACK_ADDRESS } : getSesRemitent() })) as { messageId: string };
    return { messageId: result.messageId };
  }
}
