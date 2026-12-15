// Exportar un documento vivo a PDF, Word, Excel o CSV. Los archivos los arma `@ghostystudio/export` (el mismo paquete
// que usa Ghosty Studio); aquí sólo va lo que necesita servidor: bajar imágenes, colorear código e imprimir el PDF.
import {
  type Brand,
  type CodeToken,
  type ExportBlock,
  type ExportDoc,
  type Pricing,
  type ResolvedImage,
  PRINT_CSS,
  docToCsv,
  expand,
  imageInfo,
  pdfOptions,
  repeatHeads,
  toHtml,
  toXlsx,
} from "@ghostystudio/export";
import { toDocx } from "@ghostystudio/export/docx";
import { setContentAndWaitForAssets, withPage } from "./browserPool";
import { PUBLIC_ASSET_HOST, PUBLIC_BUCKET, normalizePublicAssetUrl } from "../storage";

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

/** El código en tramos de color, un arreglo por renglón; null → texto plano. */
export async function codeTokens(text: string, lang: string | undefined): Promise<CodeToken[][] | null> {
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
    return hl.codeToTokensBase(text, { lang: info.id as never, theme: CODE_THEME }).map((line) =>
      line.map((t) => {
        const fs = t.fontStyle ?? 0;
        return { text: t.content, ...(t.color && t.color.toLowerCase() !== CODE_FG ? { color: t.color } : {}), ...(fs & 1 ? { italic: true } : {}), ...(fs & 2 ? { bold: true } : {}) };
      }),
    );
  } catch {
    return null; // Sin color antes que sin exportar.
  }
}

/** Lo mismo como HTML, para el que manda la célula ya pintado. */
const tokensHtml = (lines: CodeToken[][]) =>
  lines
    .map((l) =>
      l
        .map((t) => {
          const style = (t.color ? `color:${t.color};` : "") + (t.italic ? "font-style:italic;" : "") + (t.bold ? "font-weight:bold;" : "");
          return style ? `<span style="${style}">${esc(t.text)}</span>` : esc(t.text);
        })
        .join(""),
    )
    .join("\n");

/** Sólo las imágenes de nuestro CDN entran al archivo (las que subió el editor a Archivos). */
const imageAllowed = (src: string) => {
  try {
    const u = new URL(src);
    return u.protocol === "https:" && u.hostname === `${PUBLIC_BUCKET}.${PUBLIC_ASSET_HOST}`;
  } catch {
    return false;
  }
};

const MAX_IMAGES = 20;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Los bytes de una imagen, o null si no es una imagen o no se pudo leer. */
async function fetchImage(url: string): Promise<{ bytes: Buffer; type: string } | null> {
  const r = await fetch(url, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
  const type = r?.headers.get("content-type")?.split(";")[0] || "";
  if (!r?.ok || !type.startsWith("image/")) return null;
  const bytes = Buffer.from(await r.arrayBuffer());
  return bytes.length <= MAX_IMAGE_BYTES ? { bytes, type } : null;
}

/**
 * Incrusta como data URL las imágenes permitidas (máx. 20, 10 MB c/u) y cambia las demás por su texto
 * alterno: el navegador del servidor no descarga nada de un origen que puso el documento.
 *
 * `resolved`: imágenes privadas del documento (`<app>/f/<doc>/<archivo>`) → liga firmada para leerlas.
 * Sólo las que resolvió EasyBits a partir del dueño del documento; nunca una liga que puso el documento.
 */
export async function inlineImages(html: string, allowed: (src: string) => boolean = imageAllowed, resolved: Record<string, string> = {}): Promise<string> {
  const found = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const cache = new Map<string, string | null>();
  let n = 0;
  for (const tag of new Set(found)) {
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, "&") || "";
    if (cache.has(src)) continue;
    const via = resolved[src];
    const img = (via || allowed(src)) && n++ < MAX_IMAGES ? await fetchImage(via || src) : null;
    // Las fotos grandes, reducidas: lo demás (SVG, GIF, WebP) va tal cual.
    const small = img && img.bytes.length > 400_000 && /^image\/(png|jpeg)$/.test(img.type) ? await wordImage(img.bytes) : null;
    const type = small ? (small.type === "jpg" ? "image/jpeg" : "image/png") : img?.type;
    cache.set(src, img ? `data:${type};base64,${Buffer.from(small?.data ?? img.bytes).toString("base64")}` : null);
  }
  return html.replace(/<img\b[^>]*>/g, (tag) => {
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, "&") || "";
    const data = cache.get(src);
    if (data) return tag.replace(/\ssrc="[^"]*"/, ` src="${data}"`);
    const alt = (tag.match(/\salt="([^"]*)"/) || [])[1] || "imagen";
    return `<em>[${alt}]</em>`;
  });
}

/** Una imagen lista para Word: WebP, AVIF y SVG pasan a PNG (Word no los muestra) y las fotos grandes se reducen. */
export async function wordImage(bytes: Uint8Array): Promise<ResolvedImage | null> {
  const known = imageInfo(bytes);
  if (known && bytes.length <= 400_000) return known;
  const { default: sharp } = await import("sharp");
  if (known) {
    // Una foto grande a 1600 px (≈ 250 ppp a lo ancho de la hoja). Con transparencia sigue en PNG; un GIF no se toca.
    if (known.type === "gif") return known;
    const img = sharp(bytes).rotate().resize({ width: 1600, withoutEnlargement: true });
    const opaque = known.type === "jpg" || (await sharp(bytes).stats().then((s) => s.isOpaque, () => false));
    const small = await (opaque ? img.jpeg({ quality: 82, mozjpeg: true }) : img.png()).toBuffer().catch(() => null);
    return (small && small.length < bytes.length && imageInfo(new Uint8Array(small))) || known;
  }
  const png = await sharp(bytes).resize({ width: 1600, withoutEnlargement: true }).png().toBuffer().catch(() => null);
  return png && imageInfo(new Uint8Array(png));
}

/**
 * Para los documentos del editor de diseño: además de nuestro CDN, las fotos de stock que ofrece y nuestro sitio.
 * Cualquier otro origen sale como su texto alterno (el servidor no baja URLs que puso el documento).
 */
const STOCK_HOSTS = new Set(["images.pexels.com", "images.unsplash.com", "www.easybits.cloud"]);
export const designImageAllowed = (src: string) => imageAllowed(src) || (URL.canParse(src) && new URL(src).protocol === "https:" && STOCK_HOSTS.has(new URL(src).hostname));

/** Las imágenes para Word, con las mismas reglas que `inlineImages`. */
export function wordImages(resolved: Record<string, string> = {}, allowed: (src: string) => boolean = imageAllowed) {
  const cache = new Map<string, Promise<ResolvedImage | null>>();
  return (raw: string) => {
    const src = normalizePublicAssetUrl(raw);
    const via = resolved[src] || (allowed(src) ? src : "");
    if (!via) return null;
    if (!cache.has(src)) cache.set(src, cache.size < MAX_IMAGES ? fetchImage(via).then((i) => (i ? wordImage(i.bytes) : null)) : Promise.resolve(null));
    return cache.get(src)!;
  };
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
export function fileName(title: string, ext: string) {
  const base = title.normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "documento";
  return `${base}.${ext}`;
}

/** Un bloque del documento tal como lo manda la célula. Una cotización trae además sus datos en `quote`. */
export interface SnapBlock { type: string; md: string; status?: string; lang?: string; quote?: unknown }
export interface ExportSource { title: string; markdown: string; blocks?: SnapBlock[] }

const each = (md: string, f: (line: string, i: number) => string) => md.split("\n").map(f).join("\n");
function blockMd(b: SnapBlock): string {
  switch (b.type) {
    case "h1": return `# ${b.md}`;
    case "h2": return `## ${b.md}`;
    case "h3": return `### ${b.md}`;
    case "li": case "todo": return each(b.md, (l) => `- ${l}`);
    case "ol": return each(b.md, (l, i) => `${i + 1}. ${l}`);
    case "quote": return each(b.md, (l) => `> ${l}`);
    case "code": return "```" + (b.lang ?? "") + "\n" + b.md + "\n```";
    case "hr": return "---";
    default: return b.md;
  }
}

const isPricing = (q: unknown): q is Pricing => !!q && typeof q === "object" && Array.isArray((q as Pricing).items);

/**
 * El documento para exportar. Con los datos de sus cotizaciones, cada una sale como componente (tabla nativa en Word,
 * hoja con fórmulas en Excel); sin ellos (una célula vieja), como la tabla de su markdown.
 */
export function docOf(src: ExportSource): ExportDoc {
  if (!src.blocks?.some((b) => b.type === "pricing" && isPricing(b.quote))) return { title: src.title, blocks: [{ type: "md", md: src.markdown }] };
  const blocks: ExportBlock[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length) blocks.push({ type: "md", md: run.join("\n\n") });
    run = [];
  };
  for (const b of src.blocks) {
    if (b.status === "pending") continue; // lo está escribiendo alguien
    if (b.type === "pricing" && isPricing(b.quote)) {
      flush();
      blocks.push({ type: "pricing", pricing: b.quote });
    } else run.push(blockMd(b));
  }
  flush();
  return { title: src.title, blocks };
}

const PAGE_CSS = `
  @page { size: Letter; margin: 0.8in 0.9in; }
  body { font: 11.5pt/1.55 "Helvetica Neue", Arial, sans-serif; color:#111827; margin:0; padding:0 1px; }
  h1 { font-size:22pt; margin:0 0 10pt; } h2 { font-size:15pt; margin:16pt 0 6pt; } h3 { font-size:12.5pt; margin:12pt 0 4pt; }
  p { margin:0 0 7pt; } ul, ol { margin:0 0 7pt; padding-left:18pt; } li { margin:2pt 0; } small { color:#6b7280; }
  table { border-collapse:collapse; width:100%; margin:6pt 0 10pt; font-size:10.5pt; }
  th, td { border:1px solid #d1d5db; padding:5pt 7pt; text-align:left; vertical-align:top; } th { background:#f3f4f6; }
  blockquote { margin:0 0 8pt; padding:2pt 0 2pt 10pt; border-left:3px solid #d1d5db; color:#4b5563; }
  img { display:block; max-width:100%; height:auto; margin:6pt 0 10pt; } .gallery img { width:100%; height:1.9in; object-fit:cover; border-radius:4pt; }
  code { font-family: Menlo, monospace; font-size:10pt; } .pricing { break-inside:avoid; }
  pre { background:#f8f9fb; color:#24292e; border:1px solid #e7e9ed; padding:8pt 10pt; border-radius:6pt; }
`;

/** La página para imprimir cuando no la manda la célula (API, MCP y CLI). */
export async function docHtml(doc: ExportDoc): Promise<string> {
  const blocks = await Promise.all(
    expand(doc.blocks).map(async (b) => (b.type === "code" ? { ...b, lines: (await codeTokens(b.code, b.lang)) ?? undefined } : b)),
  );
  const first = blocks[0];
  const head = first?.type === "heading" && first.level === 1 ? "" : `<h1>${esc(doc.title)}</h1>`;
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${esc(doc.title)}</title><style>${PAGE_CSS}${PRINT_CSS}</style></head><body>${head}${toHtml({ ...doc, blocks })}</body></html>`;
}

export type ExportBrand = Brand;

export async function exportLiveDoc(
  src: ExportSource,
  format: ExportFormat,
  opts: { brand?: ExportBrand; images?: Record<string, string> } = {},
): Promise<ExportedFile> {
  const { brand, images } = opts;
  const doc = docOf(src);
  if (format === "pdf") return exportHtmlPdf({ title: src.title, html: await docHtml(doc) }, opts);
  const bytes =
    format === "csv" ? docToCsv(doc, { brand }) : format === "xlsx" ? toXlsx(doc, { brand }) : await toDocx(doc, { brand, image: wordImages(images), highlight: codeTokens });
  return { bytes: Buffer.from(bytes as string), contentType: TYPES[format], ext: format, filename: fileName(src.title, format) };
}

// ── PDF ─────────────────────────────────────
// La célula manda el documento ya pintado como en el editor (cell/print.ts de FancyFiles: estilos, cotización
// como componente, `@page`); aquí sólo se imprime. Las imágenes se incrustan (`inlineImages`) y la página no puede
// pedir nada a la red salvo las fuentes de Google.

/** Tope del HTML que acepta (el mismo de la célula). */
export const PRINT_HTML_MAX = 8 * 1024 * 1024;
const PRINT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** Colores de Shiki en los bloques de código (el HTML de la célula los trae como texto), igual que el editor. */
export async function highlightHtmlCode(html: string): Promise<string> {
  const re = /<pre><code class="language-([\w#+.-]{1,24})">([^<]*)<\/code><\/pre>/g;
  const found = [...html.matchAll(re)];
  if (!found.length) return html;
  const out = new Map<string, string>();
  for (const m of found) {
    if (out.has(m[0])) continue;
    const hl = await codeTokens(unesc(m[2]), m[1]);
    out.set(m[0], hl ? `<pre><code class="language-${m[1]}">${tokensHtml(hl)}</code></pre>` : m[0]);
  }
  return html.replace(re, (m) => out.get(m) ?? m);
}

/**
 * El HTML llega ya pintado: la página no corre JavaScript ni service workers (estos podrían saltarse el `route` que
 * bloquea la red).
 */
const PRINT_PAGE = { emulate: { javaScriptEnabled: false, serviceWorkers: "block" } };

export async function exportHtmlPdf(
  doc: { title: string; html: string },
  opts: { brand?: ExportBrand; images?: Record<string, string> } = {},
): Promise<ExportedFile> {
  // El editor pinta el encabezado de sus tablas sin <thead>: `repeatHeads` hace que se repita en cada hoja.
  const html = await inlineImages(repeatHeads(await highlightHtmlCode(doc.html)), undefined, opts.images);
  const pdf = await withPage(async (page) => {
    await page.route("**/*", (route) => {
      const u = new URL(route.request().url());
      return u.protocol === "https:" && PRINT_HOSTS.has(u.hostname) ? route.continue() : route.abort();
    });
    await setContentAndWaitForAssets(page, html);
    return page.pdf(pdfOptions({ brand: opts.brand }));
  }, PRINT_PAGE);
  return { bytes: Buffer.from(pdf), contentType: TYPES.pdf, ext: "pdf", filename: fileName(doc.title, "pdf") };
}
