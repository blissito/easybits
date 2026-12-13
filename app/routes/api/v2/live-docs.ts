import type { Route } from "./+types/live-docs";
import { authenticateRequest, requireAuth } from "~/.server/apiAuth";
import { liveDocs } from "~/.server/core/liveDocOperations";

// GET /api/v2/live-docs — tus documentos vivos
export async function loader({ request }: Route.LoaderArgs) {
  const ctx = requireAuth(await authenticateRequest(request));
  const items = await liveDocs(ctx).list();
  return Response.json({ items, nextCursor: null, hasMore: false, total: items.length });
}

// POST /api/v2/live-docs — { title?, markdown?, access? } → documento + liga (`share.url`; null con access=invited)
export async function action({ request }: Route.ActionArgs) {
  const ctx = requireAuth(await authenticateRequest(request));
  if (request.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
  const body = await request.json().catch(() => ({}));
  return Response.json(await liveDocs(ctx).create(body), { status: 201 });
}
