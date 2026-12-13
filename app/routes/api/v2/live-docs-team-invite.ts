import type { Route } from "./+types/live-docs-team-invite";
import { teamInviteFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/team-invite — la app de la célula avisa que alguien te pagó un lugar en su equipo;
// manda el correo. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`); sin sesión de usuario.
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const raw = await request.text();
  try {
    return Response.json(await teamInviteFromCell(raw, request.headers.get("x-eb-signature")));
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
