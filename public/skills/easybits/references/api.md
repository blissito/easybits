# EasyBits — REST API v2, the calls an agent actually makes

Base: `B=https://www.easybits.cloud/api/v2` · Auth: `Authorization: Bearer $EASYBITS_API_KEY` ·
JSON bodies unless noted. Full reference per topic: `https://www.easybits.cloud/docs/<section>.md`
(sections: `quickstart`, `agents`, `hosting`, `files`, `databases`, `documents`, `flota`,
`errors`, `all-mcp-tools`…; English: `/en/docs/<section>.md`). OpenAPI 3.1: `https://www.easybits.cloud/openapi.yaml`.
Public tool catalog: `https://www.easybits.cloud/api/tools.json`.

```bash
B=https://www.easybits.cloud/api/v2
H=(-H "Authorization: Bearer $EASYBITS_API_KEY" -H "Content-Type: application/json")
```

## Sandboxes (Firecracker microVMs)

### POST /sandboxes
Body: `{ template, timeoutSeconds?, suspendOnIdle?, hardTtlSeconds?, persistent?, name?, size? }`.
→ `{ sandboxId, status, … }`. Templates:

<!-- generated:templates-en -->
| Template | Kind | Description |
|---|---|---|
| `ubuntu` | base | Full Linux. Install packages, compile, run servers. |
| `python` | base | Python runtime; each run-code is a fresh process. |
| `node` | base | Node 24 + typescript, tsx, pnpm, git and python3; each run-code is a fresh process. |
| `bun` | base | Bun runtime. |
| `dev-box` | base | Clean work box (git, curl, build-essential, Node 22); the recommended one for SSH. |
| `code-interpreter` | base | Python + persistent Jupyter kernel (sandbox_run_cell): variables and charts survive between cells. |
| `eve-nitro` | base | Self-hosted eve (Vercel) server: Node 24, pnpm, eve CLI 0.65; persistent /data, port 3000. |
| `node-agent` | agent | Node + Claude Agent SDK pre-baked (agent_run). |
| `claude-code` | agent | Claude Agent SDK loop; per-token billing. |
| `goose` | agent | goose (AAIF), coding agent with native ACP. |
| `ghostyclaw` | agent | Always-on Ghosty daemon (WhatsApp, Slack, Telegram) with Docker and admin-api. |
| `ghosty-lite` | agent | Lightweight Rust ACP agent, multi-provider; its brain is your own provider key (DeepSeek, Anthropic, OpenAI) or your Claude subscription. |
| `open-ghosty` | agent | Ghosty on open models, SSE web chat. |
| `lang-ghosty` | agent | Ghosty on LangChain, SSE web chat. |
| `rust-ghosty` | agent | DeepSeek-first Ghosty (CodeWhale/Rust) with SSE web chat and WhatsApp. |
| `ghosty-gc` | agent | Ghosty for teams (GTeams): threads, artifacts, collaborative editor. |
| `ghosty-chat` | agent | Persistent Ghosty chat (Express + SSE). |
| `cagent-ghosty` | agent | Ghosty on cagent (Docker), SSE web chat. |
| `openclaw` | agent | OpenClaw, always-on personal AI. |
| `chat-openai` | agent | Persistent Express+SSE chat on OpenAI; create it with agent_create. |
| `chat-anthropic` | agent | Persistent Express+SSE chat on Anthropic; create it with agent_create. |
| `ghosty-studio` | agent | Ghosty Studio: agent control plane inside a box. |
| `desktop-ghosty` | agent | Linux desktop with Ghosty (noVNC). |
| `computer-ghosty` | agent | Computer-use with XFCE desktop + public noVNC. |
| `computer-ghosty-gemini` | agent | Computer-use on Gemini. |
| `livekit-svc` | service | Video call room + HD recording (Studio). |
| `whisper-svc` | service | whisper STT; part of the voice box. |
| `kokoro-svc` | service | kokoro TTS; part of the voice box. |
| `voice-svc` | service | Voice (STT + TTS) for the fleet; service_start('voice'). |
| `render-svc` | service | Chromium for PDF/PNG/audits; service_start('render'). |
| `collab-svc` | service | GTeams collaborative editor (Yjs). |
| `hyperframes-svc` | service | HyperFrames video rendering. |
| `claude-worker` | internal | Fleet worker (Claude). Created by the platform. |
| `codex-worker` | internal | Fleet worker (Codex). Created by the platform. |
| `gemini-worker` | internal | Fleet worker (Gemini). Created by the platform. |
<!-- /generated -->

⚠️ Without `suspendOnIdle: true` the box is **destroyed** when `timeoutSeconds` (default 300 s)
expires. For anything you will talk to later, always send it.

```bash
SB=$(curl -s -X POST "$B/sandboxes" "${H[@]}" \
  -d '{"template":"node","timeoutSeconds":3600,"suspendOnIdle":true}' | jq -r .sandboxId)
until [ "$(curl -s "$B/sandboxes/$SB" "${H[@]}" | jq -r .status)" = running ]; do sleep 2; done
```

The box is created in `status: "starting"`; `exec`, `bg` and `files/*` on it answer
`409 { "error": "SandboxNotReady", "status": "starting" }` until it is `running` (~2-5 s).

### POST /sandboxes/{id}/exec
Body: `{ command, cwd?, timeoutSeconds?, env? }` → `{ stdout, stderr, exitCode }`. Synchronous,
60 s default, 600 s max. Do not put `nohup … &` here: the shell dies with the response. The cwd
is `/` unless you pass `cwd` (persistent volumes like `/data` are not the default). On
`eve-nitro`: `pnpm add … --allow-build=cbor-extract` (pnpm 12 blocks build scripts) and
`eve build` prepares the session template, so it needs `env: { "EASYBITS_API_KEY": … }`.

```bash
curl -s -X POST "$B/sandboxes/$SB/exec" "${H[@]}" -d '{"command":"node -v && ls /data/work"}'
```

### Background: POST /sandboxes/{id}/bg · GET /sandboxes/{id}/bg[/{execId}] · DELETE /sandboxes/{id}/bg/{execId}
Body: `{ command, cwd?, env? }` → `{ execId }`. Poll the detail for `status`, `stdout`, `stderr`.
Write the command as `exec <program>` so your process replaces the shell. **Kill it when done**
(DELETE, or `POST …/bg/{execId}/kill`): it kills the whole process group.

### POST /sandboxes/{id}/run-code
Body: `{ code, lang?, timeoutSeconds? }` → `{ stdout, stderr, exitCode }`.

### Files inside the box: POST /sandboxes/{id}/files/{write|read|list|delete|move|mkdir}
`write`: `{ path, content, encoding?: "base64" }` → `{ ok, bytes }` (text by default; e.g.
`-d "$(jq -n --rawfile c agent.ts '{path:"/data/app/agent/agent.ts",content:$c}')"`) · `read`:
`{ path }` → `{ content }` · `list`: `{ path }`. Use absolute paths: relative ones resolve
against `/workspace` on `node`, and `exec` starts in `/`.

### Lifecycle: POST /sandboxes/{id}/{action}
All actions (the enum is derived from the server, see `openapi.yaml`):

<!-- generated:sandbox-actions -->
- `extend`
- `suspend`
- `resume`
- `idle`
- `bootstrap`
- `snapshot`
- `fork`
- `template-snapshot`
- `exec`
- `run-code`
- `run-cell`
- `kernel-restart`
- `logs`
- `runtime`
- `apply-patch`
- `expose`
- `expose-raw`
- `unexpose-raw`
- `ssh-enable`
- `ssh-disable`
- `ssh-ticket`
- `domain-add`
- `domain-remove`
- `domain-list`
- `domain-verify`
- `network-policy`
- `codex-connect`
- `codex-save`
<!-- /generated -->

- `idle`: `{ suspendOnIdle, idleTtlSeconds?, hardTtlSeconds? }` — change the idle policy of an
  EXISTING box: with `suspendOnIdle: true` the reaper suspends it when the TTL elapses instead of
  destroying it (resume ~1 s, state kept). Use it on boxes you created without `suspendOnIdle`.
- `expose`: `{ port }` → `{ url }` (public HTTPS, also serves WebSocket).
- `bootstrap`: `{ script, mode?: "async"|"blocking", timeoutSeconds? }` — runs on the host on
  every wake. Idempotent scripts only. Never put a credential in it.
- `fork`: copy-on-write clone → `{ sandboxId }` of the child.
- `template-snapshot`: `{ key, hash, name? }` — capture the ALREADY prepared box as a derived
  template (idempotent per `(key, hash)` → `reused: true`; ~0.5-1 s). Then `POST /sandboxes`
  `{ templateKey, templateHash, env }` boots with that bootstrap done (~0.6 s + ~2 s boot).
  `GET /template-snapshots?key=&hash=` → 404 `DerivedTemplateNotProvisioned` = prepare first;
  `DELETE /template-snapshots/{id}` (409 `DerivedTemplateInUse` while children live). Unused
  30 days → deleted; base template rebaked → create answers 409 `DerivedTemplateStale`.
- `network-policy`: `{ policy: "allow-all" | "deny-all" | { allow: { "api.github.com": [] } } }`
  — per-box egress, no wildcards; persisted with the box and re-applied on resume.
- `DELETE /sandboxes/{id}` destroys it.

## Web (billed in web queries; `402` = buy a pack at `/dash/packs?tab=web`)

### POST /web/search
Body: `{ query, engine?: "google"|"bing"|"yandex"|"duckduckgo", country?: "mx"|"us"|… }`
→ `{ query, engine, results: { organic: [{ title, link, description }], … } }`.

### POST /web/fetch
Body: `{ url, country?, asMarkdown?: true, onlyMainContent?: true }` → page content. Works on
sites that block bots. Use `asMarkdown: true` unless you need raw HTML. Check `truncated`: if true,
read the rest with `{ fetchId, offset: nextOffset }` (free, same copy, kept 24 h).

### POST /web/extract · GET /web/extract/{jobId}
Body: `{ input, source?, datasetId?, limit? }` → `{ jobId, status }`. Poll until `status: "done"`;
the result carries structured records (Maps, Mercado Libre, Amazon, Instagram…).
Any page with your own schema: `{ url, schema, prompt? }` → `200 { data }` right away (a model fills the
JSON Schema from the page; missing fields stay null, never invented; 1 query + 1 per ~4K model tokens).

### POST /web/crawl · GET /web/crawl/{jobId}
Body: `{ url, maxPages?, country? }`. Up to 20 pages answers right away; 21-2000 runs in the background
(`202 { jobId }`, ~24 pages/min, charged per page read). Poll `GET /web/crawl/{jobId}?cursor=N` for status
and pages in blocks, or subscribe a webhook to `web.crawl.completed`.

### POST /web/interact
Body: `{ url, actions?, screenshot? }` → visible text of the final page. Remote browser; actions in order:
`click {selector}`, `type {selector,text}`, `press {key}`, `select {selector,value}`, `scroll {y}`, `wait {ms|selector}`,
`goto {url}` (max 25). Stops at the failing one (`failedAt`, `error`). 5 queries per session.

### POST /web/monitor · GET /web/monitor · DELETE /web/monitor/{id}
Body: `{ url, everyMinutes? }` (15-10080, default 60). Checks the page's main content on that cadence and fires the
`web.page.changed` webhook with added/removed lines when it changes. 1 query per check.

### POST /web/map
Body: `{ url, search?, limit? }` → `{ urls, total, source, truncated }`. Every URL of a site from its
sitemap, without reading them. Map first, then fetch only the pages you need.

## Files (CDN)

### POST /files → PUT putUrl
Body: `{ fileName, contentType, size, access?: "public"|"private", region?: "LATAM"|"US"|"EU" }`
→ `{ file: { id, url, … }, putUrl }`. Then upload the raw bytes:

```bash
R=$(curl -s -X POST "$B/files" "${H[@]}" \
  -d '{"fileName":"reporte.pdf","contentType":"application/pdf","size":'$(stat -f%z reporte.pdf)',"access":"public"}')
curl -s -X PUT "$(echo "$R" | jq -r .putUrl)" -H "Content-Type: application/pdf" --data-binary @reporte.pdf
```
`file.url` is the CDN URL when `access: "public"`; private files use `readUrl` from
`GET /files/{id}` (presigned, 1 h). ⚠️ Updating a file's content gives it a **new key**: the CDN
caches the old URL.

### GET /files?limit=&cursor= · GET /files/{id} · PATCH /files/{id} · DELETE /files/{id} · POST /files/{id}/restore
Lists are `{ items, nextCursor?, hasMore }`. Delete is soft (7 days).

### Share links: POST /share-links `{ fileId, expiresIn? }` → `{ url }`.

## Databases (SQLite, one per client)

### POST /databases `{ name, description? }` → `{ id, name, namespace }`
Name: `[A-Za-z0-9_-]{1,64}`. Plan limits: Byte 3, Mega 10, Tera 20.

### POST /databases/{dbId}/query
- Query: `{ sql, args? }` → `{ cols, rows, affected_row_count, last_insert_rowid }`
- Batch: `{ statements: [{ sql, args? }] }` (max 20) → `{ results }`
- Import: `{ table, columns, rows, onConflict?: "ignore"|"replace" }` (max 10,000 rows) → `{ imported, total }`

```bash
curl -s -X POST "$B/databases/$DB/query" "${H[@]}" \
  -d '{"sql":"CREATE TABLE IF NOT EXISTS leads(id INTEGER PRIMARY KEY, email TEXT)"}'
```

### GET /databases · GET /databases/{dbId} · DELETE /databases/{dbId} (permanent)

## Hosting (by quote)

Machines are created by the EasyBits team or an agency and handed over to the user, who pays the
agreed price in `/dash/hosting`. Creating a machine (`POST /machines`, `launch` without
`sandboxId`) answers 403 `HostingByQuote` for regular accounts: send the user to
soporte@easybits.cloud and don't quote prices. Everything below works on machines they already
have (`GET /machines` lists theirs and the ones shared with them as staff, `shared: true`).

### POST /machines/launch — the one call
Body: `sandboxId` (the target machine) plus a source, `repo` (git URL, `branch?`, `repoToken?`
for private) **or** `archiveUrl` (`.tar.gz`/`.zip`); with no source it uses the code already in
the box. Options: `{ template?: "node", appDir?: "/app", buildCommand?, startCommand?,
port?: 3000, env?: { KEY: "value" }, secretNames?: [], dataPaths?: [], domain? }`.
→ `{ url, sandboxId, releaseId, domain?: { dns } }`.

```bash
curl -s -X POST "$B/machines/launch" "${H[@]}" \
  -d '{"sandboxId":"sb_…","repo":"https://github.com/user/app.git","port":3000,"startCommand":"node server.js"}'
```

Known traps: `npm start` with `node --env-file=.env` dies (no `.env` in the box) → pass config
via `env` and secrets; Express 5 rejects `app.all("*")` → `app.use(handler)`.

### Same machine, new code: POST /machines/launch `{ sandboxId, repo }` → new release, ~18 s.
### Private repo: clean `repo` URL + `repoToken` (a token inside the URL is rejected, 422 `RepoUrlHasCredentials`).
### POST /machines/{id}/push-deploy → `{ webhook: { url, secret } }` to paste in GitHub → Settings → Webhooks; every push to the machine's branch redeploys, a failed build rolls back to the previous release. DELETE turns it off.
### POST /machines/{id}/secrets `{ NAME: "value" }` · POST /machines/{id}/restart · GET /machines/{id}/logs
### GET /machines/{id}/releases · POST /machines/{id}/rollback `{ releaseId }` · GET /machines/{id}/backups
### DELETE /machines/{id} — owner only: releases the machine and destroys it. Destructive.

## Documents (HTML → PDF/PNG, published pages)

### POST /documents `{ name, sections?: [{ html }], theme?, customColors? }` → Document
### PATCH /documents/{id} · GET /documents/{id} · DELETE /documents/{id}
### POST /documents/{id}/deploy → `{ url, slug }` · GET /documents/{id}/pdf → PDF bytes
Write pages as `<section>` HTML with Tailwind classes; do not send a full `<!DOCTYPE>` page.
Invoices, quotes and reports are cheaper through the MCP tool `structured_doc` (templated).

## Account

### GET /account/usage → plan, storage, sandboxes, web queries.
### GET /account → user and plan.

## Errors

`400` invalid body (`issues[]` from zod) · `401` bad key · `402` no balance/quota (`buy` URL
in body) · `403` scope (key lacks WRITE/DELETE) · `404` unknown id or not yours · `409` state
conflict · `429` rate limit (`Retry-After`) · `502` upstream provider · `503` service not
configured. Lists never 404 on empty: they return `{ items: [] }`.
