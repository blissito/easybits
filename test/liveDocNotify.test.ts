import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: { to: unknown; subject: string; html: string }[] = [];
vi.mock("~/.server/emails/sendTransactional", () => ({
  sendTransactional: async (o: { to: unknown; subject: string; html: string }) => {
    sent.push(o);
    return { messageId: "m" };
  },
}));

const { notifyFromCell, notifyHtml, NOTIFY_PER_HOUR } = await import("~/.server/core/liveDocOperations");
const { signBody } = await import("../packages/live-docs/src/ticket");

const SECRET = "s3cret-de-prueba";
const payload = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    to: "ana@example.com",
    title: "Contrato <b>",
    app: "FancyFiles",
    url: "https://fancyfiles.app/open/abc123?thread=th_1",
    offUrl: "https://fancyfiles.app/api/docs/abc123/notify-off?k=x",
    items: [{ kind: "mention", actor: "Beto <script>", quote: "precio", excerpt: "@Ana revisa <img src=x>", url: "https://fancyfiles.app/open/abc123?thread=th_1" }],
    at: Date.now(),
    ...over,
  });

describe("avisos de comentarios desde la célula", () => {
  beforeEach(() => {
    process.env.LIVE_DOCS_SECRET = SECRET;
    sent.length = 0;
  });

  it("rechaza sin firma válida", async () => {
    const raw = payload();
    await expect(notifyFromCell(raw, "nope")).rejects.toMatchObject({ status: 401 });
    expect(sent).toHaveLength(0);
  });

  it("rechaza un aviso vencido", async () => {
    const raw = payload({ at: Date.now() - 10 * 60_000 });
    await expect(notifyFromCell(raw, await signBody(SECRET, raw))).rejects.toMatchObject({ status: 401 });
  });

  it("manda un correo con todo escapado", async () => {
    const raw = payload({ to: "escape@example.com" });
    const r = await notifyFromCell(raw, await signBody(SECRET, raw));
    expect(r).toEqual({ ok: true, sent: 1 });
    expect(sent[0].to).toBe("escape@example.com");
    expect(sent[0].subject).toContain("te mencionó");
    expect(sent[0].html).not.toContain("<script>");
    expect(sent[0].html).not.toContain("<img src=x>");
    expect(sent[0].html).toContain("&lt;script&gt;");
    expect(sent[0].html).toContain("Deja de recibir");
  });

  it("no pone ligas que no sean https", () => {
    const html = notifyHtml({ title: "x", app: "A", url: "https://a.b", items: [{ kind: "reply", actor: "x", url: "javascript:alert(1)" }] });
    expect(html).not.toContain("javascript:");
  });

  it("topa los correos por destinatario y hora", async () => {
    for (let i = 0; i < NOTIFY_PER_HOUR; i++) {
      const raw = payload({ to: "tope@example.com" });
      await notifyFromCell(raw, await signBody(SECRET, raw));
    }
    const raw = payload({ to: "tope@example.com" });
    await expect(notifyFromCell(raw, await signBody(SECRET, raw))).rejects.toMatchObject({ status: 429 });
  });
});
