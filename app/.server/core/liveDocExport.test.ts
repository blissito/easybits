import { describe, it, expect } from "vitest";
import { codeTokens, docHtml, docOf, exportLiveDoc, highlightHtmlCode, wordImage } from "./liveDocExport";
// exportHtmlPdf se prueba con Chromium real fuera de vitest: test/setup.ts reemplaza `process` y Playwright no arranca.

describe("highlightHtmlCode (HTML que manda la célula)", () => {
  it("pinta el código con Shiki y respeta el texto escapado", async () => {
    const html = `<p>a</p><pre><code class="language-ts">const a: string = &quot;x&lt;y&quot;;</code></pre>`;
    const out = await highlightHtmlCode(html);
    expect(out).toMatch(/<span style="color:#/);
    expect(out).toContain("&quot;x&lt;y&quot;"); // vuelve a escaparse, nunca queda HTML vivo
    expect(out).toContain("<p>a</p>");
  });

  it("deja igual lo que no reconoce (sin lenguaje, lenguaje desconocido, con etiquetas adentro)", async () => {
    const html = `<pre><code>plain</code></pre><pre><code class="language-cobol">X</code></pre><pre><code class="language-ts"><b>x</b></code></pre>`;
    expect(await highlightHtmlCode(html)).toBe(html);
  });
});

const quote = {
  title: "Cotización",
  tax: "excl",
  currency: "MXN",
  items: [
    { id: "a", name: "Diseño", desc: "", price: 1200000, qty: 1, kind: "fixed", group: "", on: true },
    { id: "b", name: "Soporte", desc: "", price: 250000, qty: 2, kind: "optional", group: "", on: false },
  ],
  note: "",
  accepted: null,
};
const src = {
  title: "Cotización 1",
  markdown: "# Cotización 1\n\n| Concepto | Importe |\n|---|---|\n| Diseño | $12,000.00 |",
  blocks: [
    { type: "h1", md: "Cotización 1" },
    { type: "pricing", md: "| Concepto | Importe |\n|---|---|\n| Diseño | $12,000.00 |", quote },
    { type: "ol", md: "uno\ndos" },
    { type: "p", md: "a medias", status: "pending" },
  ],
};

describe("docOf: del documento de la célula al exportador", () => {
  it("la cotización va con sus datos y lo demás como markdown, sin lo que se está escribiendo", () => {
    expect(docOf(src).blocks).toEqual([
      { type: "md", md: "# Cotización 1" },
      { type: "pricing", pricing: quote },
      { type: "md", md: "1. uno\n2. dos" },
    ]);
  });
  it("sin los datos de la cotización usa el markdown completo", () => {
    expect(docOf({ ...src, blocks: src.blocks.map(({ quote: _q, ...b }) => b) }).blocks).toEqual([{ type: "md", md: src.markdown }]);
  });
  it("Excel: números y total con fórmula; Word: un .docx", async () => {
    const XLSX = await import("xlsx");
    const x = await exportLiveDoc(src, "xlsx");
    const sheet = XLSX.read(x.bytes, { cellFormula: true }).Sheets["Cotización"];
    const cells = Object.values(sheet) as { f?: string; v?: unknown }[];
    expect(cells.some((c) => c.f && c.v === 13920)).toBe(true); // 12,000 + IVA 16 %
    expect((await exportLiveDoc(src, "docx")).bytes.subarray(0, 2).toString()).toBe("PK");
  });
});

describe("piezas", () => {
  it("colorea el código por tramos y deja pasar lenguajes que no tiene", async () => {
    const lines = await codeTokens('const a = "b";\nlet c', "ts");
    expect(lines).toHaveLength(2);
    expect(lines![0][0]).toEqual({ text: "const", color: "#D73A49" });
    expect(await codeTokens("puts 1", "ruby")).toBeNull();
  });
  it("la página para imprimir: título sólo si falta, y ancho de imagen", async () => {
    expect(await docHtml({ title: "T", blocks: [{ type: "md", md: "![logo|395](https://cdn.example/x.png)" }] })).toMatch(/<h1>T<\/h1>.*<img[^>]*alt="logo" width="395"/s);
    expect(await docHtml({ title: "T", blocks: [{ type: "md", md: "# Otro" }] })).not.toContain("<h1>T</h1>");
  });
  it("WebP pasa a PNG para Word", async () => {
    const { default: sharp } = await import("sharp");
    const webp = await sharp({ create: { width: 4, height: 3, channels: 3, background: "#f00" } }).webp().toBuffer();
    expect(await wordImage(webp)).toMatchObject({ type: "png", width: 4, height: 3 });
    expect(await wordImage(Buffer.from("no es imagen"))).toBeNull();
  });
});

describe("fotos grandes en Word", () => {
  it("bajan a 1600 px en JPEG", async () => {
    const { default: sharp } = await import("sharp");
    const { randomBytes } = await import("node:crypto");
    const big = await sharp(randomBytes(2000 * 1000 * 3), { raw: { width: 2000, height: 1000, channels: 3 } }).png().toBuffer();
    const out = await wordImage(big);
    expect(out).toMatchObject({ type: "jpg", width: 1600, height: 800 });
    expect(out!.data.length).toBeLessThan(big.length);
  });
});
