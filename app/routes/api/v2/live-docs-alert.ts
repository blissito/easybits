import type { Route } from "./+types/live-docs-alert";
import { alertFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/alert — la célula avisa que algo falla (muchos 5xx);
// manda el correo al admin. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`); sin sesión de usuario.
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const raw = await request.text();
  try {
    return Response.json(await alertFromCell(raw, request.headers.get("x-eb-signature")));
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
