import { describe, expect, it, vi } from "vitest";

vi.mock("~/.server/emails/sendTransactional", () => ({ sendTransactional: async () => ({ messageId: "m" }) }));

const { fancyMail, avatarHtml, h, colorFor, fancySender, safeReplyTo, safeSenderName } = await import("~/.server/emails/fancyMail");
const { inviteHtml, notifyHtml, teamInviteHtml, cutWords } = await import("~/.server/core/liveDocOperations");

const O = "https://fancyfiles.app";
const invite = (over: Record<string, unknown> = {}) => ({
  to: "ana@example.com",
  name: "Ana",
  url: `${O}/d/abc123?t=tok`,
  title: "Contrato de servicios",
  role: "edit" as const,
  expiresAt: "2027-01-12T00:00:00.000Z",
  from: "Héctor BlisS",
  ...over,
});

describe("plantilla de marca de FancyFiles", () => {
  it("misma cabecera y pie, preheader oculto y alt en cada imagen", () => {
    const html = fancyMail({ preheader: "hola", title: "T", body: h`<p>x</p>`, cta: { label: "Abrir", url: `${O}/x` }, art: `${O}/og/doc.jpg`, who: { name: "Ana", verb: "te invitó a" } });
    expect(html).toContain(`${O}/brand/mark-96.png`);
    expect(html).toContain("documentos que se llenan entre dos, en vivo");
    expect(html).toContain("un producto de EasyBits");
    expect(html).toMatch(/display:none[^>]*>hola/);
    for (const img of html.match(/<img\b[^>]*>/g) ?? []) expect(img).toMatch(/\salt="[^"]+"/);
    expect(html).not.toMatch(/<svg/i);
  });

  it("escapa todo lo que viene de fuera", () => {
    const html = inviteHtml(invite({ title: "<script>alert(1)</script>", from: 'Eve "><img src=x onerror=1>', name: "<b>" }));
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>,");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&quot;&gt;&lt;img");
  });

  it("frase natural por rol, sin pastilla, y el permiso como Google Docs", () => {
    const e = inviteHtml(invite({ role: "edit" }));
    expect(e).toMatch(/te invitó a <b[^>]*>llenar<\/b>/);
    expect(e).toContain(">Puedes editar<");
    expect(e).not.toContain("Llenar juntos");
    expect(e).not.toContain("text-transform:uppercase");
    expect(inviteHtml(invite({ role: "comment" }))).toMatch(/te invitó a <b[^>]*>comentar<\/b>[\s\S]*Puedes comentar/);
    const v = inviteHtml(invite({ role: "view" }));
    expect(v).toContain("te compartió");
    expect(v).toContain(">Puedes ver<");
    expect(v).toContain(`${O}/og/mail-doc-view.jpg`);
  });

  it("avatar: foto si hay una URL de la app", () => {
    const a = avatarHtml({ name: "Ana", avatar: `${O}/u/0123456789abcdef0123456789abcdef.jpg` }, O).__html;
    expect(a).toContain(`<img src="${O}/u/0123456789abcdef0123456789abcdef.jpg"`);
    expect(a).toContain('alt="Ana"');
  });

  it("avatar: sin foto, iniciales sobre su color (el de la app)", () => {
    const a = avatarHtml({ name: "Ana López" }, O).__html;
    expect(a).not.toContain("<img");
    expect(a).toContain(">AL<");
    expect(a).toContain(`background:${colorFor("Ana López")}`);
    expect(avatarHtml({ name: "Ana", color: "#16a34a" }, O).__html).toContain("background:#16a34a");
    expect(avatarHtml({ name: "Ana", color: "red;x:1" }, O).__html).toContain(`background:${colorFor("Ana")}`);
  });

  it("avatar: un agente lleva su logo o su robot en PNG de la app", () => {
    const html = notifyHtml({ title: "Doc", app: "FancyFiles", url: `${O}/open/abc`, items: [{ kind: "reply", actor: "Claude", avatar: `${O}/brand/agent-claude.png`, excerpt: "listo" }, { kind: "reply", actor: "Bot", avatar: `${O}/brand/robot-3.png` }] });
    expect(html).toContain(`src="${O}/brand/agent-claude.png"`);
    expect(html).toContain(`src="${O}/brand/robot-3.png"`);
  });

  it("nunca mete un data: ni una imagen de otro host", () => {
    const data = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    const all = [
      inviteHtml(invite(), { who: { avatar: data }, art: data }),
      inviteHtml(invite(), { who: { avatar: "https://evil.example/x.jpg" }, art: "http://fancyfiles.app/og/doc.jpg" }),
      notifyHtml({ title: "D", app: "FancyFiles", url: `${O}/open/abc`, art: data, items: [{ kind: "reply", actor: "A", avatar: data }] }),
      teamInviteHtml({ to: "a@b.co", from: "Ana", app: "FancyFiles", url: `${O}/auth/google`, who: { avatar: 'https://fancyfiles.app/u/x.jpg" onerror="1' } }),
    ];
    for (const html of all) {
      expect(html).not.toContain("data:");
      expect(html).not.toContain("evil.example");
      expect(html).not.toContain("onerror");
      expect(html).not.toContain("http://fancyfiles.app/og");
    }
  });

  it("la invitación sin portada usa la general del documento", () => {
    expect(inviteHtml(invite())).toContain(`${O}/og/mail-doc.jpg`);
    expect(inviteHtml(invite(), { art: `${O}/og/tpl-cotizacion.jpg` })).toContain(`${O}/og/tpl-cotizacion.jpg`);
  });
});

describe("texto por rol", () => {
  it("quien sólo ve no lee que escribirá", () => {
    const v = inviteHtml(invite({ role: "view" }));
    expect(v).not.toContain("escribas");
    expect(v).toContain("entrará como tú");
    expect(inviteHtml(invite({ role: "comment" }))).toContain("comentará como tú");
    expect(inviteHtml(invite({ role: "edit" }))).toContain("escribirá como tú");
  });
});

describe("remitente de FancyFiles", () => {
  it("«<Nombre> vía FancyFiles» con la dirección de fancyfiles.app", () => {
    expect(fancySender("Héctor BlisS")).toEqual({ name: "Héctor BlisS vía FancyFiles", address: "no-reply@easybits.cloud" });
    expect(fancySender("")).toEqual({ name: "FancyFiles", address: "no-reply@easybits.cloud" });
    expect(fancySender(undefined).name).toBe("FancyFiles");
  });
  it("sanea el nombre: sin comillas, <>, CR/LF ni encabezados inyectados; tope de 60", () => {
    expect(safeSenderName('Ana "La Jefa" <ana@x.com>')).toBe("Ana La Jefa ana x.com");
    expect(safeSenderName("Ana\r\nBcc: victima@x.com")).toBe("Ana Bcc victima x.com");
    expect(safeSenderName("a\\b")).toBe("a b");
    expect(safeSenderName("x".repeat(200))).toHaveLength(60);
    const long = fancySender("Ñ".repeat(80)).name;
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith(" vía FancyFiles")).toBe(true);
    expect(fancySender("   ").name).toBe("FancyFiles");
  });
  it("Reply-To sólo con un correo limpio", () => {
    expect(safeReplyTo("Ana@X.com")).toBe("ana@x.com");
    expect(safeReplyTo("ana@x.com\r\nBcc: y@z.com")).toBeUndefined();
    expect(safeReplyTo('"a"@x.com')).toBeUndefined();
    expect(safeReplyTo("")).toBeUndefined();
  });

  describe("invitación que nace de un comentario o con mensaje", () => {
    it("cita lo resaltado, el comentario con su autor y «Responder» abre el hilo", () => {
      const html = inviteHtml(invite({ role: "comment", from: "Héctor" }), {
        comment: { quote: "IVA (16 %) [$0.00]", body: "Revisa el IVA, <b>por favor</b>", thread: "th_abc123xyz" },
      });
      expect(html).toContain("te mencionó en un comentario");
      expect(html).toContain("IVA (16 %) [$0.00]");
      expect(html).toContain("Revisa el IVA, &lt;b&gt;por favor&lt;/b&gt;");
      expect(html).toContain(`${O}/d/abc123?t=tok#th_abc123xyz`);
      expect(html).toContain("Responder");
      expect(html).not.toContain("<b>por favor</b>");
    });
    it("foto una sola vez (en el comentario), nunca iniciales si hay foto, y portada sin texto", () => {
      const html = inviteHtml(invite({ role: "comment", from: "Héctor BlisS" }), { who: { avatar: `${O}/u/${"a".repeat(32)}.jpg` }, comment: { body: "hola", thread: "th_abc123xyz" } });
      expect(html.split(`${O}/u/${"a".repeat(32)}.jpg`).length - 1).toBe(1);
      expect(html).not.toContain(">HB<");
      expect(html).toContain(`${O}/og/mail-doc-comment.jpg`);
    });
    it("un hilo con forma rara no se pega a la liga", () => {
      const html = inviteHtml(invite(), { comment: { body: "hola", thread: '"><script>' } });
      expect(html).toContain(`${O}/d/abc123?t=tok"`);
      expect(html).not.toContain("<script>");
    });
    it("con mensaje desde Compartir: va citado con su avatar; sin mensaje queda igual que antes", () => {
      const withMsg = inviteHtml(invite({ from: "Héctor" }), { message: "Llénalo antes del viernes" });
      expect(withMsg).toContain("Llénalo antes del viernes");
      expect(inviteHtml(invite())).toContain("Es un documento en vivo: lo llenan juntos en tiempo real.");
    });
    it("cutWords corta en palabra con «…»", () => {
      expect(cutWords("corto", 280)).toBe("corto");
      const long = "palabra ".repeat(60);
      const c = cutWords(long, 280);
      expect(c.length).toBeLessThanOrEqual(281);
      expect(c.endsWith("palabra…")).toBe(true);
    });
  });
});
