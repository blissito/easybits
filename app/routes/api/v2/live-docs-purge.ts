import type { Route } from "./+types/live-docs-purge";
import { purgeFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/purge — lo llama la app de documentos vivos (célula) al borrar un documento,
// para que sus imágenes no queden huérfanas. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`); sin sesión de usuario.
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const raw = await request.text();
  try {
    return Response.json(await purgeFromCell(raw, request.headers.get("x-eb-signature")));
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
