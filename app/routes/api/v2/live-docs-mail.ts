import type { Route } from "./+types/live-docs-mail";
import { mailFromCell } from "~/.server/core/liveDocMail";

// POST /api/v2/live-docs/mail — correos de sistema de la célula (bienvenida, «abrió», «terminó», «vence pronto»).
// La célula decide a quién y cuándo; aquí se pinta y se manda. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`).
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const raw = await request.text();
  try {
    return Response.json(await mailFromCell(raw, request.headers.get("x-eb-signature")));
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
