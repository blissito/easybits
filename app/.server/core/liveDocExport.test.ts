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
