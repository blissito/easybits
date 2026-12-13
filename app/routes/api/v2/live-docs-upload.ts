import type { Route } from "./+types/live-docs-upload";
import { uploadFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/upload — lo llama la app de documentos vivos (célula) cuando alguien sube una
// imagen desde el editor. Bytes en el cuerpo; `x-eb-meta` {doc, type, size, sha256, at} firmado con
// LIVE_DOCS_SECRET (`x-eb-signature`). Regresa {url} del CDN.
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  try {
    const bytes = Buffer.from(await request.arrayBuffer());
    const r = await uploadFromCell(bytes, request.headers.get("x-eb-meta"), request.headers.get("x-eb-signature"));
    return Response.json(r);
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
