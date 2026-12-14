// Copia del documento pintada en el servidor (título y cuerpo) para el primer cuadro: el patrón de
// Liveblocks/Yjs de «snapshot del servidor hasta que el editor en vivo sincroniza». Así la transición entre
// páginas captura el documento real y no un «Cargando…»; el editor la reemplaza en el mismo cuadro.
//
// Recorre el Y.XmlFragment nodo por nodo (mismos nombres que TipTap/y-prosemirror) y ESCAPA todo el
// texto y los atributos: nunca usa `toString()` del XML, que no escapa y abriría XSS.
import * as Y from "yjs";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
/** Sólo ligas http(s), mailto y rutas relativas: nada de `javascript:`. */
const safeUrl = (u: unknown) => (/^(https?:|mailto:|\/|#)/i.test(String(u ?? "").trim()) ? esc(u) : "#");

type Delta = Array<{ insert: unknown; attributes?: Record<string, any> }>;

function inline(t: Y.XmlText): string {
  return (t.toDelta() as Delta)
    .map(({ insert, attributes: a = {} }) => {
      if (typeof insert !== "string") return "";
      let h = esc(insert);
      if (a.code) h = `<code>${h}</code>`;
      if (a.bold) h = `<strong>${h}</strong>`;
      if (a.italic) h = `<em>${h}</em>`;
      if (a.underline) h = `<u>${h}</u>`;
      if (a.strike) h = `<s>${h}</s>`;
      if (a.highlight) h = `<mark>${h}</mark>`;
      if (a.link?.href) h = `<a href="${safeUrl(a.link.href)}" rel="noopener noreferrer nofollow">${h}</a>`;
      return h;
    })
    .join("");
}

function children(el: Y.XmlElement | Y.XmlFragment): string {
  return el
    .toArray()
    .map((c) => (c instanceof Y.XmlText ? inline(c) : c instanceof Y.XmlElement ? node(c) : ""))
    .join("");
}

function node(el: Y.XmlElement): string {
  const a = el.getAttributes() as Record<string, any>;
  const inner = () => children(el);
  switch (el.nodeName) {
    case "paragraph": {
      const h = inner();
      return `<p>${h || "<br>"}</p>`;
    }
    case "heading": {
      const l = Math.min(6, Math.max(1, Number(a.level) || 1));
      return `<h${l}>${inner()}</h${l}>`;
    }
    case "bulletList": return `<ul>${inner()}</ul>`;
    case "orderedList": return `<ol${Number(a.start) > 1 ? ` start="${Number(a.start)}"` : ""}>${inner()}</ol>`;
    case "listItem": return `<li>${inner()}</li>`;
    case "taskList": return `<ul data-type="taskList">${inner()}</ul>`;
    case "taskItem":
      return `<li data-type="taskItem" data-checked="${a.checked ? "true" : "false"}"><label><input type="checkbox"${a.checked ? " checked" : ""} disabled><span></span></label><div>${inner()}</div></li>`;
    case "blockquote": return `<blockquote>${inner()}</blockquote>`;
    case "codeBlock": return `<pre><code>${inner()}</code></pre>`;
    case "horizontalRule": return "<hr>";
    case "hardBreak": return "<br>";
    case "image": return `<img src="${safeUrl(a.src)}" alt="${esc(a.alt)}"${a.width ? ` width="${Number(a.width) || ""}"` : ""}>`;
    case "gallery": return `<div class="gallery" data-gallery="">${inner()}</div>`;
    case "table": return `<div class="tableWrapper"><table><tbody>${inner()}</tbody></table></div>`;
    case "tableRow": return `<tr>${inner()}</tr>`;
    case "tableHeader":
    case "tableCell": {
      const tag = el.nodeName === "tableHeader" ? "th" : "td";
      const span = `${Number(a.colspan) > 1 ? ` colspan="${Number(a.colspan)}"` : ""}${Number(a.rowspan) > 1 ? ` rowspan="${Number(a.rowspan)}"` : ""}`;
      return `<${tag}${span}>${inner()}</${tag}>`;
    }
    default: return `<div>${inner()}</div>`;
  }
}

/** HTML del cuerpo (campo «default» del editor) y título (`meta.title`), listo para el primer cuadro. */
export function ydocToHtml(doc: Y.Doc, maxBlocks = 400): { title: string; html: string } {
  const frag = doc.getXmlFragment("default");
  const blocks = frag.toArray().slice(0, maxBlocks);
  const html = blocks.map((c) => (c instanceof Y.XmlElement ? node(c) : c instanceof Y.XmlText ? `<p>${inline(c)}</p>` : "")).join("");
  // Documento vacío: el mismo aviso que pinta el editor, para que no aparezca de golpe al cambiar.
  const empty = blocks.length <= 1 && html.replace(/<[^>]+>/g, "") === "";
  return { title: String(doc.getMap("meta").get("title") ?? ""), html: empty ? '<p class="is-editor-empty is-empty" data-placeholder="Escribe algo… (# título, - lista, [] pendiente, | tabla)"><br></p>' : html };
}
