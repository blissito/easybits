import type { Route } from "./+types/live-docs-export";
import { exportFromCell } from "~/.server/core/liveDocOperations";

// POST /api/v2/live-docs/export — lo llama la app de documentos vivos (célula) cuando alguien descarga el
// documento desde el editor. Firmado con LIVE_DOCS_SECRET (`x-eb-signature`); regresa el archivo.
export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  try {
    const f = await exportFromCell(await request.text(), request.headers.get("x-eb-signature"));
    return new Response(new Uint8Array(f.bytes), {
      headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" },
    });
  } catch (e) {
    if (e instanceof Response) return e;
    const status = (e as { status?: number }).status;
    if (status) return Response.json({ error: (e as Error).message }, { status: status >= 500 ? 502 : status });
    throw e;
  }
}
