// Exportar un documento vivo a PDF, Word, Excel o CSV. Parte del markdown del documento (lo mismo que
// ven todos en el editor). PDF con el navegador de la app (pagina bien la prosa), Word con
// html-to-docx, Excel/CSV con las tablas del documento.
import { Marked, marked, type Tokens } from "marked";
import * as XLSX from "xlsx";
import HTMLtoDOCX from "html-to-docx";
import { setContentAndWaitForAssets, withPage } from "./browserPool";
import { PUBLIC_ASSET_HOST, PUBLIC_BUCKET } from "../storage";

// Bloques de código con los mismos colores que el editor (Shiki, tema github-light). Shiki se carga la
// primera vez que un documento trae código, con el motor de expresiones de JS (sin WASM) y sólo la gramática
// de cada bloque. Mismos lenguajes que el selector del editor (FancyFiles cell/code-langs.ts).
const CODE_LANGS = new Set(["typescript", "javascript", "tsx", "jsx", "json", "shellscript", "python", "html", "css", "sql", "yaml", "markdown", "go", "rust", "php", "diff"]);
const CODE_THEME = "github-light";
/** Color base del tema: esos tokens no necesitan <span> (lo pone el <pre>). */
const CODE_FG = "#24292e";
const CODE_MAX = 40_000;
type ShikiHl = Awaited<ReturnType<typeof import("shiki").createHighlighter>>;
let shikiHl: Promise<ShikiHl> | null = null;

/** El código como HTML con colores en `style` (Chromium y Word los respetan), o null → texto plano. */
export async function highlightCode(text: string, lang: string | undefined): Promise<string | null> {
  const want = (lang || "").trim().split(/\s+/)[0]?.toLowerCase();
  if (!want || !text || text.length > CODE_MAX) return null;
  try {
    const shiki = await import("shiki");
    const info = shiki.bundledLanguagesInfo.find((l) => l.id === want || l.aliases?.includes(want));
    if (!info || !CODE_LANGS.has(info.id)) return null;
    const hl = await (shikiHl ||= (async () => {
      const { createJavaScriptRegexEngine } = await import("shiki/engine/javascript");
      return shiki.createHighlighter({ themes: [CODE_THEME], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }) });
    })().catch((e) => ((shikiHl = null), Promise.reject(e))));
    if (!hl.getLoadedLanguages().includes(info.id)) await hl.loadLanguage(info.id as never);
    return hl
      .codeToTokensBase(text, { lang: info.id as never, theme: CODE_THEME })
      .map((line) =>
        line
          .map((t) => {
            const fs = t.fontStyle ?? 0;
            const style = (t.color && t.color.toLowerCase() !== CODE_FG ? `color:${t.color};` : "") + (fs & 1 ? "font-style:italic;" : "") + (fs & 2 ? "font-weight:bold;" : "");
            return style ? `<span style="${style}">${esc(t.content)}</span>` : esc(t.content);
          })
          .join(""),
      )
      .join("\n");
  } catch {
    return null; // Sin color antes que sin exportar.
  }
}

/** Sólo las imágenes de nuestro CDN entran al archivo (las que subió el editor a Archivos). */
const imageAllowed = (src: string) => {
  try {
    const u = new URL(src);
    return u.protocol === "https:" && u.hostname === `${PUBLIC_BUCKET}.${PUBLIC_ASSET_HOST}`;
  } catch {
    return false;
  }
};

/**
 * Incrusta como data URL las imágenes permitidas (máx. 20, 10 MB c/u) y cambia las demás por su texto
 * alterno: ni Word ni el navegador del servidor descargan nada de un origen que puso el documento.
 */
/**
 * `resolved`: imágenes privadas del documento (`<app>/f/<doc>/<archivo>`) → liga firmada para leerlas.
 * Sólo las que resolvió EasyBits a partir del dueño del documento; nunca una liga que puso el documento.
 */
export async function inlineImages(html: string, allowed: (src: string) => boolean = imageAllowed, resolved: Record<string, string> = {}): Promise<string> {
  const found = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const cache = new Map<string, string | null>();
  let n = 0;
  for (const tag of new Set(found)) {
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, "&") || "";
    if (!cache.has(src)) {
      let data: string | null = null;
      const via = resolved[src];
      if ((via || allowed(src)) && n++ < 20) {
        const r = await fetch(via || src, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
        const type = r?.headers.get("content-type")?.split(";")[0] || "";
        if (r?.ok && type.startsWith("image/")) {
          const buf = Buffer.from(await r.arrayBuffer());
          if (buf.length <= 10 * 1024 * 1024) data = `data:${type};base64,${buf.toString("base64")}`;
        }
      }
      cache.set(src, data);
    }
  }
  return html.replace(/<img\b[^>]*>/g, (tag) => {
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, "&") || "";
    const data = cache.get(src);
    if (data) return tag.replace(/\ssrc="[^"]*"/, ` src="${data}"`);
    const alt = (tag.match(/\salt="([^"]*)"/) || [])[1] || "imagen";
    return `<em>[${alt}]</em>`;
  });
}

export const EXPORT_FORMATS = ["pdf", "docx", "xlsx", "csv"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];
export const isExportFormat = (v: unknown): v is ExportFormat => EXPORT_FORMATS.includes(v as ExportFormat);

const TYPES: Record<ExportFormat, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
};

export interface ExportedFile {
  bytes: Buffer;
  contentType: string;
  ext: ExportFormat;
  filename: string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** Texto plano de una celda o línea markdown (sin **, _, `, ligas). */
const plain = (s: string) =>
  s.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/(\*\*|__|\*|_|~~|`)/g, "").replace(/&nbsp;/g, " ").trim();

export function fileName(title: string, ext: string) {
  const base = title.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "documento";
  return `${base}.${ext}`;
}

/** Tablas del documento, cada una con el título más cercano que la precede. */
export function docTables(markdown: string): { name: string; rows: string[][] }[] {
  const out: { name: string; rows: string[][] }[] = [];
  let heading = "";
  for (const t of marked.lexer(markdown)) {
    if (t.type === "heading") heading = plain((t as Tokens.Heading).text);
    if (t.type === "table") {
      const tb = t as Tokens.Table;
      out.push({ name: heading || `Tabla ${out.length + 1}`, rows: [tb.header.map((c) => plain(c.text)), ...tb.rows.map((r) => r.map((c) => plain(c.text)))] });
    }
  }
  return out;
}

/** Sin tablas, el documento como una columna: un renglón por título, párrafo o punto de lista. */
function docLines(markdown: string): string[][] {
  const rows: string[][] = [];
  for (const t of marked.lexer(markdown)) {
    if (t.type === "heading" || t.type === "paragraph") rows.push([plain((t as Tokens.Text).text)]);
    else if (t.type === "list") for (const it of (t as Tokens.List).items) rows.push([(it.task ? (it.checked ? "☑ " : "☐ ") : "• ") + plain(it.text)]);
    else if (t.type === "blockquote" || t.type === "code") rows.push([plain((t as Tokens.Text).text)]);
  }
  return rows;
}

/**
 * Inyección de fórmulas (OWASP «CSV Injection», CWE-1236): un texto que empieza con = + - @ tab o CR lo ejecutaría
 * Excel como fórmula. Se le antepone «'». Los números de verdad (p. ej. -5 o -$100.00) no se tocan.
 */
export function safeText(v: string): string {
  return /^[=+\-@\t\r]/.test(v) && parseAmount(v) == null ? `'${v}` : v;
}

/**
 * Un monto o número escrito como texto («$1,200.00», «-3.5», «$14,117.20 MXN», «7») → número; lo demás → null.
 * No toca lo que lleva ceros a la izquierda (RFC, códigos, teléfonos) ni porcentajes.
 */
export function parseAmount(v: string): { n: number; money: boolean } | null {
  const m = v.trim().match(/^(-)?(\$)?\s?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(?:\s?MXN)?$/);
  if (!m || (!m[2] && /^0\d/.test(m[3]))) return null;
  const n = Number(m[3].replace(/,/g, "") + (m[4] ?? ""));
  return Number.isFinite(n) ? { n: m[1] ? -n : n, money: !!m[2] || /MXN$/.test(v.trim()) } : null;
}

/** Celda de Excel: los montos y números van como número (con formato de moneda), el texto protegido. */
export function xlsxCell(v: string): XLSX.CellObject {
  const a = parseAmount(v);
  if (a) return a.money ? { t: "n", v: a.n, z: '"$"#,##0.00' } : { t: "n", v: a.n };
  return { t: "s", v: safeText(v) };
}

const csvCell = (raw: string) => {
  const v = safeText(raw);
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
const toCsv = (rows: string[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n");

export async function docHtml(title: string, markdown: string) {
  // Bloques de código: se pintan antes (async) y el renderer sólo pega el resultado.
  const md = new Marked({
    async: true,
    gfm: true,
    walkTokens: async (t) => {
      if (t.type === "code") (t as Tokens.Code & { hl?: string | null }).hl = await highlightCode(t.text, t.lang);
    },
    renderer: {
      code(t) {
        const hl = (t as Tokens.Code & { hl?: string | null }).hl;
        const lang = (t.lang || "").trim().split(/\s+/)[0];
        return `<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${hl ?? esc(t.text)}\n</code></pre>\n`;
      },
    },
  });
  // El ancho que el editor guarda como `![texto|400](…)` (estilo Obsidian) pasa a width del <img>.
  const body = (await md.parse(markdown)).replace(
    /<img([^>]*?) alt="([^"]*?)\|(\d{2,4})"/g,
    (_m, pre: string, alt: string, w: string) => `<img${pre} alt="${alt}" width="${w}"`,
  ).replace(/<p>((?:\s*<img\b[^>]*>\s*){2,4})<\/p>/g, (_m, imgs: string) => {
    // Galería (2–4 imágenes en una línea): una tabla sin bordes, que respetan Chromium (PDF) y Word.
    const list = imgs.match(/<img\b[^>]*>/g)!;
    const w = Math.floor(640 / list.length) - 8; // ancho útil de Carta con estos márgenes ≈ 640 px
    const cells = list.map((t) => `<td style="border:0px solid #ffffff">${t.replace(/\swidth="\d+"/, "").replace(/^<img/, `<img width="${w}"`)}</td>`).join("");
    return `<table class="gallery" border="0" style="border:0px solid #ffffff"><tr>${cells}</tr></table>`;
  });
  const head = /^\s*#\s/.test(markdown) ? "" : `<h1>${esc(title)}</h1>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
  body { font: 11.5pt/1.55 "Helvetica Neue", Arial, sans-serif; color:#111827; }
  h1 { font-size:22pt; margin:0 0 10pt; } h2 { font-size:15pt; margin:16pt 0 6pt; } h3 { font-size:12.5pt; margin:12pt 0 4pt; }
  p { margin:0 0 7pt; } ul, ol { margin:0 0 7pt; padding-left:18pt; } li { margin:2pt 0; }
  table { border-collapse:collapse; width:100%; margin:6pt 0 10pt; font-size:10.5pt; }
  th, td { border:1px solid #d1d5db; padding:5pt 7pt; text-align:left; vertical-align:top; } th { background:#f3f4f6; }
  blockquote { margin:0 0 8pt; padding:2pt 0 2pt 10pt; border-left:3px solid #d1d5db; color:#4b5563; }
  img { display:block; max-width:100%; height:auto; margin:6pt 0 10pt; }
  table.gallery { table-layout:fixed; margin:6pt 0 10pt; } table.gallery td { border:0; padding:0 4pt; }
  table.gallery td:first-child { padding-left:0; } table.gallery td:last-child { padding-right:0; }
  table.gallery img { width:100%; height:1.9in; object-fit:cover; margin:0; border-radius:4pt; }
  code { font-family: Menlo, monospace; font-size:10pt; }
  pre { background:#f8f9fb; color:#24292e; border:1px solid #e7e9ed; padding:8pt 10pt; border-radius:6pt; white-space:pre-wrap; overflow-wrap:anywhere; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  tr, li, blockquote { break-inside:avoid; } h1, h2, h3 { break-after:avoid; }
</style></head><body>${head}${body}</body></html>`;
}

/**
 * Word (html-to-docx) junta los renglones de un <pre> y tira los espacios que quedan entre dos <span>: el
 * código se vuelve un párrafo por renglón y los espacios, no separables. Los colores siguen en cada <span>.
 */
export function docxCode(html: string): string {
  return html.replace(/<pre><code([^>]*)>([\s\S]*?)<\/code><\/pre>/g, (_m, attrs: string, inner: string) => {
    const lines = inner.replace(/\n$/, "").split("\n");
    const nbsp = (l: string) => l.replace(/(^|>)([^<]+)/g, (_x, a: string, t: string) => a + t.replace(/ /g, "\u00a0").replace(/\t/g, "\u00a0\u00a0"));
    return lines.map((l) => `<p class="code" style="margin:0;font-family:Courier New,monospace;font-size:9.5pt"><code${attrs}>${nbsp(l) || "\u00a0"}</code></p>`).join("") + "<p>\u00a0</p>";
  });
}

export interface ExportBrand { text: string; url?: string }

export async function exportLiveDoc(
  doc: { title: string; markdown: string },
  format: ExportFormat,
  opts: { brand?: ExportBrand; images?: Record<string, string> } = {},
): Promise<ExportedFile> {
  const brand = opts.brand;
  const brandLabel = brand ? `${brand.text}${brand.url ? ` · ${brand.url.replace(/^https:\/\//, "")}` : ""}` : "";
  const { title, markdown } = doc;
  const done = (bytes: Buffer): ExportedFile => ({ bytes, contentType: TYPES[format], ext: format, filename: fileName(title, format) });

  if (format === "csv") {
    const tables = docTables(markdown);
    const text = tables.length ? tables.map((t) => toCsv(t.rows)).join("\r\n\r\n") : toCsv(docLines(markdown));
    return done(Buffer.from("﻿" + text + (brand ? `\r\n\r\n${csvCell(brandLabel)}` : ""), "utf8")); // BOM: Excel abre bien los acentos
  }
  if (format === "xlsx") {
    const wb = XLSX.utils.book_new();
    const tables = docTables(markdown);
    const sheets = tables.length ? tables : [{ name: title || "Documento", rows: docLines(markdown) }];
    const used = new Set<string>();
    for (const t of sheets) {
      let name = t.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31).trim() || "Hoja";
      for (let i = 2; used.has(name); i++) name = `${name.slice(0, 27)} (${i})`;
      used.add(name);
      const ws = XLSX.utils.aoa_to_sheet((brand ? [...t.rows, [], [brandLabel]] : t.rows).map((r) => r.map(xlsxCell)));
      ws["!cols"] = (t.rows[0] ?? []).map((_, c) => ({ wch: Math.min(60, Math.max(10, ...t.rows.map((r) => (r[c] ?? "").length + 2))) }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    }
    return done(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
  }
  let html = await inlineImages(await docHtml(title, markdown), undefined, opts.images);
  // Marca de agua (plan gratis de la app que exporta): en Word, un renglón final; en PDF, el pie de cada página.
  if (brand && format === "docx")
    html = html.replace("</body>", `<p style="color:#9ca3af;font-size:9pt">${esc(brand.text)}${brand.url ? ` · <a href="${esc(brand.url)}">${esc(brand.url.replace(/^https:\/\//, ""))}</a>` : ""}</p></body>`);
  if (format === "docx") {
    html = docxCode(html);
    const out = await HTMLtoDOCX(html, null, { title, font: "Arial", fontSize: 23, table: { row: { cantSplit: true } } });
    return done(Buffer.isBuffer(out) ? out : Buffer.from(await (out as Blob).arrayBuffer()));
  }
  const pdf = await withPage(async (page) => {
    await page.setContent(html, { waitUntil: "load" });
    return page.pdf({
      format: "Letter",
      printBackground: true,
      margin: { top: "0.8in", bottom: "0.8in", left: "0.9in", right: "0.9in" },
      ...brandFooter(brand),
    });
  });
  return done(Buffer.from(pdf));
}

/** Marca de agua del plan gratis en el pie de cada página del PDF (la decide la app, no EasyBits). */
function brandFooter(brand?: ExportBrand) {
  if (!brand) return {};
  const label = `${brand.text}${brand.url ? ` · ${brand.url.replace(/^https:\/\//, "")}` : ""}`;
  return {
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: `<div style="width:100%;font:8px Helvetica,Arial,sans-serif;color:#9ca3af;text-align:center;">${esc(label)}</div>`,
  };
}

// ── PDF desde el HTML que arma la célula ─────────────────────────────────────
// La célula manda el documento ya pintado como en el editor (cell/print.ts de FancyFiles: estilos, cotización
// como componente, `@page`); aquí sólo se imprime. Las imágenes se incrustan (`inlineImages`) y la página no puede
// pedir nada a la red salvo las fuentes de Google.

/** Tope del HTML que acepta (el mismo de la célula). */
export const PRINT_HTML_MAX = 8 * 1024 * 1024;
const PRINT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** Colores de Shiki en los bloques de código (el HTML de la célula los trae como texto), igual que `docHtml`. */
export async function highlightHtmlCode(html: string): Promise<string> {
  const re = /<pre><code class="language-([\w#+.-]{1,24})">([^<]*)<\/code><\/pre>/g;
  const found = [...html.matchAll(re)];
  if (!found.length) return html;
  const out = new Map<string, string>();
  for (const m of found) {
    if (out.has(m[0])) continue;
    const hl = await highlightCode(unesc(m[2]), m[1]);
    out.set(m[0], hl == null ? m[0] : `<pre><code class="language-${m[1]}">${hl}</code></pre>`);
  }
  return html.replace(re, (m) => out.get(m) ?? m);
}

/**
 * El HTML llega ya pintado: la página no corre JavaScript ni service workers (estos podrían saltarse el `route` que
 * bloquea la red).
 */
const PRINT_PAGE = { emulate: { javaScriptEnabled: false, serviceWorkers: "block" } };

/** Pie de cada hoja: «3 / 6» y, en el plan gratis de la app, su marca. Sin estilos de la página: van en línea. */
function printFooter(brand?: ExportBrand) {
  const label = brand ? `${esc(brand.text)}${brand.url ? ` · ${esc(brand.url.replace(/^https:\/\//, ""))}` : ""} · ` : "";
  return {
    displayHeaderFooter: true,
    headerTemplate: "<span></span>",
    footerTemplate: `<div style="width:100%;font:8px Helvetica,Arial,sans-serif;color:#9ca3af;text-align:center;">${label}<span class="pageNumber"></span> / <span class="totalPages"></span></div>`,
  };
}

export async function exportHtmlPdf(
  doc: { title: string; html: string },
  opts: { brand?: ExportBrand; images?: Record<string, string> } = {},
): Promise<ExportedFile> {
  const html = await inlineImages(await highlightHtmlCode(doc.html), undefined, opts.images);
  const pdf = await withPage(async (page) => {
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      return u.protocol === "https:" && PRINT_HOSTS.has(u.hostname) ? route.continue() : route.abort();
    });
    await setContentAndWaitForAssets(page, html);
    // tagged + outline: PDF accesible (lectores de pantalla) y con índice de títulos; en Playwright vienen apagados.
    return page.pdf({ printBackground: true, preferCSSPageSize: true, tagged: true, outline: true, ...printFooter(opts.brand) });
  }, PRINT_PAGE);
  return { bytes: Buffer.from(pdf), contentType: TYPES.pdf, ext: "pdf", filename: fileName(doc.title, "pdf") };
}
