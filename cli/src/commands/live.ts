import { readFileSync, writeFileSync } from "node:fs";
import type { Command, Ctx } from "../types.js";
import { bool, int, need, str } from "../args.js";
import { emit, fmtDate, table } from "../output.js";
import { api } from "../api.js";
import { openUrl } from "../auth.js";
import { usageError } from "../errors.js";
import { YES_OPTION, confirm, requireYesIfHeadless } from "../prompt.js";
import { t } from "../i18n.js";

// Documentos vivos: varias personas y agentes los editan a la vez en el navegador (con el puntero y el
// nombre de cada quien) y se actualizan solos con alarmas. Se nombran por id o por título.

type LiveDoc = { id: string; title: string; createdAt?: string; updatedAt?: string };
type Block = { id: string; type: string; md: string; status: string; author?: string };
type Share = { url: string; role: "edit" | "view"; expiresAt: string };

const ref = (r: string) => encodeURIComponent(r);

/** Markdown de `--md`, de `--file` o de stdin (`-`). */
function markdownFrom(ctx: Ctx): string | undefined {
  const md = str(ctx, "md");
  if (md !== undefined) return md;
  const file = str(ctx, "file");
  if (file === undefined) return undefined;
  return readFileSync(file === "-" ? 0 : file, "utf8");
}

export const live: Command = {
  name: "live",
  aliases: ["live-docs"],
  group: "Content",
  summary: "Live documents: edited by people and agents at the same time (live pointers with names) and self-updating with alarms",
  synopsis: "live <ls|create|get|edit|share|history|export|open|schedule|alarms|rm>",
  subs: {
    ls: {
      aliases: ["list"],
      summary: "List your live documents",
      usage: "easybits live ls",
      examples: ["easybits live ls", "easybits live ls --json"],
      async run(ctx) {
        const { items } = await api<{ items: LiveDoc[] }>(ctx, "GET", "/live-docs");
        emit(ctx, { items }, () =>
          table(
            items.map((d) => ({ title: d.title, updated: fmtDate(d.updatedAt ?? null), id: d.id })),
            [["title", "TITLE"], ["updated", "UPDATED"], ["id", "ID"]],
            t("No live documents. Create one: easybits live create --title Prices", "Sin documentos vivos. Crea uno: easybits live create --title Precios"),
          ),
        );
      },
    },
    create: {
      summary: "Create a live document and print its edit link (whoever opens it can edit)",
      usage: "easybits live create [--title <t>] [--md <markdown> | --file <path|->] [--access invited|view|edit] [--open]",
      options: {
        access: { type: "string", value: "invited|view|edit", description: "Who gets in with an anonymous link: invited = only people you invite by email (verified), view, edit" },
        title: { type: "string", value: "title", description: "Document title" },
        md: { type: "string", value: "markdown", description: "Initial content in markdown" },
        file: { type: "string", value: "path", description: "Read the initial markdown from a file (- = stdin)" },
        open: { type: "boolean", description: "Open it in the browser" },
      },
      examples: [
        'easybits live create --title "Weekly plan" --file plan.md --open',
        'easybits live create --title Notes --md "- [ ] Call the supplier"',
        "easybits live create --title Contract --file contract.md --access invited",
      ],
      async run(ctx) {
        const doc = await api<LiveDoc & { share: Share | null }>(ctx, "POST", "/live-docs", { title: str(ctx, "title"), markdown: markdownFrom(ctx), access: str(ctx, "access") });
        if (bool(ctx, "open")) openUrl((await api<Share>(ctx, "POST", `/live-docs/${doc.id}/open`, {})).url);
        emit(ctx, doc, () => {
          console.log(t(`Created «${doc.title}» (${doc.id})`, `Creado «${doc.title}» (${doc.id})`));
          console.log(doc.share ? doc.share.url : t(`Only invited people get in: easybits live share ${doc.id} --to <email>`, `Sólo entran personas invitadas: easybits live share ${doc.id} --to <correo>`));
        });
      },
    },
    get: {
      aliases: ["show", "cat"],
      summary: "Print a live document as it is right now (markdown; --blocks for block ids)",
      usage: "easybits live get <id|title> [--blocks]",
      options: { blocks: { type: "boolean", description: "List blocks with their ids (to edit or schedule one)" } },
      examples: ["easybits live get Prices", "easybits live get Prices --blocks", "easybits live get Prices --json"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const doc = await api<LiveDoc & { rev: number; markdown: string; blocks: Block[] }>(ctx, "GET", `/live-docs/${ref(id)}`);
        emit(ctx, doc, () => {
          if (!bool(ctx, "blocks")) return console.log(doc.markdown);
          table(
            doc.blocks.map((b) => ({ id: b.id, type: b.type, text: b.status === "pending" ? "…" : b.md.replace(/\s+/g, " ").slice(0, 70), by: b.author ?? "" })),
            [["id", "ID"], ["type", "TYPE"], ["text", "TEXT"], ["by", "BY"]],
            t("(empty)", "(vacío)"),
          );
        });
      },
    },
    edit: {
      summary: "Append markdown, replace a block or rename; people with it open see it instantly",
      usage: "easybits live edit <id|title> [--append <md> | --file <path|->] [--block <id> --md <text>] [--title <t>]",
      options: {
        append: { type: "string", value: "markdown", description: "Markdown added at the end" },
        file: { type: "string", value: "path", description: "Append the markdown of a file (- = stdin)" },
        block: { type: "string", value: "id", description: "Block to replace (see live get --blocks)" },
        md: { type: "string", value: "text", description: "New text for --block" },
        title: { type: "string", value: "title", description: "New title" },
      },
      examples: [
        'easybits live edit Prices --append "- Bolillo $3"',
        'easybits live edit Prices --block a1b2c3 --md "Closed today"',
      ],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const block = str(ctx, "block");
        const md = str(ctx, "md");
        if (block && md === undefined) throw usageError(t("--block needs --md", "--block necesita --md"), this.usage);
        const file = str(ctx, "file");
        const append = str(ctx, "append") ?? (file !== undefined ? readFileSync(file === "-" ? 0 : file, "utf8") : undefined);
        const body = { append, title: str(ctx, "title"), ops: block ? [{ op: "replace", id: block, md }] : undefined };
        if (!body.append && !body.title && !body.ops) throw usageError(t("Nothing to change.", "Nada que cambiar."), this.usage);
        const r = await api<{ applied: number; failed: { ref?: string; reason: string }[] }>(ctx, "PATCH", `/live-docs/${ref(id)}`, body);
        emit(ctx, r, () => {
          console.log(t(`${r.applied} change(s) applied`, `${r.applied} cambio(s) aplicados`));
          for (const f of r.failed ?? []) console.error(t(`  not applied: ${f.ref ?? ""} (${f.reason})`, `  no se aplicó: ${f.ref ?? ""} (${f.reason})`));
        });
      },
    },
    share: {
      summary: "Print a link: edit (default) or view-only (still live); --to emails a personal invite instead",
      usage: "easybits live share <id|title> [--view] [--days <n>] [--to <email> [--name <name>]] [--access invited|view|edit]",
      options: {
        access: { type: "string", value: "invited|view|edit", description: "Only change general access (invited closes every anonymous link, even ones already shared)" },
        view: { type: "boolean", description: "Read-only link" },
        days: { type: "string", value: "n", description: "Days until it expires (default 30, max 365)" },
        to: { type: "string", value: "email", description: "Email a personal link: everything that person writes is recorded under their name (verified). The link is not printed" },
        name: { type: "string", value: "name", description: "Name the invited person appears with (with --to)" },
      },
      examples: [
        "easybits live share Prices",
        "easybits live share Prices --view --days 7",
        'easybits live share Contract --to juan@example.com --name "Juan Pérez"',
        "easybits live share Contract --access invited",
      ],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const access = str(ctx, "access");
        if (access && !str(ctx, "to")) {
          const r = await api<{ access: string }>(ctx, "POST", `/live-docs/${ref(id)}/share`, { access });
          return emit(ctx, r, () => console.log(t(`General access: ${r.access}`, `Acceso general: ${r.access}`)));
        }
        const to = str(ctx, "to");
        const body = { role: bool(ctx, "view") ? "view" : "edit", days: int(ctx, "days", this.usage), ...(to ? { to, name: str(ctx, "name") } : {}) };
        if (to) {
          const r = await api<{ invited: string; name: string; expiresAt: string }>(ctx, "POST", `/live-docs/${ref(id)}/share`, body);
          return emit(ctx, r, () => console.log(t(`Invite sent to ${r.invited} (${r.name}), expires ${fmtDate(r.expiresAt)}`, `Invitación enviada a ${r.invited} (${r.name}), vence ${fmtDate(r.expiresAt)}`)));
        }
        const s = await api<Share>(ctx, "POST", `/live-docs/${ref(id)}/share`, body);
        emit(ctx, s, () => console.log(s.url));
      },
    },
    history: {
      summary: "Who changed what and when (revisions); --evidence prints the full hash-chained log",
      usage: "easybits live history <id|title> [--evidence]",
      options: { evidence: { type: "boolean", description: "Full log with hash chain, IP and browser of each change (JSON, to keep as evidence)" } },
      examples: ["easybits live history Contract", "easybits live history Contract --evidence > evidence.json"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        if (bool(ctx, "evidence")) {
          const e = await api<unknown>(ctx, "GET", `/live-docs/${ref(id)}/history?evidence=1`);
          return console.log(JSON.stringify(e, null, 2));
        }
        type Rev = { end: number; name: string; via: string; verified: boolean; ins: number; del: number };
        const r = await api<{ revisions: Rev[] }>(ctx, "GET", `/live-docs/${ref(id)}/history`);
        emit(ctx, r, () =>
          table(
            r.revisions.map((v) => ({
              when: fmtDate(new Date(v.end).toISOString()),
              who: v.name + (v.verified ? " ✓" : ""),
              how: v.via === "personal" ? t("email-verified", "verificado por correo") : v.via === "link" ? t("shared link (unverified)", "liga compartida (sin verificar)") : v.via,
              ins: `+${v.ins}`,
              del: `-${v.del}`,
            })),
            [["when", "WHEN"], ["who", "WHO"], ["how", "HOW"], ["ins", "+"], ["del", "-"]],
            t("No changes yet.", "Todavía no hay cambios."),
          ),
        );
      },
    },
    export: {
      summary: "Download a live document as PDF, Word (.docx), Excel (.xlsx, one sheet per table) or CSV",
      usage: "easybits live export <id|title> --format pdf|docx|xlsx|csv [--out <path>]",
      options: {
        format: { type: "string", value: "pdf|docx|xlsx|csv", description: "File format" },
        out: { type: "string", value: "path", description: "Where to save it (default: the document title in the current folder)" },
      },
      examples: ["easybits live export Contract --format pdf", "easybits live export Prices --format xlsx --out prices.xlsx"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const format = str(ctx, "format");
        if (!format) throw usageError(t("--format is required", "--format es obligatorio"), this.usage);
        const r = await api<{ url: string; filename: string; urlExpiresAt?: string }>(ctx, "POST", `/live-docs/${ref(id)}/export`, { format });
        const out = str(ctx, "out") || r.filename;
        const res = await fetch(r.url);
        if (!res.ok) throw new Error(t(`Download failed (${res.status})`, `No se pudo descargar (${res.status})`));
        writeFileSync(out, Buffer.from(await res.arrayBuffer()));
        emit(ctx, { ...r, path: out }, () => console.log(t(`Saved ${out}`, `Guardado ${out}`)));
      },
    },
    open: {
      summary: "Open a live document in the browser with your own link (does not change who can get in)",
      usage: "easybits live open <id|title>",
      examples: ["easybits live open Prices"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        // Liga personal del dueño: entra verificado y no abre el documento a ligas anónimas.
        const s = await api<Share>(ctx, "POST", `/live-docs/${ref(id)}/open`, {});
        openUrl(s.url);
        emit(ctx, s, () => console.log(s.url));
      },
    },
    schedule: {
      summary: "Make a block update itself: fetch a URL every N minutes and write the result into it",
      usage: "easybits live schedule <id|title> --block <id> --url <https://…> [--template <text>] [--every <min> | --at <iso>]",
      options: {
        block: { type: "string", value: "id", description: "Block to update (see live get --blocks)" },
        url: { type: "string", value: "url", description: "https URL returning JSON or text" },
        template: { type: "string", value: "text", description: "Text with {{json.path}} and {{now}}" },
        every: { type: "string", value: "min", description: "Every N minutes (min 1)" },
        at: { type: "string", value: "iso", description: "Once, at this date (ISO 8601)" },
      },
      examples: [
        'easybits live schedule Prices --block a1b2c3 --url https://open.er-api.com/v6/latest/USD --template "USD → MXN: ${{rates.MXN}} · {{now}}" --every 60',
      ],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const block = str(ctx, "block");
        const url = str(ctx, "url");
        if (!block || !url) throw usageError(t("--block and --url are required", "--block y --url son obligatorios"), this.usage);
        const r = await api<{ id: string; at: number; every_s: number | null }>(ctx, "POST", `/live-docs/${ref(id)}/alarms`, {
          block,
          url,
          template: str(ctx, "template"),
          everyMinutes: int(ctx, "every", this.usage),
          at: str(ctx, "at"),
        });
        emit(ctx, r, () =>
          console.log(
            r.every_s
              ? t(`Alarm ${r.id}: every ${r.every_s / 60} min`, `Alarma ${r.id}: cada ${r.every_s / 60} min`)
              : t(`Alarm ${r.id}: once at ${new Date(r.at).toISOString()}`, `Alarma ${r.id}: una vez a las ${new Date(r.at).toISOString()}`),
          ),
        );
      },
    },
    alarms: {
      summary: "List a document's alarms; --rm <alarm-id> deletes one",
      usage: "easybits live alarms <id|title> [--rm <alarm-id>]",
      options: { rm: { type: "string", value: "alarm-id", description: "Delete this alarm" } },
      examples: ["easybits live alarms Prices", "easybits live alarms Prices --rm e3468f5a"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        const rm = str(ctx, "rm");
        if (rm) {
          const r = await api<{ ok: true }>(ctx, "DELETE", `/live-docs/${ref(id)}/alarms/${ref(rm)}`);
          return emit(ctx, r, () => console.log(t(`Deleted alarm ${rm}`, `Alarma ${rm} borrada`)));
        }
        const { items } = await api<{ items: { id: string; at: number; every_s: number | null; action: { url?: string; block?: string }; last_error: string | null }[] }>(
          ctx,
          "GET",
          `/live-docs/${ref(id)}/alarms`,
        );
        emit(ctx, { items }, () =>
          table(
            items.map((a) => ({ id: a.id, next: fmtDate(new Date(a.at).toISOString()), every: a.every_s ? `${a.every_s / 60} min` : "—", block: a.action.block ?? "", error: a.last_error ?? "" })),
            [["id", "ID"], ["next", "NEXT"], ["every", "EVERY"], ["block", "BLOCK"], ["error", "LAST ERROR"]],
            t("No alarms.", "Sin alarmas."),
          ),
        );
      },
    },
    rm: {
      aliases: ["remove", "delete"],
      summary: "Delete a live document and its alarms; its links stop working",
      usage: "easybits live rm <id|title> [--yes]",
      options: { ...YES_OPTION },
      examples: ["easybits live rm Prices --yes"],
      async run(ctx) {
        const id = need(ctx, 0, "id|title", this.usage);
        requireYesIfHeadless(ctx);
        await confirm(ctx, t(`Delete live document «${id}»?`, `¿Borrar el documento vivo «${id}»?`));
        const r = await api<{ ok: true; id: string }>(ctx, "DELETE", `/live-docs/${ref(id)}`);
        emit(ctx, r, () => console.log(t(`Deleted «${id}»`, `Borrado «${id}»`)));
      },
    },
  },
  defaultSub: "ls",
};
