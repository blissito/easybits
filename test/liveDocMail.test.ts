import { describe, expect, it, vi } from "vitest";

const sent: { to: string; subject: string; from?: unknown; replyTo?: string }[] = [];
vi.mock("~/.server/emails/sendTransactional", () => ({ sendTransactional: async (m: never) => (sent.push(m), { messageId: "m" }) }));

const { cellMailHtml, mailFromCell } = await import("~/.server/core/liveDocMail");
const { signBody } = await import("../packages/live-docs/src/index");

const O = "https://fancyfiles.app";
const sign = async (b: object) => {
  const raw = JSON.stringify(b);
  return [raw, await signBody(process.env.LIVE_DOCS_SECRET!, raw)] as const;
};

describe("correos de sistema de la célula", () => {
  it("bienvenida: saluda por su nombre y no lleva remitente de persona", () => {
    const { subject, html } = cellMailHtml({ kind: "welcome", to: "ana@x.com", url: `${O}/docs`, name: "Ana López" });
    expect(subject).toBe("Te damos la bienvenida a FancyFiles");
    expect(html).toContain("Hola, Ana");
    expect(html).toContain("Crear un documento");
  });
  it("abrió / terminó / vence: frase natural, baja de un clic y todo escapado", () => {
    const actor = { name: "<b>Carla</b>", email: "carla@x.com" };
    const opened = cellMailHtml({ kind: "opened", to: "d@x.com", url: `${O}/d/a`, title: "Cotización", actor, offUrl: `${O}/off` });
    expect(opened.subject).toBe("<b>Carla</b> abrió «Cotización»");
    expect(opened.html).toContain("abrió tu invitación");
    expect(opened.html).toContain("&lt;b&gt;Carla&lt;/b&gt;");
    expect(opened.html).not.toContain("<b>Carla</b>");
    expect(opened.html).toContain(`${O}/off`);
    expect(cellMailHtml({ kind: "finished", to: "d@x.com", url: `${O}/d/a`, title: "T", actor }).subject).toContain("terminó de escribir");
    const acc = cellMailHtml({ kind: "accepted", to: "d@x.com", url: `${O}/d/a`, title: "Cotización Luna", actor, total: "$34,800.00 MXN" });
    expect(acc.subject).toContain("aceptó tu cotización");
    expect(acc.html).toContain("$34,800.00 MXN");
    const exp = cellMailHtml({ kind: "expiring", to: "d@x.com", url: `${O}/d/a`, title: "T", actor, expiresAt: "2026-12-17T12:00:00Z" });
    expect(exp.html).toContain("17 de diciembre");
    expect(exp.html).toContain("Reenviar la invitación");
  });
  it("firma, vigencia, tipo y tope", async () => {
    process.env.LIVE_DOCS_SECRET ||= "test-secret";
    const base = { kind: "opened", to: "dueno@x.com", url: `${O}/d/a`, title: "T", actor: { name: "Carla", email: "carla@x.com" }, at: Date.now() };
    await expect(mailFromCell(JSON.stringify(base), "x")).rejects.toMatchObject({ status: 401 });
    await expect(mailFromCell(...(await sign({ ...base, kind: "spam" })))).rejects.toMatchObject({ status: 400 });
    await expect(mailFromCell(...(await sign({ ...base, url: "javascript:alert(1)" })))).rejects.toMatchObject({ status: 400 });
    expect(await mailFromCell(...(await sign(base)))).toEqual({ ok: true });
    expect(sent.at(-1)).toMatchObject({ to: "dueno@x.com", replyTo: "carla@x.com" });
    const w = { kind: "welcome", to: "nuevo@x.com", url: `${O}/docs`, at: Date.now() };
    await mailFromCell(...(await sign(w)));
    await expect(mailFromCell(...(await sign(w)))).rejects.toMatchObject({ status: 429 });
  });
});
