import { describe, it, expect } from "vitest";
import { highlightHtmlCode } from "./liveDocExport";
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

describe("celdas de CSV y Excel", async () => {
  const { safeText, parseAmount, xlsxCell } = await import("./liveDocExport");
  it("protege lo que Excel ejecutaría como fórmula, no los números", () => {
    expect(safeText("=HYPERLINK(\"x\")")).toBe("'=HYPERLINK(\"x\")");
    expect(safeText("+52 55")).toBe("'+52 55");
    expect(safeText("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(safeText("-5")).toBe("-5");
    expect(safeText("-$100.00")).toBe("-$100.00");
    expect(safeText("Diseño")).toBe("Diseño");
  });
  it("lee montos y números; deja texto lo que no lo es", () => {
    expect(parseAmount("$1,200.00")).toEqual({ n: 1200, money: true });
    expect(parseAmount("$14,117.20 MXN")).toEqual({ n: 14117.2, money: true });
    expect(parseAmount("7")).toEqual({ n: 7, money: false });
    expect(parseAmount("0142")).toBeNull();
    expect(parseAmount("16 %")).toBeNull();
    expect(parseAmount("5 pares")).toBeNull();
    expect(parseAmount("XAXX010101000")).toBeNull();
  });
  it("Excel: montos como número con formato de moneda", () => {
    expect(xlsxCell("$780.00")).toEqual({ t: "n", v: 780, z: '"$"#,##0.00' });
    expect(xlsxCell("2")).toEqual({ t: "n", v: 2 });
    expect(xlsxCell("=1+1")).toEqual({ t: "s", v: "'=1+1" });
  });
});
