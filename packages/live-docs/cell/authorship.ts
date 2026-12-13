// «Quién escribió»: colorea cada letra con el color de su autor y deja comparar versiones del historial.
// La autoría sale de la bitácora del servidor (`/authors`: clientID de Yjs → persona), no del navegador.
import { Extension, Mark } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import * as Y from "yjs";

export type Author = { name: string; via: string; verified: boolean };
export type AuthorLookup = (client: number) => (Author & { color: string }) | null;

export const authorKey = new PluginKey<{ on: boolean; only: string | null; deco: DecorationSet }>("authorship");

/** Recorre los textos del documento y regresa tramos [desde, hasta, clientID] de lo visible. */
function spans(doc: PMNode, mapping: Map<unknown, unknown>): Array<[number, number, number]> {
  const yOf = new Map<PMNode, Y.XmlElement>();
  mapping.forEach((pm, y) => {
    if (y instanceof Y.XmlElement && pm && !Array.isArray(pm)) yOf.set(pm as PMNode, y);
  });
  const out: Array<[number, number, number]> = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const el = yOf.get(node);
    if (!el) return false;
    let p = pos + 1;
    for (const child of el.toArray()) {
      if (child instanceof Y.XmlText) {
        for (let item = child._start; item; item = item.right) {
          if (item.deleted || !item.countable) continue;
          if (item.content instanceof Y.ContentString) out.push([p, p + item.length, item.id.client]);
          p += item.length;
        }
      } else {
        const pm = mapping.get(child) as PMNode | undefined;
        p += pm && !Array.isArray(pm) ? pm.nodeSize : 1;
      }
    }
    return false;
  });
  return out;
}

/** Decoraciones por autor (opcionalmente sólo de una persona). */
function build(doc: PMNode, state: unknown, lookup: AuthorLookup, only: string | null): DecorationSet {
  const ys = ySyncPluginKey.getState(state as any) as { binding?: { mapping: Map<unknown, unknown> }; snapshot?: unknown; prevSnapshot?: unknown } | undefined;
  if (!ys?.binding || ys.snapshot || ys.prevSnapshot) return DecorationSet.empty;
  const decos: Decoration[] = [];
  for (const [from, to, client] of spans(doc, ys.binding.mapping)) {
    const a = lookup(client);
    if (!a || (only && a.name !== only) || to > doc.content.size) continue;
    decos.push(
      Decoration.inline(from, to, {
        class: "by",
        style: `--by:${a.color}`,
        "data-by": a.name,
        "data-verified": a.verified ? "1" : "0",
      }),
    );
  }
  return DecorationSet.create(doc, decos);
}

/** El resaltado, prendido o apagado con `setAuthors(view, {on, only})`. */
export function AuthorHighlight(lookup: AuthorLookup) {
  return Extension.create({
    name: "authorHighlight",
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: authorKey,
          state: {
            init: (): { on: boolean; only: string | null; deco: DecorationSet } => ({ on: false, only: null, deco: DecorationSet.empty }),
            apply(tr, prev, old) {
              const m = tr.getMeta(authorKey) as { on?: boolean; only?: string | null; refresh?: boolean } | undefined;
              const on = m?.on ?? prev.on;
              const only = m && "only" in m ? (m.only ?? null) : prev.only;
              if (!on) return { on, only, deco: DecorationSet.empty };
              if (m) return { on, only, deco: build(tr.doc, old, lookup, only) };
              return { on, only, deco: prev.deco.map(tr.mapping, tr.doc) };
            },
          },
          props: { decorations: (s) => authorKey.getState(s)?.deco },
        }),
      ];
    },
  });
}

/** Lo agregado/borrado en el modo comparar (lo pinta y-tiptap con la marca `ychange`). */
export const YChange = Mark.create({
  name: "ychange",
  inclusive: false,
  excludes: "",
  addAttributes: () => ({ user: { default: null }, type: { default: null }, color: { default: null } }),
  parseHTML: () => [],
  renderHTML({ mark }) {
    const { user, type, color } = mark.attrs as { user: string | null; type: string; color: { dark?: string } | null };
    return ["span", { class: `yc yc-${type}`, style: `--yc:${color?.dark ?? "#64748b"}`, title: `${type === "removed" ? "Borró" : "Agregó"} ${user ?? "alguien"}` }, 0];
  },
});

/** Bloques enteros agregados/borrados en el modo comparar. */
export const YChangeBlocks = Extension.create({
  name: "ychangeBlocks",
  addGlobalAttributes: () => [
    {
      types: ["paragraph", "heading", "listItem", "taskItem", "blockquote", "codeBlock", "tableRow"],
      attributes: {
        ychange: {
          default: null,
          rendered: true,
          parseHTML: () => null,
          renderHTML: (a) => (a.ychange?.type ? { "data-ychange": a.ychange.type, style: `--yc:${a.ychange.color?.dark ?? "#64748b"}` } : {}),
        },
      },
    },
  ],
});

/**
 * Lo que y-tiptap le pregunta a `permanentUserData` al comparar: quién agregó (por clientID) y quién borró
 * (por los rangos que manda el servidor). Sin `Y.PermanentUserData`: ésa vive en el documento y la escribe
 * cualquiera.
 */
export function makeAttribution(lookup: AuthorLookup) {
  let deletes: Array<[number, number, number, string]> = [];
  return {
    pud: {
      dss: new Map(),
      getUserByClientId: (client: number) => lookup(client)?.name ?? null,
      getUserByDeletedId: (id: { client: number; clock: number }) => {
        for (const [c, k, n, name] of deletes) if (c === id.client && id.clock >= k && id.clock < k + n) return name;
        return null;
      },
    },
    setDeletes: (d: typeof deletes) => void (deletes = d),
  };
}

export const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
