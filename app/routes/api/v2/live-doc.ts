import type { Route } from "./+types/live-doc";
import { authenticateRequest, requireAuth } from "~/.server/apiAuth";
import { liveDocs } from "~/.server/core/liveDocOperations";

// GET    /api/v2/live-docs/:id                 contenido (bloques con id + markdown)
// GET    /api/v2/live-docs/:id/alarms          alarmas del documento
// GET    /api/v2/live-docs/:id/export?format=  el archivo (pdf | docx | xlsx | csv), para descargar
// GET    /api/v2/live-docs/:id/history         revisiones (quién cambió qué y cuándo); ?evidence=1 = bitácora con hashes
export async function loader({ request, params }: Route.LoaderArgs) {
  const ctx = requireAuth(await authenticateRequest(request));
  const { id, op } = params as { id: string; op?: string };
  if (op === "alarms") return Response.json(await liveDocs(ctx).alarms(id));
  if (op === "export") {
    const f = await liveDocs(ctx).download(id, new URL(request.url).searchParams.get("format") || "");
    return new Response(new Uint8Array(f.bytes), {
      headers: { "content-type": f.contentType, "content-disposition": `attachment; filename="${f.filename}"`, "cache-control": "no-store" },
    });
  }
  if (op === "history") {
    const evidence = new URL(request.url).searchParams.get("evidence");
    return Response.json(await liveDocs(ctx).history(id, { evidence: evidence === "1" || evidence === "true" }));
  }
  if (op) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json(await liveDocs(ctx).get(id));
}

// PATCH  /api/v2/live-docs/:id                 { ops?, append?, title?, baseRev? }
// DELETE /api/v2/live-docs/:id
// POST   /api/v2/live-docs/:id/share           { role?: edit|view, days? } → { url, role, expiresAt, access } (abre el acceso general si hacía falta)
// POST   /api/v2/live-docs/:id/export           { format } → { url, urlExpiresAt, fileId, filename } (privada, 24 h)
//                                               { access: invited|view|edit } → { access } (sólo cambia quién entra con liga anónima)
//                                              { to, name? } → invitación personal por correo: { invited, name, role, expiresAt } (sin url)
// POST   /api/v2/live-docs/:id/alarms          { url, block, template?, everyMinutes?, at? }
// DELETE /api/v2/live-docs/:id/alarms/:alarmId
export async function action({ request, params }: Route.ActionArgs) {
  const ctx = requireAuth(await authenticateRequest(request));
  const docs = liveDocs(ctx);
  const body = request.method === "DELETE" ? {} : await request.json().catch(() => ({}));
  const { id, op, alarmId } = params as { id: string; op?: string; alarmId?: string };
  if (!op && request.method === "PATCH") return Response.json(await docs.edit(id, body));
  if (!op && request.method === "DELETE") return Response.json(await docs.delete(id));
  if (op === "share" && request.method === "POST") return Response.json(await docs.share(id, body));
  if (op === "open" && request.method === "POST") return Response.json(await docs.open(id));
  if (op === "export" && request.method === "POST") return Response.json(await docs.export(id, body));
  if (op === "alarms" && !alarmId && request.method === "POST") return Response.json(await docs.schedule(id, body), { status: 201 });
  if (op === "alarms" && alarmId && request.method === "DELETE") return Response.json(await docs.unschedule(id, alarmId));
  return Response.json({ error: "Method not allowed" }, { status: 405 });
}
