import type { Route } from "./+types/document-docx";
import { authenticateRequest, requireAuth } from "~/.server/apiAuth";
import { toDocx } from "@ghostystudio/export/docx";
import { fromHtml } from "@ghostystudio/export/html";
import { designImageAllowed, wordImages } from "~/.server/core/liveDocExport";
import { db } from "~/.server/db";
import { verifyShareToken } from "~/.server/shareLinks";
import type { Section3 } from "~/lib/landing3/types";

// GET /api/v2/documents/:id/docx?token=<share-token>
// Exporta el documento a Word (.docx) desde el HTML de sus sections. Mismo auth
// que el PDF: share token (view/edit/download) o cookie/API key. Para el abogado:
// un botón "Descargar Word" → doc editable en Word real.
export async function loader({ request, params }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const shareTokenParam = url.searchParams.get("token");

  let ownerUserId: string;
  if (shareTokenParam) {
    const result = await verifyShareToken(shareTokenParam);
    if (!result.ok) return Response.json({ error: `Share token ${result.reason}` }, { status: 410 });
    if (result.link.resourceType !== "document" || result.link.resourceId !== params.id) {
      return Response.json({ error: "Share token does not grant access to this document" }, { status: 403 });
    }
    if (!["download", "edit", "view"].includes(result.payload.perm)) {
      return Response.json({ error: "Permission denied" }, { status: 403 });
    }
    ownerUserId = result.link.ownerId;
  } else {
    const ctx = requireAuth(await authenticateRequest(request));
    ownerUserId = ctx.user.id;
  }

  const landing = await db.landing.findFirst({
    where: { id: params.id!, ownerId: ownerUserId, version: 4 },
    select: { name: true, sections: true },
  });
  if (!landing) return Response.json({ error: "Document not found" }, { status: 404 });

  const sections = (((landing.sections as unknown) as Section3[]) || [])
    .filter((s) => s.id !== "__grapes_css__")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const inner = sections.map((s) => s.html).join("\n");
  const title = landing.name || "Documento";
  const bytes = await toDocx({ title, blocks: fromHtml(inner) }, { showTitle: false, image: wordImages({}, designImageAllowed) });

  const filename = (landing.name || "documento").replace(/[^a-zA-Z0-9_\-. ]/g, "_") + ".docx";
  return new Response(bytes as BodyInit, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${filename}"`,
    },
  });
}
