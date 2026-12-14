// El editor de un documento vivo, en el navegador. TipTap + Yjs: cada quien escribe donde quiera (también
// en el mismo párrafo) y ve el caret, la selección y el puntero de los demás con su nombre. Estilo de la
// edición multiusuario de Basecamp (nov-2026): «Aquí ahora» con avatares (clic = ir a donde está esa
// persona), aviso para compartir la liga, tablas con barra flotante de filas y columnas, y coautores.
import { Editor, Extension, Node as TNode, mergeAttributes } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import UniqueID from "@tiptap/extension-unique-id";
import ImageExt from "@tiptap/extension-image";
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { setupSpelling, Spelling } from "./spell-ui";
import { AuthorHighlight, authorKey, fromB64, makeAttribution, YChange, YChangeBlocks, type Author } from "./authorship";

type User = { name: string; color: string; sid: number; role?: string; avatar?: string; tz?: string };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
/**
 * Galería (patrón de Medium/Ghost): 2 a 4 imágenes lado a lado, del mismo alto. Se arma soltando una imagen
 * (arrastrada o un archivo) en el borde izquierdo o derecho de otra; si le queda una sola, vuelve a ser imagen suelta.
 */
const Gallery = TNode.create({
  name: "gallery",
  group: "block",
  content: "image+",
  isolating: true,
  parseHTML: () => [{ tag: "div[data-gallery]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { "data-gallery": "", class: "gallery" }), 0],
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (_trs, _old, state) => {
          let tr = state.tr;
          let changed = false;
          state.doc.descendants((node, pos) => {
            if (node.type.name !== "gallery") return;
            if (node.childCount < 2) {
              const from = tr.mapping.map(pos);
              tr = tr.replaceWith(from, from + node.nodeSize, node.content);
              changed = true;
            }
            return false;
          });
          return changed ? tr : null;
        },
      }),
    ];
  },
});

const COLORS = ["#e11d48", "#7c3aed", "#0891b2", "#16a34a", "#ea580c", "#db2777", "#2563eb", "#ca8a04"];
const colorFor = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return COLORS[h % COLORS.length];
};
const initials = (n: string) =>
  (n || "?").trim().split(/\s+/).slice(0, 2).map((s) => s[0]).join("").toUpperCase();
const shortName = (n: string) => {
  const [a, b] = (n || "").trim().split(/\s+/);
  return b ? `${a} ${b[0]}.` : a || "Alguien";
};

const params = new URLSearchParams(location.search);
const DOC = location.pathname.split("/").pop()!;
const TOKEN = params.get("t") || "";
const TICKET: { role: "edit" | "view" | "admin"; sub?: string; name?: string; via?: string } = (() => {
  try {
    const raw = atob(TOKEN.split(".")[0].replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, (c) => c.charCodeAt(0))));
  } catch {
    return { role: "view" };
  }
})();
const ROLE = TICKET.role;
/** Liga personal (enviada a su correo): el nombre viene del ticket y no se cambia. */
// Liga personal (invitación) o cuenta de Google (sesión abriendo una liga general): nombre verificado.
const PERSONAL = TICKET.via === "personal" || TICKET.via === "account" ? TICKET.name || TICKET.sub || "" : "";
const canEdit = ROLE !== "view";

// ── Bloque «escribiendo…» (lo marca un agente con status pending) ───────────
const Pending = Extension.create({
  name: "pending",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading"],
        attributes: {
          pending: {
            default: null,
            parseHTML: (el) => (el.getAttribute("data-pending") ? true : null),
            renderHTML: (a) => (a.pending ? { "data-pending": "true" } : {}),
          },
        },
      },
    ];
  },
});

/** Foto válida: https o una imagen chica incrustada (la que sube cada quien al entrar). */
const photoOf = (u: { avatar?: string }) =>
  u.avatar && (/^https:\/\//.test(u.avatar) || /^data:image\/(jpeg|png|webp);base64,/.test(u.avatar)) && u.avatar.length < 40_000
    ? u.avatar.replace(/"/g, "")
    : null;

/** Pinta el avatar de alguien en un elemento: su foto, o sus iniciales sobre su color. */
function paintAvatar(el: HTMLElement, u: { name: string; color: string; avatar?: string }) {
  // Agentes: uno de los 25 robots del sprite 5×5 (`robot:<n>`).
  const robot = /^robot:(\d{1,2})$/.exec(u.avatar || "");
  if (robot) {
    const i = Number(robot[1]) % 25;
    el.style.backgroundColor = "#faf8f4";
    el.style.backgroundImage = 'url("/assets/robots.webp")';
    el.style.backgroundSize = "500% 500%";
    el.style.backgroundPosition = `${(i % 5) * 25}% ${Math.floor(i / 5) * 25}%`;
    el.textContent = "";
    return;
  }
  const photo = photoOf(u);
  el.style.backgroundColor = u.color;
  el.style.backgroundImage = photo ? `url("${photo}")` : "";
  el.style.backgroundSize = "cover";
  el.style.backgroundPosition = "center";
  el.textContent = photo ? "" : initials(u.name);
}

/** El chip de una persona (copia del de Basecamp): avatar redondo con anillo de su color; al pasar el
 *  mouse se abre en una pastilla clara con su nombre corto («Gabriel M.»). */
function chip(u: { name: string; color: string; avatar?: string }): HTMLElement {
  const el = document.createElement("span");
  el.className = "chip";
  el.style.setProperty("--c", u.color);
  const av = document.createElement("span");
  av.className = "chip-av";
  paintAvatar(av, u);
  const nm = document.createElement("span");
  nm.className = "chip-name";
  nm.textContent = shortName(u.name);
  el.append(av, nm);
  return el;
}

/** Reduce la foto a 96×96 (recorte cuadrado al centro) para que viaje ligera a todos los conectados. */
function shrinkPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.width, img.height);
      const c = document.createElement("canvas");
      c.width = c.height = 96;
      c.getContext("2d")!.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 96, 96);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

/** ¿Quién eres? Nombre y foto (opcional), guardados en este navegador. */
function askProfile(force = false): Promise<{ name: string; avatar?: string }> {
  const saved = PERSONAL || localStorage.getItem("eb-doc-name");
  const savedPhoto = localStorage.getItem("eb-doc-photo") || undefined;
  if (saved && !force) return Promise.resolve({ name: saved, avatar: savedPhoto });
  return new Promise((resolve) => {
    const m = document.createElement("div");
    m.className = "modal";
    m.innerHTML =
      '<form class="profile"><label class="pick" title="Elegir foto"><span class="pick-av"></span><input type="file" accept="image/*" hidden><small>Elegir foto</small></label>' +
      '<h2>¿Quién eres?</h2><p>Así te verán los demás en el documento.</p><input class="nm" maxlength="40" placeholder="Tu nombre" required><button class="btn primary">Entrar</button></form>';
    document.body.appendChild(m);
    const input = m.querySelector<HTMLInputElement>("input.nm")!;
    const file = m.querySelector<HTMLInputElement>("input[type=file]")!;
    const av = m.querySelector<HTMLElement>(".pick-av")!;
    let avatar = savedPhoto;
    input.value = saved || "";
    // En una liga personal el nombre es el de la invitación: sólo se cambia la foto.
    if (PERSONAL) (input.readOnly = true), (input.title = TICKET.via === "account" ? "Tu nombre viene de tu cuenta" : "Tu nombre viene de la invitación");
    const paint = () => paintAvatar(av, { name: input.value || "?", color: colorFor(input.value || "?"), avatar });
    paint();
    input.addEventListener("input", paint);
    file.onchange = async () => {
      if (!file.files?.[0]) return;
      avatar = await shrinkPhoto(file.files[0]).catch(() => avatar);
      paint();
    };
    input.focus();
    m.querySelector("form")!.onsubmit = (e) => {
      e.preventDefault();
      const n = input.value.trim();
      if (!PERSONAL) localStorage.setItem("eb-doc-name", n);
      if (avatar) localStorage.setItem("eb-doc-photo", avatar);
      m.remove();
      resolve({ name: n, avatar });
    };
  });
}

function toast(text: string) {
  const el = $("toast");
  el.textContent = text;
  el.classList.add("on");
  setTimeout(() => el.classList.remove("on"), 1800);
}

function ago(ts: number) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 10) return "hace un momento";
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return new Date(ts).toLocaleDateString("es-MX", { day: "numeric", month: "short" });
}

async function main() {
  const profile = await askProfile();
  const name = profile.name;
  const ydoc = new Y.Doc();
  const wsBase = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/docs/${encodeURIComponent(DOC)}`;
  const provider = new WebsocketProvider(wsBase, "ws", ydoc, { params: { t: TOKEN } });
  const me: User = { name, color: colorFor(name), sid: ydoc.clientID, role: ROLE, avatar: profile.avatar, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  provider.awareness.setLocalStateField("user", me);

  // ── Conexión ────────────────────────────────────────────────────────────
  provider.on("status", ({ status }: { status: string }) => {
    const live = $("live");
    live.classList.toggle("off", status !== "connected");
    live.querySelector("span")!.textContent = status === "connected" ? "En vivo" : "reconectando…";
  });
  provider.on("sync", (synced: boolean) => {
    if (!synced) return;
    $("loading")?.remove();
    // La copia del servidor (primer cuadro) se cambia por el editor vivo en el mismo cuadro: se ven iguales.
    const ssr = document.getElementById("ssr");
    const reveal = (window as unknown as { __ffRevealed?: Promise<unknown> }).__ffRevealed ?? Promise.resolve();
    if (ssr) reveal.then(() => requestAnimationFrame(() => { $("editor").hidden = false; ssr.remove(); }));
    else $("editor").hidden = false;
  });

  const sheet = $("sheet");

  // ── Autoría (bitácora del servidor: clientID → persona) ────────────────
  const authors = new Map<number, Author>();
  const lookup = (client: number) => {
    const a = client === ydoc.clientID ? authors.get(client) ?? { name: me.name, via: PERSONAL ? TICKET.via || "personal" : "link", verified: !!PERSONAL } : authors.get(client);
    if (!a) {
      wantAuthors();
      return null;
    }
    return { ...a, color: colorFor(a.name) };
  };
  let authorsTimer: ReturnType<typeof setTimeout> | null = null;
  async function loadAuthors() {
    const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/authors`, { headers: { authorization: `Bearer ${TOKEN}` } }).catch(() => null);
    if (!r?.ok) return;
    const { clients } = (await r.json()) as { clients: Record<string, Author> };
    for (const [k, v] of Object.entries(clients)) authors.set(Number(k), v);
    refreshAuthors();
  }
  function wantAuthors() {
    if (authorsTimer) return;
    authorsTimer = setTimeout(() => ((authorsTimer = null), loadAuthors()), 1200);
  }
  const attribution = makeAttribution(lookup);
  const colorMapping = new Map<string | null, { light: string; dark: string }>();

  // ── Editor ──────────────────────────────────────────────────────────────
  const editor = new Editor({
    element: $("editor"),
    editable: canEdit,
    extensions: [
      StarterKit.configure({ undoRedo: false, link: { openOnClick: !canEdit, autolink: true } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      // Imágenes como bloque propio; sólo ligas https (las sube EasyBits a Archivos, nunca base64 en el documento).
      // Cambiar tamaño como en Notion/BlockNote: asas a los lados, proporción fija; se guarda el ancho.
      ImageExt.configure({
        inline: false,
        allowBase64: false,
        resize: canEdit ? { enabled: true, directions: ["left", "right"], minWidth: 80, minHeight: 40, alwaysPreserveAspectRatio: true } : false,
      }),
      Gallery,
      Placeholder.configure({ placeholder: "Escribe algo… (# título, - lista, [] pendiente, | tabla)" }),
      Pending,
      UniqueID.configure({
        types: ["paragraph", "heading", "bulletList", "orderedList", "taskList", "blockquote", "codeBlock", "table", "horizontalRule", "image", "gallery"],
        filterTransaction: (tr) => !isChangeOrigin(tr),
      }),
      Collaboration.configure({ document: ydoc, field: "default", ySyncOptions: { permanentUserData: attribution.pud as any, colorMapping } }),
      AuthorHighlight(lookup),
      Spelling,
      YChange,
      YChangeBlocks,
      CollaborationCaret.configure({
        provider,
        user: me,
        // Como en Basecamp: el caret es una línea delgada del color de la persona. Si su mouse no está en
        // el documento (escribe sin moverlo, o es un agente), el chip con su nombre se queda en el caret.
        render: (u) => {
          const caret = document.createElement("span");
          caret.className = "caret";
          caret.style.setProperty("--c", u.color);
          caret.dataset.sid = String(u.sid);
          caret.append(chip(u as User));
          return caret;
        },
        selectionRender: (u) => ({ class: "remote-sel", style: `background-color:${u.color}33` }),
      }),
    ],
  });

  // La etiqueta del caret ajeno se recoge sola a los 3 s (CSS); cuando esa persona escribe o se mueve, se vuelve a
  // mostrar reiniciando la animación (ProseMirror reutiliza el mismo nodo del caret entre cambios).
  const lastCursor = new Map<number, string>();
  provider.awareness.on("change", () => {
    requestAnimationFrame(() => {
      for (const [cid, st] of provider.awareness.getStates()) {
        if (cid === ydoc.clientID) continue;
        const key = JSON.stringify((st as any).cursor ?? null);
        if (lastCursor.get(cid) === key) continue;
        lastCursor.set(cid, key);
        const chipEl = document.querySelector<HTMLElement>(`.caret[data-sid="${cid}"] > .chip`);
        if (!chipEl) continue;
        chipEl.style.animation = "none";
        void chipEl.offsetWidth;
        chipEl.style.animation = "";
      }
    });
  });

  // Para extensiones (Ghosty Studio, partners) y pruebas: el editor, el Y.Doc y la conexión.
  (window as any).liveDoc = { editor, ydoc, provider, authors };

  // ── «Quién escribió»: resaltado por autor que se prende y apaga ───────
  const authorsBtn = $("authorsBtn");
  const legend = $("legend");
  let highlight = localStorage.getItem("eb-doc-authors") === "on";
  let comparing = false;
  let only: string | null = null;
  let lastCount = new Map<string, { n: number; verified: boolean }>();
  const setHighlight = (on: boolean) => {
    highlight = on;
    localStorage.setItem("eb-doc-authors", on ? "on" : "off");
    authorsBtn.classList.toggle("on", on);
    authorsBtn.setAttribute("aria-pressed", String(on));
    if (!on) only = null;
    refreshAuthors();
  };
  let refreshQueued = false;
  function refreshAuthors() {
    if (refreshQueued) return;
    refreshQueued = true;
    requestAnimationFrame(() => {
      refreshQueued = false;
      if (comparing) return;
      editor.view.dispatch(editor.state.tr.setMeta(authorKey, { on: highlight, only, refresh: true }).setMeta("addToHistory", false));
      paintLegend();
    });
  }
  // Leyenda: quién escribió cuánto (clic = resaltar sólo a esa persona).
  function paintLegend() {
    legend.hidden = !highlight;
    if (!highlight) return;
    // Con una persona destacada sólo se pinta su texto; la lista conserva a todos (los demás, atenuados),
    // así se cambia de persona con un clic.
    let count = new Map<string, { n: number; verified: boolean }>();
    if (only && lastCount.size) count = lastCount;
    else {
      editor.view.dom.querySelectorAll<HTMLElement>(".by").forEach((el) => {
        const k = el.dataset.by || "";
        const c = count.get(k) ?? { n: 0, verified: el.dataset.verified === "1" };
        c.n += el.textContent?.length ?? 0;
        count.set(k, c);
      });
      lastCount = count;
    }
    legend.innerHTML = "";
    const lbl = document.createElement("span");
    lbl.className = "legend-l";
    lbl.textContent = "Quién escribió:";
    legend.append(lbl);
    for (const [name, c] of [...count].sort((a, b) => b[1].n - a[1].n)) {
      const b = document.createElement("button");
      b.className = "who" + (only === name ? " on" : "") + (only && only !== name ? " dim" : "");
      b.style.setProperty("--by", colorFor(name));
      b.title = only === name ? "Mostrar a todos" : `Resaltar sólo a ${name}`;
      const dot = document.createElement("i");
      const nm = document.createElement("span");
      nm.textContent = name;
      b.append(dot, nm);
      if (c.verified) b.append(badge());
      b.onclick = () => {
        only = only === name ? null : name;
        refreshAuthors();
      };
      legend.append(b);
    }
    if (!count.size) legend.append(Object.assign(document.createElement("span"), { className: "legend-l", textContent: " nadie todavía" }));
    // Apagar todos los colores desde aquí mismo (el botón de arriba hace lo mismo, pero queda lejos).
    const off = document.createElement("button");
    off.className = "legend-off";
    off.title = "Quitar los colores (se vuelven a prender con «Quién escribió»)";
    off.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>Ocultar colores';
    off.onclick = () => setHighlight(false);
    legend.append(off);
  }
  function badge() {
    const v = document.createElement("b");
    v.className = "ok";
    v.title = "Verificado: entró con la liga que le llegó a su correo";
    v.innerHTML = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
    return v;
  }
  authorsBtn.onclick = () => setHighlight(!highlight);
  // Ortografía (LanguageTool de Ghosty Studio): sólo para quien puede editar.
  if (canEdit) setupSpelling(editor, { doc: DOC, token: TOKEN, button: $("spellBtn"), toast });
  ydoc.on("update", () => highlight && refreshAuthors());
  // Al pasar sobre un texto resaltado: de quién es.
  const tip = $("whotip");
  editor.view.dom.addEventListener("mouseover", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>(".by");
    if (!el) return void (tip.hidden = true);
    tip.innerHTML = "";
    tip.append(chip({ name: el.dataset.by || "", color: colorFor(el.dataset.by || "") }));
    tip.querySelector(".chip")?.classList.add("open");
    const note = document.createElement("small");
    note.textContent = el.dataset.verified === "1" ? "Verificado por correo" : "Liga compartida · sin verificar";
    tip.append(note);
    const r = el.getBoundingClientRect();
    tip.style.transform = `translate(${Math.round(r.left)}px, ${Math.round(r.top - 40)}px)`;
    tip.hidden = false;
  });
  editor.view.dom.addEventListener("mouseleave", () => (tip.hidden = true));
  setHighlight(highlight);
  provider.on("sync", (ok: boolean) => ok && loadAuthors());
  // Si cerraron el acceso general mientras estabas con una liga anónima, la página explica por qué.
  provider.on("connection-close", async () => {
    const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/access`, { headers: { authorization: `Bearer ${TOKEN}` } }).catch(() => null);
    if (r?.status === 403) location.reload();
  });

  // ── Historial: revisiones y modo comparar ─────────────────────────────
  type Revision = { from: number; to: number; start: number; end: number; name: string; via: string; verified: boolean; ins: number; del: number; edits: number; hash: string };
  const drawer = $("history");
  const banner = $("compareBar");
  const api = (path: string) => fetch(`/api/docs/${encodeURIComponent(DOC)}${path}`, { headers: { authorization: `Bearer ${TOKEN}` } });
  async function openHistory() {
    drawer.hidden = false;
    const list = $("revs");
    list.innerHTML = '<p class="muted">Cargando…</p>';
    const r = await api("/history").catch(() => null);
    if (!r?.ok) return void (list.innerHTML = '<p class="muted">No se pudo cargar el historial.</p>');
    const { revisions } = (await r.json()) as { revisions: Revision[] };
    list.innerHTML = "";
    for (const v of revisions) {
      const b = document.createElement("button");
      b.className = "rev";
      const av = document.createElement("span");
      av.className = "rev-av";
      paintAvatar(av, { name: v.name, color: colorFor(v.name) });
      const body = document.createElement("span");
      body.className = "rev-b";
      const nm = document.createElement("b");
      nm.textContent = v.via === "import" ? "Contenido inicial" : v.name;
      if (v.verified) nm.append(badge());
      const sub = document.createElement("small");
      const when = new Date(v.end).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      sub.textContent = `${when} · ${v.via === "link" ? "liga compartida, sin verificar" : v.via === "agent" ? "agente" : v.via === "alarm" ? "alarma" : v.via === "personal" ? "verificado por correo" : v.via === "account" ? "verificado con su cuenta" : ""}`;
      const stat = document.createElement("span");
      stat.className = "rev-s";
      stat.innerHTML = `<i class="add">+${v.ins}</i> <i class="rm">−${v.del}</i>`;
      body.append(nm, sub);
      b.append(av, body, stat);
      b.onclick = () => {
        list.querySelectorAll(".rev.on").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        compare(v);
      };
      list.append(b);
    }
    if (!revisions.length) list.innerHTML = '<p class="muted">Todavía no hay cambios.</p>';
  }
  async function compare(v: Revision) {
    const r = await api(`/compare?from=${v.from}&to=${v.to}`).catch(() => null);
    if (!r?.ok) return toast("No se pudo cargar esa versión");
    const c = (await r.json()) as { from: string; to: string; deletes: Array<[number, number, number, string]> };
    attribution.setDeletes(c.deletes);
    for (const a of [...authors.values(), { name: me.name }]) colorMapping.set(a.name, { light: colorFor(a.name) + "26", dark: colorFor(a.name) });
    for (const d of c.deletes) colorMapping.set(d[3], { light: colorFor(d[3]) + "26", dark: colorFor(d[3]) });
    colorMapping.set(null, { light: "#64748b26", dark: "#64748b" });
    comparing = true;
    editor.view.dispatch(editor.state.tr.setMeta(authorKey, { on: false }));
    editor.setEditable(false);
    const binding = (ySyncPluginKey.getState(editor.state) as any).binding;
    binding.renderSnapshot(fromB64(c.to), fromB64(c.from));
    const when = new Date(v.end).toLocaleString("es-MX", { day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
    $("compareText").textContent = `Cambios de ${v.via === "import" ? "el contenido inicial" : v.name} · ${when}`;
    banner.hidden = false;
    document.body.classList.add("comparing");
  }
  function exitCompare() {
    if (!comparing) return;
    const binding = (ySyncPluginKey.getState(editor.state) as any).binding;
    binding.unrenderSnapshot();
    comparing = false;
    editor.setEditable(canEdit);
    banner.hidden = true;
    document.body.classList.remove("comparing");
    $("revs").querySelectorAll(".rev.on").forEach((x) => x.classList.remove("on"));
    refreshAuthors();
  }
  $("compareExit").onclick = exitCompare;
  $("historyClose").onclick = () => {
    exitCompare();
    drawer.hidden = true;
  };
  $("evidence").onclick = async () => {
    const r = await api("/evidence").catch(() => null);
    if (!r?.ok) return toast("No se pudo descargar la evidencia");
    const blob = new Blob([JSON.stringify(await r.json(), null, 2)], { type: "application/json" });
    const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `evidencia-${DOC}-${new Date().toISOString().slice(0, 10)}.json` });
    a.click();
    URL.revokeObjectURL(a.href);
  };
  // Exportar: la célula pide el archivo a EasyBits con el mismo ticket; el navegador lo descarga.
  const exportBtn = $("exportBtn");
  const exportMenu = $("exportMenu");
  const closeExport = () => ((exportMenu.hidden = true), exportBtn.setAttribute("aria-expanded", "false"));
  exportBtn.onclick = (e) => {
    e.stopPropagation();
    if (!exportMenu.hidden) return closeExport();
    exportMenu.querySelectorAll<HTMLAnchorElement>("[data-format]").forEach((a) => {
      a.href = `/api/docs/${encodeURIComponent(DOC)}/export?format=${a.dataset.format}&t=${encodeURIComponent(TOKEN)}`;
      a.setAttribute("download", "");
    });
    exportMenu.hidden = false;
    exportBtn.setAttribute("aria-expanded", "true");
  };
  exportMenu.addEventListener("click", (e) => {
    const a = (e.target as HTMLElement).closest<HTMLAnchorElement>("[data-format]");
    if (!a) return;
    closeExport();
    toast(`Preparando ${a.querySelector("b")!.textContent}…`);
  });
  document.addEventListener("click", (e) => !exportMenu.hidden && !exportMenu.contains(e.target as Node) && closeExport());
  addEventListener("keydown", (e) => e.key === "Escape" && closeExport());

  const historyBtn = $("historyBtn");
  if (canEdit) {
    historyBtn.hidden = false;
    historyBtn.onclick = () => (drawer.hidden ? openHistory() : $("historyClose").click());
  }

  // ── Título colaborativo y coautores ────────────────────────────────────
  const meta = ydoc.getMap("meta");
  const titleEl = $("title");
  titleEl.contentEditable = canEdit ? "true" : "false";
  let lastEdit = Date.now();
  const paintMeta = () => {
    const t = String(meta.get("title") ?? "");
    if (document.activeElement !== titleEl && titleEl.textContent !== t) titleEl.textContent = t;
    document.title = (t || "Documento") + " · FancyFiles";
    $("crumbTitle").textContent = t || "Sin título";
    const authors = (meta.get("authors") as string[] | undefined) ?? [];
    const [first, ...rest] = authors;
    const who = first ? (rest.length ? `${first} con ${rest.slice(0, -1).join(", ")}${rest.length > 1 ? " y " : ""}${rest[rest.length - 1]}` : first) : "";
    $("byline").textContent = [who, `Editado ${ago(lastEdit)}`].filter(Boolean).join(" · ");
  };
  meta.observe(paintMeta);
  ydoc.on("update", () => {
    lastEdit = Date.now();
    paintMeta();
  });
  setInterval(paintMeta, 30_000);
  titleEl.addEventListener("input", () => meta.set("title", titleEl.innerText.trim()));
  // «Sin título» se selecciona completo al hacer clic: escribir lo sustituye (sólo el título por defecto).
  titleEl.addEventListener("focus", () => {
    if (!canEdit || titleEl.textContent?.trim() !== "Sin título") return;
    requestAnimationFrame(() => {
      const r = document.createRange();
      r.selectNodeContents(titleEl);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    });
  });
  titleEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      editor.commands.focus("start");
    }
  });


  // ── «Aquí ahora» y punteros con nombre ─────────────────────────────────
  const pointers = new Map<number, HTMLElement>();
  const paintPeople = () => {
    const box = $("avatars");
    box.innerHTML = "";
    const seen = new Set<number>();
    const shown = new Set<string>();
    const editorEl = $("editor");
    const er = editorEl.getBoundingClientRect();
    const sr = sheet.getBoundingClientRect();
    // Tú primero; la misma persona en dos pestañas sale una sola vez.
    const states = Array.from(provider.awareness.getStates().entries()).sort(([a], [b]) => (a === ydoc.clientID ? -1 : b === ydoc.clientID ? 1 : 0));
    states.forEach(([clientId, st]: [number, any]) => {
      const u = st.user as User | undefined;
      if (!u) return;
      seen.add(clientId);
      if (!shown.has(u.name)) {
        shown.add(u.name);
        const a = document.createElement("button");
        a.className = "av";
        paintAvatar(a, u);
        a.title = clientId === ydoc.clientID ? `${u.name} (tú)` : `${u.name}${u.role === "view" ? " · sólo lectura" : ""} · clic para ir a donde está`;
        if (u.role === "view") a.classList.add("viewer");
        a.onclick = () => showCard(clientId, st, a);
        box.append(a);
      }
      if (clientId === ydoc.clientID) return;
      const p = st.pointer as { x: number; y: number } | undefined;
      let el = pointers.get(clientId);
      if (!p) {
        el?.remove();
        pointers.delete(clientId);
        return;
      }
      if (!el) {
        el = document.createElement("div");
        el.className = "pointer";
        el.style.setProperty("--c", u.color);
        const c = chip(u);
        c.onclick = () => showCard(clientId, st, c);
        el.append(c);
        sheet.append(el);
        pointers.set(clientId, el);
      }
      const prev = el.dataset.at;
      const at = `${p.x},${p.y}`;
      // Al moverse después de estar quieto, el nombre se asoma un momento (como cuando alguien entra).
      if (prev !== at) {
        el.dataset.at = at;
        el.classList.add("open");
        clearTimeout((el as any)._t);
        (el as any)._t = setTimeout(() => el!.classList.remove("open"), 2200);
      }
      // El puntero viaja medido desde el texto (no desde la ventana): cada quien tiene su propio ancho y barras.
      el.style.transform = `translate(${Math.round(er.left - sr.left + p.x)}px, ${Math.round(er.top - sr.top + p.y)}px)`;
    });
    for (const [id, el] of pointers) if (!seen.has(id)) (el.remove(), pointers.delete(id));
    // Quien tiene el mouse en el documento ya se identifica con su chip; su caret queda como línea sola.
    // Con una regla de estilo (y no una clase) porque ProseMirror vuelve a pintar los carets a cada cambio.
    let rule = document.getElementById("bare-carets") as HTMLStyleElement | null;
    if (!rule) (rule = document.createElement("style")), (rule.id = "bare-carets"), document.head.append(rule);
    rule.textContent = [...pointers.keys()].map((id) => `.caret[data-sid="${id}"] > .chip{display:none}`).join("");
  };
  provider.awareness.on("change", () => {
    paintPeople();
    requestAnimationFrame(paintRemoteCells);
  });
  editor.on("transaction", () => requestAnimationFrame(paintRemoteCells));
  paintPeople();

  // La celda donde escribe otra persona se marca con un borde de su color. Va en una capa encima (no en el
  // <td>): ProseMirror redibuja la celda y se llevaría la clase.
  const cellMarks: HTMLElement[] = [];
  function paintRemoteCells() {
    const s = sheet.getBoundingClientRect();
    let n = 0;
    document.querySelectorAll<HTMLElement>("#editor .caret").forEach((caret) => {
      const td = caret.closest<HTMLElement>("td, th");
      if (!td) return;
      const r = td.getBoundingClientRect();
      let m = cellMarks[n];
      if (!m) {
        m = document.createElement("div");
        m.className = "cell-mark";
        sheet.append(m);
        cellMarks.push(m);
      }
      m.hidden = false;
      m.style.borderColor = caret.style.getPropertyValue("--c");
      m.style.transform = `translate(${r.left - s.left}px, ${r.top - s.top}px)`;
      m.style.width = `${r.width}px`;
      m.style.height = `${r.height}px`;
      n++;
    });
    for (let i = n; i < cellMarks.length; i++) cellMarks[i].hidden = true;
  }
  addEventListener("resize", () => requestAnimationFrame(() => (paintRemoteCells(), paintPeople())));

  function jumpTo(clientId: number, st: any, anchor?: Element | null) {
    goTo(clientId, st);
    showCard(clientId, st, anchor);
  }
  function goTo(clientId: number, st: any) {
    const caret = document.querySelector(`.caret[data-sid="${clientId}"]`);
    if (caret) {
      caret.scrollIntoView({ behavior: "smooth", block: "center" });
      caret.classList.remove("ping");
      void (caret as HTMLElement).offsetWidth;
      caret.classList.add("ping");
    } else if (st.pointer) window.scrollTo({ top: $("editor").getBoundingClientRect().top + scrollY + st.pointer.y - innerHeight / 2, behavior: "smooth" });
  }

  // Ficha de la persona (clic en su chip o avatar), como la de Hey/Basecamp: el fondo se oscurece y sale,
  // junto al chip, su foto con su rol, nombre, si está verificado, su hora local y lo que puedes hacer con ella.
  function hourIn(tz?: string) {
    try {
      return new Date().toLocaleTimeString("es-MX", { hour: "numeric", minute: "2-digit", timeZone: tz });
    } catch {
      return "";
    }
  }
  function hoursAhead(tz?: string) {
    if (!tz) return "";
    const off = (z?: string) => {
      const d = new Date();
      const t = new Date(d.toLocaleString("en-US", { timeZone: z }));
      return Math.round((t.getTime() - new Date(d.toLocaleString("en-US")).getTime()) / 36e5);
    };
    let h = 0;
    try {
      h = off(tz) - 0;
    } catch {
      return "";
    }
    if (!h) return "Misma hora que tú";
    const n = Math.abs(h);
    return `${n} ${n === 1 ? "hora" : "horas"} ${h > 0 ? "adelante" : "atrás"} de ti`;
  }
  function showCard(clientId: number, st: any, anchor?: Element | null) {
    const u = st.user as User;
    const self = clientId === ydoc.clientID;
    const first = u.name.split(/\s+/)[0];
    const a = authors.get(clientId);
    const verified = self ? !!PERSONAL : !!a?.verified;
    const card = $("card");
    const shade = $("cardShade");
    card.innerHTML = "";
    card.style.setProperty("--c", u.color);

    const top = document.createElement("div");
    top.className = "card-top";
    const av = document.createElement("div");
    av.className = "card-av";
    paintAvatar(av, u);
    const role = document.createElement("span");
    role.className = "card-role";
    role.textContent = self ? "Tú" : u.role === "view" ? "Sólo lectura" : u.role === "admin" ? "Dueño" : "Editor";
    const nm = document.createElement("b");
    nm.textContent = u.name;
    const sub = document.createElement("strong");
    sub.textContent = verified ? "Verificado: entró con su invitación" : "Sin verificar: entró con la liga";
    top.append(av, role, nm, sub);
    const hr = hourIn(u.tz);
    if (hr) {
      const t = document.createElement("small");
      t.textContent = `${hr}${u.tz ? " · " + u.tz.split("/").pop()!.replace(/_/g, " ") : ""}`;
      top.append(t);
      const ah = self ? "" : hoursAhead(u.tz);
      if (ah) top.append(Object.assign(document.createElement("small"), { textContent: ah }));
    }
    const acts = document.createElement("div");
    acts.className = "card-acts";
    const act = (label: string, fn: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.onclick = () => (hide(), fn());
      acts.append(b);
    };
    if (self) {
      act("Cambiar nombre o foto", async () => {
        const p = await askProfile(true);
        Object.assign(me, { name: p.name, color: colorFor(p.name), avatar: p.avatar });
        provider.awareness.setLocalStateField("user", { ...me });
        editor.commands.updateUser({ ...me });
      });
      act("Ver lo que he escrito", () => ((only = u.name), setHighlight(true)));
    } else {
      act(`Ir a donde está ${first}`, () => goTo(clientId, st));
      act(`Ver lo que ha escrito ${first}`, () => ((only = u.name), setHighlight(true)));
      act(`Ver los cambios de ${first}`, () => openHistory());
      if (!verified && ROLE !== "view") act(`Invitar a ${first} con su correo`, () => $("share").click());
    }
    card.append(top, acts);

    // Junto al chip (como en el video); si no cabe, se acomoda dentro de la ventana.
    card.hidden = false;
    shade.hidden = false;
    const w = card.offsetWidth, h = card.offsetHeight;
    const r = anchor?.getBoundingClientRect();
    let x = r ? r.left + r.width / 2 - w / 2 : innerWidth / 2 - w / 2;
    let y = r ? r.bottom + 10 : 90;
    if (y + h > innerHeight - 12) y = r ? r.top - h - 10 : innerHeight - h - 12;
    card.style.left = `${Math.max(12, Math.min(x, innerWidth - w - 12))}px`;
    card.style.top = `${Math.max(12, y)}px`;
    requestAnimationFrame(() => (card.classList.add("in"), shade.classList.add("in")));

    function hide() {
      card.classList.remove("in");
      shade.classList.remove("in");
      card.hidden = true;
      shade.hidden = true;
      removeEventListener("keydown", esc);
    }
    const esc = (e: KeyboardEvent) => e.key === "Escape" && hide();
    addEventListener("keydown", esc);
    shade.onclick = hide;
  }
  // El chip del caret vive dentro del editor (contenteditable): se atrapa antes de que ProseMirror mueva el cursor.
  $("editor").addEventListener(
    "mousedown",
    (e) => {
      const c = (e.target as Element).closest?.(".caret > .chip");
      if (!c) return;
      e.preventDefault();
      e.stopPropagation();
      const sid = Number(c.parentElement?.getAttribute("data-sid"));
      const st = provider.awareness.getStates().get(sid);
      if (st?.user) showCard(sid, st, c);
    },
    true,
  );

  let lastMove = 0;
  sheet.addEventListener("mousemove", (e) => {
    const now = Date.now();
    if (now - lastMove < 25) return;
    lastMove = now;
    const r = $("editor").getBoundingClientRect();
    provider.awareness.setLocalStateField("pointer", { x: Math.round(e.clientX - r.left), y: Math.round(e.clientY - r.top) });
  });
  sheet.addEventListener("mouseleave", () => provider.awareness.setLocalStateField("pointer", null));
  // Al escribir, el chip deja el mouse y sigue al cursor de texto (como en Hey): si no, se queda flotando
  // donde estaba el mouse y tapa lo que escribe. Vuelve al mouse en cuanto éste se mueve.
  editor.view.dom.addEventListener("keydown", () => {
    if (provider.awareness.getLocalState()?.pointer) provider.awareness.setLocalStateField("pointer", null);
  });

  // ── Barra de formato ────────────────────────────────────────────────────
  // Íconos de línea (estilo de la barra de Basecamp), trazos de 24×24.
  const I: Record<string, string> = {
    b: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7zM7 12h7a3.5 3.5 0 0 1 0 7H7z" stroke-width="2.4"/>',
    i: '<path d="M14 5h-4M14 19h-4M14.5 5l-5 14"/>',
    s: '<path d="M5 12h14M16 7.5C15.4 5.9 13.9 5 12 5c-2.5 0-4 1.3-4 3 0 1.4 1 2.3 3 3M8 16.5c.6 1.6 2.1 2.5 4 2.5 2.5 0 4-1.3 4-3"/>',
    h: '<path d="M4 7V5h10v2M9 5v14M13 12V11h7v1M16.5 11v8"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    q: '<path d="M6 17c2-1 3-3 3-6H5V7h4v4M15 17c2-1 3-3 3-6h-4V7h4v4" stroke-width="2.4"/>',
    code: '<path d="M9 7l-5 5 5 5M15 7l5 5-5 5"/>',
    ul: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4.5" cy="6" r="1" fill="currentColor"/><circle cx="4.5" cy="12" r="1" fill="currentColor"/><circle cx="4.5" cy="18" r="1" fill="currentColor"/>',
    ol: '<path d="M10 6h10M10 12h10M10 18h10M4 5l1.5-1V9M3.5 13.5c.3-.8 2.5-1 2.5.3 0 1-2.5 1.7-2.5 3h2.6"/>',
    todo: '<rect x="3.5" y="4" width="16" height="16" rx="3"/><path d="M8 12l3 3 5-6"/>',
    table: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M3.5 12h17M12 4v16"/>',
    hr: '<path d="M4 12h16M7 7h10M7 17h10"/>',
    img: '<rect x="3.5" y="4.5" width="17" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4.5 4 3.5 3-2.5 4.5 4"/>',
    undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
  };
  const svg = (k: string) => `<svg viewBox="0 0 24 24">${I[k]}</svg>`;
  type Btn = { id: string; title: string; run: () => unknown; active?: () => boolean; disabled?: () => boolean } | "|" | "<>";
  const c = () => editor.chain().focus();
  const buttons: Btn[] = [
    { id: "b", title: "Negritas (⌘B)", run: () => c().toggleBold().run(), active: () => editor.isActive("bold") },
    { id: "i", title: "Cursivas (⌘I)", run: () => c().toggleItalic().run(), active: () => editor.isActive("italic") },
    { id: "s", title: "Tachado", run: () => c().toggleStrike().run(), active: () => editor.isActive("strike") },
    { id: "h", title: "Título", run: () => c().toggleHeading({ level: 2 }).run(), active: () => editor.isActive("heading") },
    {
      id: "link",
      title: "Liga",
      run: () => openLinkPop(),
      active: () => editor.isActive("link"),
    },
    "|",
    { id: "q", title: "Cita", run: () => c().toggleBlockquote().run(), active: () => editor.isActive("blockquote") },
    { id: "code", title: "Código", run: () => c().toggleCodeBlock().run(), active: () => editor.isActive("codeBlock") },
    { id: "ul", title: "Lista", run: () => c().toggleBulletList().run(), active: () => editor.isActive("bulletList") },
    { id: "ol", title: "Lista numerada", run: () => c().toggleOrderedList().run(), active: () => editor.isActive("orderedList") },
    { id: "todo", title: "Pendientes", run: () => c().toggleTaskList().run(), active: () => editor.isActive("taskList") },
    { id: "img", title: "Imagen (también puedes pegarla o arrastrarla)", run: () => pickImage() },
    { id: "table", title: "Tabla", run: () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(), active: () => editor.isActive("table") },
    { id: "hr", title: "Separador", run: () => c().setHorizontalRule().run() },
    "<>",
    { id: "undo", title: "Deshacer (⌘Z)", run: () => c().undo().run(), disabled: () => !editor.can().undo() },
    { id: "redo", title: "Rehacer (⇧⌘Z)", run: () => c().redo().run(), disabled: () => !editor.can().redo() },
  ];
  // ── Imágenes: se suben a Archivos de EasyBits (la célula firma) y el documento guarda la liga ──
  const IMG_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
  const IMG_MAX = 10 * 1024 * 1024;
  async function uploadImage(file: File, at?: number, beside?: { id: string; side: "left" | "right" }) {
    if (!IMG_TYPES.includes(file.type)) return toast("Sólo imágenes PNG, JPG, GIF o WebP");
    if (file.size > IMG_MAX) return toast("La imagen pasa de 10 MB");
    toast(`Subiendo ${file.name || "imagen"}…`);
    const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/upload`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": file.type, "x-file-name": encodeURIComponent(file.name || "imagen") },
      body: file,
    }).catch(() => null);
    const j = r ? ((await r.json().catch(() => ({}))) as { url?: string; error?: string }) : {};
    if (!r?.ok || !j.url) return toast(j.error || "No se pudo subir la imagen");
    const alt = (file.name || "").replace(/\.[a-z0-9]+$/i, "");
    if (beside && placeBeside(beside.id, beside.side, editor.schema.nodes.image.create({ src: j.url, alt }))) return;
    const ch = editor.chain().focus();
    (at !== undefined ? ch.insertContentAt(at, { type: "image", attrs: { src: j.url, alt } }) : ch.setImage({ src: j.url, alt })).run();
  }

  // ── Galería: soltar una imagen al lado de otra ──────────────────────────
  /** La imagen bajo el puntero y de qué lado (el 30 % de cada borde); null si no es un borde de imagen. */
  function besideTarget(e: { clientX: number; clientY: number }): { id: string; side: "left" | "right"; el: HTMLElement } | null {
    const img = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest?.(".tiptap img") as HTMLElement | null;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    const f = (e.clientX - r.left) / r.width;
    const side = f < 0.3 ? "left" : f > 0.7 ? "right" : null;
    if (!side) return null;
    const pos = editor.view.posAtDOM(img, 0);
    let id = "";
    editor.state.doc.nodesBetween(Math.max(0, pos - 1), Math.min(editor.state.doc.content.size, pos + 1), (n) => {
      if (n.type.name === "image" && n.attrs.id) id = n.attrs.id;
    });
    return id ? { id, side, el: img } : null;
  }
  function findById(id: string): { pos: number; node: any } | null {
    let out: { pos: number; node: any } | null = null;
    editor.state.doc.descendants((n, pos) => {
      if (out) return false;
      if (n.attrs?.id === id) out = { pos, node: n };
    });
    return out;
  }
  /** Pone `node` (una imagen) junto a la imagen `id`: arma la galería o la agrega a la que ya está (máx. 4). */
  function placeBeside(id: string, side: "left" | "right", node: any, removeFrom?: number): boolean {
    let tr = editor.state.tr;
    if (removeFrom !== undefined) tr = tr.delete(removeFrom, removeFrom + node.nodeSize);
    const t = findById(id);
    if (!t) return false;
    const tpos = tr.mapping.map(t.pos);
    const $p = tr.doc.resolve(tpos);
    const parent = $p.parent;
    if (parent.type.name === "gallery") {
      if (parent.childCount >= 4) return toast("Una galería lleva hasta 4 imágenes"), false;
      tr = tr.insert(side === "left" ? tpos : tpos + t.node.nodeSize, node);
    } else {
      const g = editor.schema.nodes.gallery.create(null, side === "left" ? [node, t.node] : [t.node, node]);
      tr = tr.replaceWith(tpos, tpos + t.node.nodeSize, g);
    }
    editor.view.dispatch(tr.scrollIntoView());
    return true;
  }
  let hint: HTMLElement | null = null;
  const clearHint = () => (hint?.classList.remove("beside-left", "beside-right"), (hint = null));
  editor.view.dom.addEventListener("dragover", (e) => {
    const t = besideTarget(e);
    if (t?.el !== hint) clearHint();
    if (t) (hint = t.el).classList.add(`beside-${t.side}`), hint.classList.remove(`beside-${t.side === "left" ? "right" : "left"}`);
  });
  editor.view.dom.addEventListener("dragleave", clearHint);
  editor.view.dom.addEventListener("drop", () => setTimeout(clearHint));
  function pickImage() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMG_TYPES.join(",");
    input.onchange = () => input.files?.[0] && uploadImage(input.files[0]);
    input.click();
  }
  if (canEdit) {
    // Pegar o arrastrar una imagen: se sube y entra donde se soltó (o donde está el cursor).
    editor.setOptions({
      editorProps: {
        ...editor.options.editorProps,
        handlePaste: (_view, e) => {
          const f = [...(e.clipboardData?.files ?? [])].find((x) => x.type.startsWith("image/"));
          if (!f) return false;
          uploadImage(f);
          return true;
        },
        handleDrop: (view, e, slice) => {
          const t = besideTarget(e as DragEvent);
          const f = [...((e as DragEvent).dataTransfer?.files ?? [])].find((x) => x.type.startsWith("image/"));
          if (f && t) {
            uploadImage(f, undefined, t);
            return true;
          }
          // Arrastrar una imagen del documento al borde de otra: se van juntas a una galería.
          const moved = slice?.content.childCount === 1 ? slice.content.firstChild : null;
          const sel = view.state.selection as any;
          if (!f && t && moved?.type.name === "image" && sel.node?.type.name === "image" && sel.node.attrs.id !== t.id) {
            placeBeside(t.id, t.side, sel.node, sel.from);
            return true;
          }
          if (!f) return false;
          const pos = view.posAtCoords({ left: (e as DragEvent).clientX, top: (e as DragEvent).clientY })?.pos;
          uploadImage(f, pos);
          return true;
        },
      },
    });
  }

  const bar = $("toolbar");
  if (!canEdit) bar.parentElement!.remove();
  else {
    for (const b of buttons) {
      if (b === "|" || b === "<>") {
        const sp = document.createElement("span");
        sp.className = b === "|" ? "tsep" : "tspacer";
        bar.append(sp);
        continue;
      }
      const el = document.createElement("button");
      el.className = "tb";
      el.innerHTML = svg(b.id);
      el.title = b.title;
      el.dataset.id = b.id;
      el.onmousedown = (e) => e.preventDefault();
      el.onclick = () => b.run();
      bar.append(el);
    }
  }
  const paintToolbar = () => {
    for (const b of buttons) {
      if (typeof b === "string") continue;
      const el = bar.querySelector<HTMLButtonElement>(`[data-id="${b.id}"]`);
      el?.classList.toggle("on", !!b.active?.());
      if (el && b.disabled) el.disabled = b.disabled();
    }
    paintTableBar();
  };
  editor.on("selectionUpdate", paintToolbar);
  editor.on("transaction", paintToolbar);

  // ── Barra flotante de la tabla: − filas + · − columnas + · borrar ──────
  const tbar = $("tablebar");
  function currentTable(): { node: any; dom: HTMLElement } | null {
    const { $from } = editor.state.selection;
    for (let d = $from.depth; d > 0; d--) {
      const node = $from.node(d);
      if (node.type.name === "table") {
        const dom = editor.view.nodeDOM($from.before(d)) as HTMLElement | null;
        return dom ? { node, dom: (dom.querySelector?.("table") as HTMLElement) || dom } : null;
      }
    }
    return null;
  }
  function paintTableBar() {
    const t = canEdit && editor.isFocused ? currentTable() : null;
    if (!t) return void (tbar.hidden = true);
    tbar.hidden = false;
    const rows = t.node.childCount;
    const cols = t.node.firstChild?.childCount ?? 0;
    tbar.querySelector<HTMLElement>("[data-rows]")!.textContent = `${rows} filas`;
    tbar.querySelector<HTMLElement>("[data-cols]")!.textContent = `${cols} columnas`;
    const r = t.dom.getBoundingClientRect();
    const s = sheet.getBoundingClientRect();
    tbar.style.transform = `translate(${Math.round(r.right - s.left - tbar.offsetWidth)}px, ${Math.round(r.top - s.top - tbar.offsetHeight - 8)}px)`;
  }
  tbar.addEventListener("mousedown", (e) => e.preventDefault());
  tbar.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest("button")?.dataset.act;
    const ch = editor.chain().focus();
    if (act === "row-") ch.deleteRow().run();
    if (act === "row+") ch.addRowAfter().run();
    if (act === "col-") ch.deleteColumn().run();
    if (act === "col+") ch.addColumnAfter().run();
    if (act === "del") ch.deleteTable().run();
  });

  // ── Liga: un globito junto a la barra, no un prompt() del navegador ──────
  const pop = $("linkpop");
  const linkInput = $<HTMLInputElement>("linkInput");
  function openLinkPop() {
    const btn = bar.querySelector<HTMLElement>('[data-id="link"]')!.getBoundingClientRect();
    pop.style.left = `${Math.min(btn.left, innerWidth - 400)}px`;
    pop.style.top = `${btn.bottom + 8}px`;
    linkInput.value = (editor.getAttributes("link").href as string) || "";
    $("linkDel").hidden = !editor.isActive("link");
    pop.hidden = false;
    linkInput.focus();
    linkInput.select();
  }
  const applyLink = () => {
    let href = linkInput.value.trim();
    pop.hidden = true;
    if (!href) return void c().extendMarkRange("link").unsetLink().run();
    if (!/^(https?:|mailto:|tel:|\/|#)/i.test(href)) href = "https://" + href;
    if (editor.state.selection.empty && !editor.isActive("link"))
      return void c().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href } }] }).run();
    c().extendMarkRange("link").setLink({ href }).run();
  };
  $("linkOk").onclick = applyLink;
  $("linkDel").onclick = () => {
    pop.hidden = true;
    c().extendMarkRange("link").unsetLink().run();
  };
  linkInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") (e.preventDefault(), applyLink());
    if (e.key === "Escape") (pop.hidden = true), editor.commands.focus();
  });
  document.addEventListener("mousedown", (e) => {
    if (!pop.hidden && !pop.contains(e.target as Node) && !(e.target as HTMLElement).closest('[data-id="link"]')) pop.hidden = true;
  });
  editor.view.dom.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") (e.preventDefault(), openLinkPop());
  });

  // ── Compartir: liga para editar o de sólo lectura ───────────────────────
  if (canEdit) {
    $("share").hidden = false;
    $("sharebar").hidden = localStorage.getItem("eb-doc-sharebar") === "off";
    const modal = $("shareModal");
    const open = () => (modal.hidden = false);
    const close = () => (modal.hidden = true);
    $("share").onclick = open;
    $("copy").onclick = open;
    $("shareClose").onclick = close;
    $("sharebarClose").onclick = () => {
      localStorage.setItem("eb-doc-sharebar", "off");
      $("sharebar").hidden = true;
    };
    modal.addEventListener("mousedown", (e) => e.target === modal && close());
    addEventListener("keydown", (e) => e.key === "Escape" && close());
    // Acceso general (como Google Docs): quién entra con una liga anónima. Lo cambia sólo quien entró
    // verificado; las invitaciones personales entran siempre.
    type Access = "invited" | "view" | "edit";
    const ICONS: Record<Access, string> = {
      invited: '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>',
      view: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
      edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/></svg>',
    };
    const HINTS: Record<Access, string> = {
      invited: "Sólo entran las personas que invitaste. Cada cambio queda verificado.",
      view: "Quien tenga la liga ve los cambios en vivo, sin editar.",
      edit: "Quien tenga la liga edita sin cuenta: sus cambios quedan sin verificar.",
    };
    const LABELS: Record<Access, string> = { invited: "Sólo personas invitadas", view: "Cualquiera con la liga puede ver", edit: "Cualquiera con la liga puede editar" };
    const accBtn = $("accessBtn") as HTMLButtonElement;
    const menu = $("accessMenu");
    let current: Access = "invited";
    const copyBtn = $("copyLink") as HTMLButtonElement;
    const copyLabel = copyBtn.innerHTML;
    const links: Partial<Record<"view" | "edit", string>> = {};
    let canChange = false;
    function paintAccess(a: Access) {
      current = a;
      $("accessLabel").textContent = LABELS[a];
      accBtn.disabled = !canChange;
      const ic = $("accessIc");
      ic.innerHTML = ICONS[a];
      ic.className = "share-ic" + (a === "invited" ? " lock" : a === "edit" ? " warn" : "");
      $("accessHint").textContent = canChange ? HINTS[a] : HINTS[a] + " Sólo quien fue invitado puede cambiarlo.";
      copyBtn.disabled = a === "invited";
      copyBtn.title = a === "invited" ? "Abre el acceso general para compartir una liga" : "";
    }
    async function loadAccess() {
      const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/access`, { headers: { authorization: `Bearer ${TOKEN}` } }).catch(() => null);
      if (!r?.ok) return;
      const j = (await r.json()) as { access: Access; canChange: boolean };
      canChange = j.canChange;
      paintAccess(j.access);
    }
    $("share").addEventListener("click", loadAccess);
    $("copy").addEventListener("click", loadAccess);
    const closeMenu = () => ((menu.hidden = true), accBtn.setAttribute("aria-expanded", "false"));
    accBtn.onclick = (e) => {
      e.stopPropagation();
      if (!menu.hidden) return closeMenu();
      menu.innerHTML = "";
      for (const a of ["invited", "view", "edit"] as Access[]) {
        const o = document.createElement("button");
        o.type = "button";
        o.className = "acc-opt";
        o.setAttribute("role", "option");
        o.setAttribute("aria-selected", String(a === current));
        o.innerHTML = `<span class="share-ic${a === "invited" ? " lock" : a === "edit" ? " warn" : ""}">${ICONS[a]}</span><span class="t"><b></b><small></small></span><svg class="chk" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
        o.querySelector("b")!.textContent = LABELS[a];
        o.querySelector("small")!.textContent = HINTS[a];
        o.onclick = () => (closeMenu(), a !== current && setAccess(a));
        menu.append(o);
      }
      menu.hidden = false;
      accBtn.setAttribute("aria-expanded", "true");
      (menu.querySelector('[aria-selected="true"]') as HTMLElement | null)?.focus();
    };
    document.addEventListener("click", (e) => !menu.hidden && !menu.contains(e.target as Node) && closeMenu());
    addEventListener("keydown", (e) => e.key === "Escape" && !menu.hidden && closeMenu());
    const setAccess = async (next: Access) => {
      const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/access`, {
        method: "POST",
        headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ access: next }),
      }).catch(() => null);
      if (!r?.ok) return toast("No se pudo cambiar el acceso."), loadAccess();
      const a = ((await r.json()) as { access: Access }).access;
      paintAccess(a);
      toast(a === "invited" ? "Listo: sólo entran personas invitadas" : a === "view" ? "Listo: con la liga pueden ver" : "Listo: con la liga pueden editar");
    };
    copyBtn.onclick = async () => {
      const role = current === "view" ? "view" : "edit";
      try {
        if (!links[role]) {
          const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/share`, {
            method: "POST",
            headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
            body: JSON.stringify({ role }),
          });
          if (!r.ok) throw new Error(String(r.status));
          links[role] = ((await r.json()) as { url: string }).url;
        }
        await navigator.clipboard.writeText(links[role]!);
        copyBtn.classList.add("done");
        copyBtn.textContent = "✓ Copiada";
        toast(role === "view" ? "Liga de sólo lectura copiada" : "Liga para editar copiada");
        setTimeout(() => (copyBtn.classList.remove("done"), (copyBtn.innerHTML = copyLabel)), 1800);
      } catch {
        toast("No se pudo crear la liga. Intenta de nuevo.");
      }
    };
    // Invitar por correo: EasyBits manda la liga personal; aquí vemos a quién y en qué va cada quien.
    const form = $("inviteForm") as HTMLFormElement;
    const msg = $("inviteMsg");
    type Invitee = { email: string; name: string; invitedAt: number | null; openedAt: number | null; wroteAt: number | null; status: "invited" | "opened" | "wrote" };
    const STATUS = { invited: "Invitado", opened: "Ya abrió", wrote: "Ya escribió" };
    async function paintInvitees(highlight?: string) {
      const box = $("invitees");
      const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/invites`, { headers: { authorization: `Bearer ${TOKEN}` } }).catch(() => null);
      if (!r?.ok) return;
      const { items } = (await r.json()) as { items: Invitee[] };
      box.hidden = !items.length;
      box.innerHTML = "";
      for (const v of items) {
        const row = document.createElement("div");
        row.className = "inv" + (v.email === highlight ? " new" : "");
        const av = document.createElement("span");
        av.className = "inv-av";
        paintAvatar(av, { name: v.name, color: colorFor(v.name) });
        const b = document.createElement("span");
        b.className = "inv-b";
        const nm = document.createElement("b");
        nm.textContent = v.name;
        const sub = document.createElement("small");
        const when = v.wroteAt ?? v.openedAt ?? v.invitedAt;
        sub.textContent = `${v.email}${when ? " · " + ago(when) : ""}`;
        b.append(nm, sub);
        const pill = document.createElement("span");
        pill.className = `pill ${v.status}`;
        pill.textContent = STATUS[v.status];
        row.append(av, b, pill);
        box.append(row);
      }
    }
    $("share").addEventListener("click", () => paintInvitees());
    $("copy").addEventListener("click", () => paintInvitees());
    form.onsubmit = async (e) => {
      e.preventDefault();
      const email = ($("inviteEmail") as HTMLInputElement).value.trim();
      const nm = ($("inviteName") as HTMLInputElement).value.trim();
      const btn = $("inviteBtn") as HTMLButtonElement;
      btn.disabled = true;
      msg.className = "invite-msg";
      msg.textContent = "";
      btn.textContent = "Enviando…";
      try {
        const r = await fetch(`/api/docs/${encodeURIComponent(DOC)}/invite`, {
          method: "POST",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
          body: JSON.stringify({ email, name: nm, from: me.name }),
        });
        const j = (await r.json().catch(() => ({}))) as { error?: string; invited?: string; name?: string };
        if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
        msg.textContent = "";
        form.reset();
        toast(`Invitación enviada a ${j.name}`);
        await paintInvitees(j.invited);
      } catch (err) {
        msg.className = "invite-msg err";
        msg.textContent = (err as Error).message || "No se pudo enviar la invitación";
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 6h16v12H4z"/><path d="M4 7l8 6 8-6"/></svg>Invitar';
      }
    };
    // Conectar un agente: liga MCP de este documento (sólo quien entró verificado). El agente escribe con su nombre.
    if (!PERSONAL && TICKET.role !== "view") {
      // Con la liga general sí se edita, pero conectar un agente pide saber quién eres: se explica en vez de esconderlo.
      const aform = $("agentForm") as HTMLFormElement;
      aform.hidden = false;
      aform.querySelector(".invite-row")!.remove();
      const note = document.createElement("p");
      note.className = "agent-note";
      note.textContent = "Para conectar tu agente, entra con la liga personal que te llegó por correo (revisa spam). Si no tienes una, pide a quien te compartió el documento que te invite por correo.";
      aform.append(note);
    }
    if (PERSONAL) {
      const aform = $("agentForm") as HTMLFormElement;
      aform.hidden = false;
      const api = (path = "", init: RequestInit = {}) =>
        fetch(`/api/docs/${encodeURIComponent(DOC)}/agents${path}`, { ...init, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" } });
      async function paintAgents() {
        const r = await api().catch(() => null);
        if (!r?.ok) return;
        const { items } = (await r.json()) as { items: { jti: string; name: string; by?: string; createdAt: number; url?: string; robot: number; mine?: boolean }[] };
        const box = $("agents");
        box.hidden = !items.length;
        box.innerHTML = "";
        for (const g of items) {
          const row = document.createElement("div");
          row.className = "inv";
          const av = document.createElement("span");
          av.className = "inv-av";
          paintAvatar(av, { name: g.name, color: colorFor(g.name), avatar: `robot:${g.robot}` });
          const b = document.createElement("span");
          b.className = "inv-b";
          const nm = document.createElement("b");
          nm.textContent = g.name;
          const sm = document.createElement("small");
          sm.textContent = `Agente${g.by ? ` de ${g.by}` : ""} · ${ago(g.createdAt)}`;
          b.append(nm, sm);
          const rev = document.createElement("button");
          rev.type = "button";
          rev.className = "agents-rev";
          rev.title = `Desconectar a ${g.name}`;
          rev.innerHTML = '<svg viewBox="0 0 24 24"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1M4 4l16 16"/></svg>';
          rev.onclick = async () => {
            rev.disabled = true;
            await api(`/${encodeURIComponent(g.jti)}`, { method: "DELETE" }).catch(() => null);
            toast(`${g.name} ya no puede entrar`);
            $("agentOut").hidden = true;
            paintAgents();
          };
          const cp = document.createElement("button");
          cp.type = "button";
          cp.className = "agents-rev agents-cp";
          cp.title = `Copiar la liga de ${g.name}`;
          cp.innerHTML = COPY_ICON;
          cp.onclick = async () => {
            await navigator.clipboard.writeText(g.url!).catch(() => {});
            cp.innerHTML = CHECK;
            cp.classList.add("done");
            toast(`Liga de ${g.name} copiada`);
            setTimeout(() => ((cp.innerHTML = COPY_ICON), cp.classList.remove("done")), 1600);
          };
          // Sólo quien lo conectó (o el dueño) copia su liga o lo desconecta.
          if (g.mine && g.url) row.append(av, b, cp, rev);
          else row.append(av, b);
          box.append(row);
        }
      }
      $("share").addEventListener("click", () => paintAgents());
      $("copy").addEventListener("click", () => paintAgents());
      const COPY_ICON = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/></svg>';
      // Copiar con palomita en el mismo botón (y aviso) para que se note que sí se copió.
      const CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
      const copyBtn = (btnId: string, inputId: string, what: string) => {
        const btn = $(btnId);
        const icon = btn.innerHTML;
        btn.onclick = async () => {
          const input = $(inputId) as HTMLInputElement;
          input.select();
          await navigator.clipboard.writeText(input.value).catch(() => document.execCommand("copy"));
          btn.innerHTML = CHECK;
          btn.classList.add("done");
          toast(`${what} copiado`);
          setTimeout(() => {
            btn.innerHTML = icon;
            btn.classList.remove("done");
          }, 1600);
        };
      };
      copyBtn("agentCopy", "agentUrl", "Liga");
      aform.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $("agentBtn") as HTMLButtonElement;
        btn.disabled = true;
        try {
          const r = await api("", { method: "POST", body: JSON.stringify({ name: ($("agentName") as HTMLInputElement).value.trim() }) });
          const j = (await r.json().catch(() => ({}))) as { url?: string; name?: string; error?: string };
          if (!r.ok || !j.url) throw new Error(j.error || `Error ${r.status}`);
          ($("agentUrl") as HTMLInputElement).value = j.url;
          $("agentOut").hidden = false;
          ($("agentName") as HTMLInputElement).value = "";
          paintAgents();
        } catch (err) {
          toast((err as Error).message || "No se pudo crear la liga");
        } finally {
          btn.disabled = false;
        }
      };
    }
  } else $("ro").hidden = false;

  paintMeta();
}

main().catch((err) => {
  // Si el arranque truena, nunca se queda «conectando…» con la hoja vacía.
  console.error(err);
  document.getElementById("editor")?.removeAttribute("hidden");
  const live = document.querySelector("#live span");
  if (live) live.textContent = "Error al cargar · recarga";
});
