// Exportar un documento vivo a PDF, Word, Excel o CSV. Parte del markdown del documento (lo mismo que
// ven todos en el editor). PDF con el navegador de la app (pagina bien la prosa), Word con
// html-to-docx, Excel/CSV con las tablas del documento.
import { marked, type Tokens } from "marked";
import * as XLSX from "xlsx";
import HTMLtoDOCX from "html-to-docx";
import { withPage } from "./browserPool";
import { PUBLIC_ASSET_HOST, PUBLIC_BUCKET } from "../storage";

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
export async function inlineImages(html: string, allowed: (src: string) => boolean = imageAllowed): Promise<string> {
  const found = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
  const cache = new Map<string, string | null>();
  let n = 0;
  for (const tag of new Set(found)) {
    const src = (tag.match(/\ssrc="([^"]*)"/) || [])[1]?.replace(/&amp;/g, "&") || "";
    if (!cache.has(src)) {
      let data: string | null = null;
      if (allowed(src) && n++ < 20) {
        const r = await fetch(src, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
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

const csvCell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const toCsv = (rows: string[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n");

export function docHtml(title: string, markdown: string) {
  // El ancho que el editor guarda como `![texto|400](…)` (estilo Obsidian) pasa a width del <img>.
  const body = (marked.parse(markdown, { async: false, gfm: true }) as string).replace(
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
  code { font-family: Menlo, monospace; font-size:10pt; } pre { background:#f3f4f6; padding:8pt; border-radius:4pt; }
  tr, li, blockquote { break-inside:avoid; } h1, h2, h3 { break-after:avoid; }
</style></head><body>${head}${body}</body></html>`;
}

export interface ExportBrand { text: string; url?: string }

export async function exportLiveDoc(
  doc: { title: string; markdown: string },
  format: ExportFormat,
  opts: { brand?: ExportBrand } = {},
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
      const ws = XLSX.utils.aoa_to_sheet(brand ? [...t.rows, [], [brandLabel]] : t.rows);
      ws["!cols"] = (t.rows[0] ?? []).map((_, c) => ({ wch: Math.min(60, Math.max(10, ...t.rows.map((r) => (r[c] ?? "").length + 2))) }));
      XLSX.utils.book_append_sheet(wb, ws, name);
    }
    return done(XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer);
  }
  let html = await inlineImages(docHtml(title, markdown));
  // Marca de agua (plan gratis de la app que exporta): en Word, un renglón final; en PDF, el pie de cada página.
  if (brand && format === "docx")
    html = html.replace("</body>", `<p style="color:#9ca3af;font-size:9pt">${esc(brand.text)}${brand.url ? ` · <a href="${esc(brand.url)}">${esc(brand.url.replace(/^https:\/\//, ""))}</a>` : ""}</p></body>`);
  if (format === "docx") {
    const out = await HTMLtoDOCX(html, null, { title, font: "Arial", fontSize: 23, table: { row: { cantSplit: true } } });
    return done(Buffer.isBuffer(out) ? out : Buffer.from(await (out as Blob).arrayBuffer()));
  }
  const pdf = await withPage(async (page) => {
    await page.setContent(html, { waitUntil: "load" });
    return page.pdf({
      format: "Letter",
      printBackground: true,
      margin: { top: "0.8in", bottom: "0.8in", left: "0.9in", right: "0.9in" },
      ...(brand
        ? {
            displayHeaderFooter: true,
            headerTemplate: "<span></span>",
            footerTemplate: `<div style="width:100%;font:8px Helvetica,Arial,sans-serif;color:#9ca3af;text-align:center;">${esc(brandLabel)}</div>`,
          }
        : {}),
    });
  });
  return done(Buffer.from(pdf));
}
