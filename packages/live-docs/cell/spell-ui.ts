// Ortografía en el editor: subrayados como decorations de ProseMirror (el patrón de TipTap; conviven con
// Yjs porque no tocan el documento) y una tarjeta con sugerencias al hacer clic. El servidor revisa un
// bloque a la vez con el LanguageTool de Ghosty Studio (POST /api/docs/:id/check).
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { offsetToPos, textHash, type SpellMatch } from "./spell";

const key = new PluginKey<DecorationSet>("spelling");

export const Spelling = Extension.create({
  name: "spelling",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const next = tr.getMeta(key) as DecorationSet | undefined;
            return next ?? set.map(tr.mapping, tr.doc);
          },
        },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});

const IGNORED = "ff-ignored";
const ENABLED = "ff-spell";
const ignored = () => new Set<string>(JSON.parse(localStorage.getItem(IGNORED) || "[]"));

/** Bloques con texto (párrafos y títulos en cualquier nivel), con su posición y sus pedazos. */
function textBlocks(doc: PMNode) {
  const out: { id: string; pos: number; node: PMNode }[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock && (node.type.name === "paragraph" || node.type.name === "heading") && node.attrs.id) {
      out.push({ id: String(node.attrs.id), pos, node });
      return false;
    }
  });
  return out;
}
function segments(node: PMNode, pos: number) {
  const segs: { pos: number; text?: string; size: number }[] = [];
  node.forEach((child, offset) => {
    const at = pos + 1 + offset;
    if (child.isText) segs.push({ pos: at, text: child.text!, size: child.nodeSize });
    else segs.push({ pos: at, size: child.nodeSize });
  });
  return segs;
}

export function setupSpelling(
  editor: Editor,
  opts: { doc: string; token: string; button: HTMLElement; toast: (t: string) => void },
) {
  const results = new Map<string, { hash: string; matches: SpellMatch[] }>();
  let on = localStorage.getItem(ENABLED) !== "0";
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  /** Pinta los subrayados de lo que ya se revisó y sigue igual (misma huella). */
  async function repaint() {
    const decos: Decoration[] = [];
    if (on) {
      const ign = ignored();
      for (const b of textBlocks(editor.state.doc)) {
        const r = results.get(b.id);
        if (!r || r.hash !== (await textHash(b.node.textContent))) continue;
        const segs = segments(b.node, b.pos);
        r.matches.forEach((m, i) => {
          const word = b.node.textContent.slice(m.offset, m.offset + m.length);
          if (ign.has(word.toLowerCase())) return;
          const from = offsetToPos(segs, m.offset);
          const to = offsetToPos(segs, m.offset + m.length);
          if (from === null || to === null || to <= from) return;
          decos.push(Decoration.inline(from, to, { class: m.type === "misspelling" ? "sp sp-err" : "sp sp-style", "data-sp": `${b.id}|${i}` }));
        });
      }
    }
    editor.view.dispatch(editor.state.tr.setMeta(key, DecorationSet.create(editor.state.doc, decos)).setMeta("addToHistory", false));
  }

  async function check(id: string) {
    const r = await fetch(`/api/docs/${encodeURIComponent(opts.doc)}/check`, {
      method: "POST",
      headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json" },
      body: JSON.stringify({ block: id }),
    }).catch(() => null);
    if (!r?.ok) return false;
    results.set(id, (await r.json()) as { hash: string; matches: SpellMatch[] });
    return true;
  }

  /** Revisa los bloques que cambiaron desde la última vez, de 4 en 4. */
  async function run() {
    if (!on || running) return;
    running = true;
    try {
      const todo: string[] = [];
      for (const b of textBlocks(editor.state.doc)) {
        if (b.node.textContent.trim().length < 2) continue;
        if (results.get(b.id)?.hash !== (await textHash(b.node.textContent))) todo.push(b.id);
      }
      for (let i = 0; i < todo.length; i += 4) {
        const ok = await Promise.all(todo.slice(i, i + 4).map(check));
        await repaint();
        if (ok.includes(false)) break; // el servicio no responde: ya se reintentará con la siguiente edición
      }
      // Siempre se vuelve a pintar: un cambio de otra persona llega por Yjs reemplazando el documento entero,
      // y eso borra los subrayados aunque no haya nada nuevo que revisar.
      await repaint();
    } finally {
      running = false;
    }
  }
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(run, 1200);
  };

  // ── La tarjeta ──────────────────────────────────────────────────────────
  const card = document.createElement("div");
  card.className = "sp-card";
  card.hidden = true;
  document.body.append(card);
  const close = () => (card.hidden = true);
  document.addEventListener("mousedown", (e) => !card.contains(e.target as Node) && !(e.target as HTMLElement).closest?.(".sp") && close());
  editor.view.dom.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest?.(".sp") as HTMLElement | null;
    if (!el || !on) return;
    const [id, i] = (el.dataset.sp || "").split("|");
    const m = results.get(id)?.matches[Number(i)];
    const b = textBlocks(editor.state.doc).find((x) => x.id === id);
    if (!m || !b) return;
    const segs = segments(b.node, b.pos);
    const from = offsetToPos(segs, m.offset);
    const to = offsetToPos(segs, m.offset + m.length);
    if (from === null || to === null) return;
    const word = b.node.textContent.slice(m.offset, m.offset + m.length);
    card.innerHTML = "";
    const msg = document.createElement("p");
    msg.textContent = m.message || (m.type === "misspelling" ? "Posible falta de ortografía" : "Revisa esta parte");
    card.append(msg);
    const row = document.createElement("div");
    row.className = "sp-opts";
    for (const rep of m.replacements) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "sp-fix";
      btn.textContent = rep || "(quitar)";
      btn.onclick = () => {
        // Una transacción normal: Yjs la sincroniza y queda a tu nombre, como si la hubieras tecleado.
        editor.view.dispatch(editor.state.tr.insertText(rep, from, to));
        results.get(id)!.matches.splice(Number(i), 1);
        close();
        // Se quita al instante (el bloque cambió de huella); lo demás del bloque vuelve con la siguiente revisión.
        repaint();
        editor.commands.focus();
      };
      row.append(btn);
    }
    if (!m.replacements.length) {
      const none = document.createElement("small");
      none.textContent = "Sin sugerencias";
      row.append(none);
    }
    card.append(row);
    const ign = document.createElement("button");
    ign.type = "button";
    ign.className = "sp-ign";
    ign.textContent = `Ignorar «${word}»`;
    ign.onclick = () => {
      localStorage.setItem(IGNORED, JSON.stringify([...ignored(), word.toLowerCase()].slice(-500)));
      close();
      repaint();
      opts.toast(`«${word}» ya no se marca`);
    };
    card.append(ign);
    const rect = el.getBoundingClientRect();
    card.hidden = false;
    card.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - card.offsetWidth - 8))}px`;
    card.style.top = `${rect.bottom + 6 + scrollY}px`;
  });

  // ── Prender / apagar ────────────────────────────────────────────────────
  function set(v: boolean) {
    on = v;
    localStorage.setItem(ENABLED, v ? "1" : "0");
    opts.button.classList.toggle("on", v);
    opts.button.setAttribute("aria-pressed", String(v));
    // Sin dos subrayados a la vez: el del navegador se apaga mientras éste está prendido.
    editor.view.dom.setAttribute("spellcheck", v ? "false" : "true");
    close();
    if (v) run();
    else repaint();
  }
  opts.button.hidden = false;
  // El botón abre un menú (como el diccionario personal de Google Docs): prender/apagar y las palabras
  // ignoradas, cada una con su ✕ para que se vuelva a revisar.
  const menu = document.createElement("div");
  menu.className = "sp-card sp-menu";
  menu.hidden = true;
  document.body.append(menu);
  const paintMenu = () => {
    menu.innerHTML = "";
    const sw = document.createElement("label");
    sw.className = "sp-switch";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = on;
    cb.onchange = () => {
      set(cb.checked);
      opts.toast(on ? "Ortografía prendida" : "Ortografía apagada");
    };
    sw.append(cb, document.createTextNode(" Revisar ortografía"));
    menu.append(sw);
    const words = [...ignored()];
    const h = document.createElement("p");
    h.className = "sp-h";
    h.textContent = words.length ? `Palabras ignoradas (${words.length})` : "No has ignorado ninguna palabra.";
    menu.append(h);
    const list = document.createElement("div");
    list.className = "sp-ignored";
    for (const w of words) {
      const chip = document.createElement("span");
      chip.textContent = w;
      const x = document.createElement("button");
      x.type = "button";
      x.title = `Volver a revisar «${w}»`;
      x.textContent = "×";
      x.onclick = () => {
        localStorage.setItem(IGNORED, JSON.stringify(words.filter((v) => v !== w)));
        paintMenu();
        repaint();
        opts.toast(`«${w}» se vuelve a revisar`);
      };
      chip.append(x);
      list.append(chip);
    }
    menu.append(list);
  };
  opts.button.onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) return void (menu.hidden = true);
    paintMenu();
    const r = opts.button.getBoundingClientRect();
    menu.hidden = false;
    menu.style.top = `${r.bottom + 6 + scrollY}px`;
    menu.style.left = `${Math.max(8, Math.min(r.left, innerWidth - menu.offsetWidth - 8))}px`;
  };
  document.addEventListener("mousedown", (e) => !menu.contains(e.target as Node) && e.target !== opts.button && !opts.button.contains(e.target as Node) && (menu.hidden = true));
  editor.on("update", schedule);
  set(on);
}
