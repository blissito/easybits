import type { Route } from "./+types/live-docs-privatize";
import { privatizeFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/privatize — lo llama la célula de documentos vivos (cuerpo firmado con LIVE_DOCS_SECRET en
// `x-eb-signature`). Ver `privatizeFromCell` en liveDocOperations.ts (imágenes privadas, 14-dic-2026).
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  try {
    const raw = await request.text();
    return Response.json(await privatizeFromCell(raw, request.headers.get("x-eb-signature")));
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
