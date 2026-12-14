import { describe, expect, it, vi } from "vitest";

const sendMail = vi.fn();
vi.mock("../app/.server/emails/sendgridTransport", () => ({
  getSesTransport: () => ({ sendMail }),
  getSesRemitent: () => "Brenda de EasyBits <no-reply@easybits.cloud>",
}));
const { sendTransactional, isUnverifiedSender } = await import("../app/.server/emails/sendTransactional");

const rejected = Object.assign(new Error("Email address is not verified. The following identities failed the check in region US-EAST-2: x"), { name: "MessageRejected" });

describe("sendTransactional: remitente sin verificar en SES", () => {
  it("reintenta con la dirección verificada y el MISMO nombre", async () => {
    sendMail.mockReset().mockRejectedValueOnce(rejected).mockResolvedValueOnce({ messageId: "m1" });
    const r = await sendTransactional({ to: "a@b.co", subject: "s", html: "h", from: { name: "Ana vía FancyFiles", address: "no-reply@fancyfiles.app" } });
    expect(r.messageId).toBe("m1");
    expect(sendMail.mock.calls[1][0].from).toEqual({ name: "Ana vía FancyFiles", address: "no-reply@easybits.cloud" });
  });
  it("otros errores (o sin remitente propio) se lanzan igual", async () => {
    sendMail.mockReset().mockRejectedValueOnce(new Error("Throttling"));
    await expect(sendTransactional({ to: "a@b.co", subject: "s", html: "h", from: { name: "X", address: "x@y.z" } })).rejects.toThrow("Throttling");
    sendMail.mockReset().mockRejectedValueOnce(rejected);
    await expect(sendTransactional({ to: "a@b.co", subject: "s", html: "h" })).rejects.toThrow(/not verified/);
    expect(isUnverifiedSender(rejected)).toBe(true);
  });
});
