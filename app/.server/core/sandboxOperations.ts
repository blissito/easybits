import { createHmac } from "node:crypto";
import { randomBytes } from "node:crypto";
import { promises as dns } from "node:dns";
import { db } from "../db";
import type { AuthContext } from "../apiAuth";
import { requireScope } from "../apiAuth";
import { getSecretValue, createSecret } from "./secretOperations";
import { encryptSecret, decryptSecret } from "../crypto";
import { createApiKey } from "../iam";
import { can, delegatedAccountIds, SCOPES } from "../delegation";
import { isAdminUser } from "../getters";
import { revokeSandboxKeys } from "../compute/gateway";
import { LLM_RETIRED_MESSAGE } from "../llmRetired";
import type { SandboxTemplate } from "../sandbox/schemas";
import { PLANS, getUserPlan } from "../../lib/plans";
import type { SandboxSessionKind } from "./sandboxSessions";
import {
  openSandboxSession,
  markSandboxSuspended,
  markSandboxResumed,
  closeSandboxSession,
} from "./sandboxSessions";

const HOST_URL = process.env.SANDBOX_HOST_URL || "";
const HOST_TOKEN = process.env.SANDBOX_HOST_TOKEN || "";
// Break-glass operator token: lets deliberate platform flows (releasePermanent,
// billing rollback) destroy/suspend a Protected box. NEVER exposed to agents or
// user API keys — the MCP-reachable destroy path omits it, so a leaked WRITE key
// or runaway agent cannot kill a paying client's permanent VM. Server env only.
const OPERATOR_TOKEN = process.env.SANDBOX_HOST_OPERATOR_TOKEN || "";
// Default cuando el caller no pasa timeoutSeconds. 30 min: cómodo para una
// sesión interactiva por MCP/SDK sin morir a media tarea; sigue auto-limpiando
// cajas olvidadas. Quien quiera más extiende hasta su ventana de plan (Tera 24h).
const DEFAULT_TIMEOUT_S = 1800;

// Templates de EJECUCIÓN DE CÓDIGO donde eb.compute auto-inyecta una
// ComputeKey (OPENAI_API_KEY) — el código del usuario llama al LLM managed
// sin su propia key. Excluye chat runtimes (chat-openai/ghostyclaw/openclaw)
// que tienen su propia auth de provider. Las cajas base (python/ubuntu/etc)
// van por createSandbox (raw) — wiring pendiente, ver memoria.
// Retirado el 14-dic-2026 (fin de la inferencia de EasyBits): ya no se inyecta nada.
const COMPUTE_AUTOINJECT_TEMPLATES = new Set<SandboxTemplate>([]);

// Templates que sirven un escritorio noVNC en :6080. createAgent auto-expone ese
// puerto al terminar el bring-up y guarda la URL pública en Agent.desktopUrl, así
// el panel de ghosty-studio (y cualquier cliente MCP/SDK) puede embeber el desktop.
const DESKTOP_TEMPLATES = new Set<SandboxTemplate>([
  "desktop-ghosty",
  "computer-ghosty",
  "computer-ghosty-gemini",
]);

// Templates que además sirven una terminal web (ttyd→tmux en :7681). createAgent
// expone ese puerto y guarda Agent.terminalUrl con la credencial basic-auth
// (operator:<embedToken>) inline — el shell NO queda abierto sólo por el subdominio.
const TERMINAL_TEMPLATES = new Set<SandboxTemplate>([
  "computer-ghosty",
  "computer-ghosty-gemini",
]);

// SandboxTemplate se deriva de SANDBOX_TEMPLATES en ../sandbox/schemas
// (fuente única). Se re-exporta para mantener compatibilidad con quien lo
// importa desde aquí (p.ej. routes/api/v2/agents.ts).
export type { SandboxTemplate };

export interface AgentSpec {
  port?: number;
  protocol?: "http" | "sse" | "ws" | "cli-stdin" | "acp";
  health_path?: string;
  health_command?: string;
  unit?: string;
  env_file?: string;
  message_path?: string;
}

export interface EnvSpec {
  name: string;
  label?: string;
  secret?: boolean;
  required?: boolean;
  default?: string;
}

export interface ConnectionMode {
  id: string;
  label: string;
}

export interface TemplateInfo {
  name: string;
  display?: string;
  description?: string;
  tier?: "chat-embed" | "coding-harness" | "autonomous" | "custom" | "base";
  image: string;
  memoryMb: number;
  vcpus: number;
  agent?: AgentSpec;
  requiredEnv?: EnvSpec[];
  connectionModes?: ConnectionMode[];
}

export interface SandboxRecord {
  sandboxId: string;
  /** Etiqueta humana del create. NO es única y NO es secreta. */
  name?: string;
  template: SandboxTemplate;
  status: "starting" | "running" | "suspended" | "stopped" | "error" | "lost";
  createdAt: string;
  expiresAt: string;
  ownerId: string;
  metadata?: Record<string, string>;
  // Cajas host-managed con sleep/wake (team boxes tipo ghosty-chat): el host
  // suspende al vencer expiresAt (idle) y DESTRUYE al vencer hardExpiresAt (cap
  // absoluto). Ambos vienen en el JSON del host; los usa el HUD para el reloj de
  // muerte de una caja dormida. Zero-time ("0001-…") = sin cap duro.
  suspendOnIdle?: boolean;
  hardExpiresAt?: string;
  /**
   * Operación larga en curso sobre la caja (en memoria del daemon; ausente si no hay).
   * Mientras dura, exec/suspend/destroy/snapshot/fork contestan 409 Busy → SandboxBusy.
   */
  activity?: "snapshotting" | "forking";
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated?: boolean;
}

export interface FileEntry {
  name: string;
  path: string;
  size: number;
  isDir: boolean;
  modifiedAt: string;
}

function ensureConfigured(): void {
  if (!HOST_URL || !HOST_TOKEN) {
    throw new Error(
      "Sandbox host not configured. Set SANDBOX_HOST_URL and SANDBOX_HOST_TOKEN env vars."
    );
  }
}

// openAgentMessageStream: open a streaming connection to the runtime via
// the sandbox-host proxy. Returns the raw ReadableStream — caller decides
// how to parse (chat-runtime simple SSE vs Goose ACP JSON-RPC).
//
// Two modes via overloads:
//   - Standard {content, sessionId} body → chat-runtime path "/message"
//   - Override with rawBody + path + headers → Goose "/acp" JSON-RPC, etc.
export interface AgentMessageStream {
  stream: ReadableStream<Uint8Array>;
  headers: Headers;
}

export async function openAgentMessageStream(
  sandboxId: string,
  ownerId: string,
  body: {
    content?: string;
    sessionId?: string;
    denikApiKey?: string;
    /** BYOK: credencial del MOTOR de este tenant para ESTE turno. Ver resolveEngineApiKey. */
    engineApiKey?: string;
    appendSystemPrompt?: string;
    // Per-turn EXTRA MCP servers (name→serverDef) for the worker to merge over
    // its baked builtins. Resolved per-group by fleetAgentOperations.resolveGroupMcpServers.
    mcpServers?: Record<string, unknown>;
    // Per-turn builtins to REMOVE (e.g. ["easybits"]) — the worker deletes these
    // from its merged MCP set. Resolved per-group by resolveDisabledBuiltins.
    disabledBuiltins?: string[];
    // Per-turn EasyBits tool group (?tools=) — per-number capabilities. The worker
    // applies it to its easybits MCP, overriding the spawn-env default.
    toolGroup?: string;
    // Per-turn env vars injected into the worker's shell (code-mode capabilities).
    // Consumed by the worker template; forwarded verbatim via rawBody.
    turnEnv?: Record<string, string>;
    port?: number;
    path?: string;
    rawBody?: unknown;
    headers?: Record<string, string>;
    method?: string;
  }
): Promise<AgentMessageStream> {
  ensureConfigured();
  const url = `${HOST_URL.replace(/\/$/, "")}/v1/sandbox/${sandboxId}/agent/message`;
  const payload: Record<string, unknown> = { port: body.port };
  if (body.path) payload.path = body.path;
  if (body.method) payload.method = body.method;
  if (body.headers) payload.headers = body.headers;
  if (body.rawBody !== undefined) {
    payload.rawBody = body.rawBody;
  } else if (body.denikApiKey || body.engineApiKey || body.appendSystemPrompt || body.mcpServers || body.disabledBuiltins?.length || body.toolGroup || body.turnEnv) {
    // ⚠️ El host (sandbox-host /v1/sandbox/:id/agent/message) SOLO reenvía
    // {content, sessionId} de los campos top-level — descarta cualquier extra.
    // Para que campos del worker (denikApiKey, appendSystemPrompt) lleguen al
    // microVM hay que mandarlos como `rawBody` (passthrough verbatim que el host
    // sí reenvía tal cual). Sin esto el worker nunca recibe la key → sin MCP denik.
    payload.rawBody = {
      content: body.content,
      ...(body.sessionId ? { sessionId: body.sessionId } : {}),
      ...(body.denikApiKey ? { denikApiKey: body.denikApiKey } : {}),
      ...(body.engineApiKey ? { engineApiKey: body.engineApiKey } : {}),
      ...(body.appendSystemPrompt ? { appendSystemPrompt: body.appendSystemPrompt } : {}),
      ...(body.mcpServers ? { mcpServers: body.mcpServers } : {}),
      ...(body.disabledBuiltins?.length ? { disabledBuiltins: body.disabledBuiltins } : {}),
      ...(body.toolGroup ? { toolGroup: body.toolGroup } : {}),
      ...(body.turnEnv && Object.keys(body.turnEnv).length ? { turnEnv: body.turnEnv } : {}),
    };
  } else {
    payload.content = body.content;
    // Claude CLI exige session IDs en formato UUID — pasaba "default" como
    // fallback rompía `claude --resume default`. Omitimos el campo cuando
    // no hay sessionId real para que el daemon (o el agent-runner) genere
    // un UUID fresh en lugar de heredar este literal.
    if (body.sessionId) payload.sessionId = body.sessionId;
  }
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${HOST_TOKEN}`,
      "Content-Type": "application/json",
      "X-Easybits-Owner": ownerId,
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `sandbox host POST agent/message → ${res.status}: ${text.slice(0, 500)}`
    );
  }
  return { stream: res.body, headers: res.headers };
}

// ─────────────── ACP (Agent Client Protocol) helpers ───────────────
//
// Goose serve exposes JSON-RPC 2.0 over SSE on /acp. These helpers do the
// minimal wire-protocol work we need: initialize handshake, session/new,
// session/prompt, and a TransformStream that converts ACP notifications
// to the simple {type:"chunk"|"done"|"error"} SSE events the embed widget
// already consumes for chat-runtime.

const ACP_HEADERS = { Accept: "application/json, text/event-stream" };

/**
 * EasyBits se identifica ante la caja con el token del agente, igual que ya hacen las ramas
 * ghostyclaw/openclaw con el embedToken. Hasta ahora la rama ACP no mandaba NADA y sólo
 * entraba porque el gate de la caja está exento para el gateway del bridge — o sea, por
 * POSICIÓN DE RED. Esa exención pasa a ser defensa en profundidad; la puerta es esto.
 * Sin token (cajas viejas, cuyo gate está abierto por no tener credencial) no se manda nada.
 */
function acpAuthHeaders(token?: string | null): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * El token de una caja ACP ya creada. Normalmente ES el embedToken (createAgent lo iguala
 * cuando el caller no trae uno), así que sólo se descifra el `spawnEnv` para el caso en que
 * el dueño puso el suyo. Devuelve null en cajas viejas sin credencial: su gate está abierto
 * y mandar un Bearer que no espera nadie no aporta nada.
 */
async function acpTokenForAgent(agent: {
  agentId: string;
  embedToken: string;
}): Promise<string | null> {
  try {
    const row = await db.agent.findUnique({
      where: { id: agent.agentId },
      select: { spawnEnv: true },
    });
    if (row?.spawnEnv) {
      const env = JSON.parse(decryptSecret(row.spawnEnv)) as Record<string, string>;
      if (env.ACP_AGENT_TOKEN) return env.ACP_AGENT_TOKEN;
      // spawnEnv SIN token = caja nacida antes de que se garantizara: gate abierto, no
      // mandamos nada. Devolver el embedToken aquí sería inventarle una credencial que la
      // caja no conoce.
      return null;
    }
  } catch (e) {
    console.error(`acp token lookup failed for agent ${agent.agentId}:`, e);
  }
  return null;
}

function parseSSEDataLines(chunk: string): unknown[] {
  // Returns array of parsed JSON values from "data: ..." lines in chunk.
  //
  // También acepta una línea que sea JSON a secas. El front de goose/ghosty-lite contesta
  // `initialize` (y cualquier RPC que no sea prompt) como `application/json` plano —
  // Streamable HTTP lo permite— y sólo abre SSE para el resto. Leer únicamente `data:`
  // dejaba el handshake en "stream closed without matching result" y el agente en error
  // (visto el 2026-09-02 con ghosty-lite: la caja contestaba bien, EasyBits no la leía).
  const out: unknown[] = [];
  for (const line of chunk.split("\n")) {
    const raw = line.startsWith("data: ")
      ? line.slice(6)
      : line.trimStart().startsWith("{")
        ? line
        : null;
    if (raw === null) continue;
    try {
      out.push(JSON.parse(raw));
    } catch {
      // ignore non-JSON
    }
  }
  return out;
}

// Reads the response from an ACP JSON-RPC POST and returns the FIRST
// `result` payload matching `id`. Used for synchronous handshake calls
// (initialize, session/new) where we don't care about streaming.
async function readAcpRpcResult(
  stream: ReadableStream<Uint8Array>,
  id: number
): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n\n")) !== -1) {
      const event = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 2);
      for (const evt of parseSSEDataLines(event) as Array<{
        id?: number;
        result?: unknown;
        error?: { code: number; message: string };
      }>) {
        if (evt.id === id && (evt.result !== undefined || evt.error !== undefined)) {
          await reader.cancel();
          return { result: evt.result, error: evt.error };
        }
      }
    }
  }
  // Cuerpo `application/json` plano (initialize por el front de goose/ghosty-lite): no
  // trae el "\n\n" que separa eventos SSE, así que llega entero aquí al cerrarse.
  for (const evt of parseSSEDataLines(buffer) as Array<{
    id?: number;
    result?: unknown;
    error?: { code: number; message: string };
  }>) {
    if (evt.id === id && (evt.result !== undefined || evt.error !== undefined)) {
      return { result: evt.result, error: evt.error };
    }
  }
  return { error: { code: -1, message: "stream closed without matching result" } };
}

/**
 * Un MCP server declarado por el dueño al crear un agente ACP. Es la forma del
 * protocolo (`session/new.params.mcpServers`), no la de Claude Code: es un ARRAY y
 * `env`/`headers` van como lista de `{name,value}`. Se acepta también la forma
 * cómoda (objeto `{K: "v"}`) y se normaliza aquí, que es lo que la gente escribe.
 */
export type AcpMcpServer =
  | { name: string; command: string; args?: string[]; env?: Array<{ name: string; value: string }> }
  | { type: "http" | "sse"; name: string; url: string; headers?: Array<{ name: string; value: string }> };

const MCP_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

function toNameValueList(
  raw: unknown,
  where: string
): Array<{ name: string; value: string }> | undefined {
  if (raw == null) return undefined;
  if (Array.isArray(raw)) {
    return raw.map((e, i) => {
      const o = e as Record<string, unknown>;
      if (!o || typeof o.name !== "string" || typeof o.value !== "string") {
        throw new Error(`${where}[${i}] debe ser {name, value} con strings`);
      }
      return { name: o.name, value: o.value };
    });
  }
  if (typeof raw === "object") {
    return Object.entries(raw as Record<string, unknown>).map(([name, value]) => ({
      name,
      value: String(value),
    }));
  }
  throw new Error(`${where} debe ser un objeto {NOMBRE: "valor"} o una lista {name,value}`);
}

/**
 * Valida y normaliza lo que llega del caller. Lanza con un mensaje que se pueda leer
 * en una terminal: esto lo escribe una persona a mano en un curl, no un SDK.
 */
export function normalizeAcpMcpServers(raw: unknown): AcpMcpServer[] {
  if (!Array.isArray(raw)) throw new Error("mcpServers debe ser un array");
  if (raw.length > 20) throw new Error("mcpServers: máximo 20 por agente");
  return raw.map((entry, i) => {
    const o = entry as Record<string, unknown>;
    if (!o || typeof o !== "object") throw new Error(`mcpServers[${i}] debe ser un objeto`);
    const name = o.name;
    if (typeof name !== "string" || !MCP_NAME_RE.test(name)) {
      throw new Error(`mcpServers[${i}].name requerido ([a-zA-Z0-9_-], máx 64)`);
    }
    const type = o.type;
    if (type === "http" || type === "sse") {
      if (typeof o.url !== "string" || !/^https?:\/\//.test(o.url)) {
        throw new Error(`mcpServers[${i}].url debe ser http(s) para type "${type}"`);
      }
      const headers = toNameValueList(o.headers, `mcpServers[${i}].headers`);
      return { type, name, url: o.url, ...(headers ? { headers } : {}) };
    }
    if (type !== undefined && type !== "stdio") {
      throw new Error(`mcpServers[${i}].type debe ser "stdio", "http" o "sse"`);
    }
    if (typeof o.command !== "string" || !o.command) {
      throw new Error(`mcpServers[${i}].command requerido (stdio)`);
    }
    if (o.args !== undefined && (!Array.isArray(o.args) || o.args.some((a) => typeof a !== "string"))) {
      throw new Error(`mcpServers[${i}].args debe ser un array de strings`);
    }
    const env = toNameValueList(o.env, `mcpServers[${i}].env`);
    return {
      name,
      command: o.command,
      ...(o.args ? { args: o.args as string[] } : {}),
      ...(env ? { env } : {}),
    };
  });
}

/**
 * Resuelve `$secret:NOMBRE` en `env`/`headers` contra el vault del DUEÑO, justo antes
 * del handshake. Se guarda la forma con la referencia, no el valor: así rotar el secreto
 * basta para que el próximo bring-up lo tome, y la fila no guarda la credencial dos veces.
 */
export async function expandAcpMcpSecrets(
  servers: AcpMcpServer[],
  ownerId: string
): Promise<AcpMcpServer[]> {
  const cache = new Map<string, string>();
  // A diferencia del `$secret:` canónico (que exige ser TODO el valor), aquí la
  // referencia se interpola DENTRO del string: un header de MCP casi siempre es
  // `Bearer <llave>`, y con el patrón anclado el valor salía sin el `Bearer` — un 401
  // que parece del servidor remoto. Un valor que es sólo la referencia sigue igual.
  const REF_INLINE = /\$secret:([A-Z_][A-Z0-9_]*)/g;
  const resolve = async (list: Array<{ name: string; value: string }>, where: string) => {
    for (const e of list) {
      for (const m of e.value.matchAll(REF_INLINE)) {
        const secretName = m[1];
        if (cache.has(secretName)) continue;
        const v = await getSecretValue(ownerId, secretName).catch(() => null);
        if (v == null) {
          throw new Error(
            `${where}.${e.name} apunta a $secret:${secretName}, que no existe en el vault. Cárgalo con \`secret_set\` o en /dash/developer/secrets.`
          );
        }
        cache.set(secretName, v);
      }
    }
    return list.map((e) => ({
      name: e.name,
      value: e.value.replace(REF_INLINE, (_, n: string) => cache.get(n)!),
    }));
  };
  const out: AcpMcpServer[] = [];
  for (const s of servers) {
    if ("url" in s) {
      out.push(s.headers ? { ...s, headers: await resolve(s.headers, `mcpServers.${s.name}.headers`) } : s);
    } else {
      out.push(s.env ? { ...s, env: await resolve(s.env, `mcpServers.${s.name}.env`) } : s);
    }
  }
  return out;
}

// runAcpHandshake: initialize + session/new. Returns both:
//   - acpTransportSessionId: header from initialize, must be sent on every
//     subsequent ACP call (Goose serve enforces this).
//   - acpSessionId: returned from session/new, identifies the agent session.
// Called eager during startAgent so the first user message has zero
// handshake overhead.
export async function runAcpHandshake(
  sandboxId: string,
  ownerId: string,
  port: number,
  messagePath: string,
  /** Credencial con la que EasyBits se identifica ante la caja (ver acpAuthHeaders). */
  authToken?: string,
  /** MCP servers del dueño, ya con los `$secret:` resueltos. */
  mcpServers: AcpMcpServer[] = []
): Promise<{ acpTransportSessionId: string; acpSessionId: string }> {
  const auth = acpAuthHeaders(authToken);
  // 1. initialize
  const init = await openAgentMessageStream(sandboxId, ownerId, {
    port,
    path: messagePath,
    headers: { ...ACP_HEADERS, ...auth },
    rawBody: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: 1, clientCapabilities: {} },
    },
  });
  const acpTransportSessionId = init.headers.get("acp-session-id") ?? "";
  if (!acpTransportSessionId) {
    throw new Error("ACP initialize: server did not return Acp-Session-Id header");
  }
  const initRes = await readAcpRpcResult(init.stream, 1);
  if (initRes.error) {
    throw new Error(`ACP initialize failed: ${initRes.error.message}`);
  }

  // 2. session/new — must carry Acp-Session-Id from initialize.
  const sess = await openAgentMessageStream(sandboxId, ownerId, {
    port,
    path: messagePath,
    headers: { ...ACP_HEADERS, ...auth, "Acp-Session-Id": acpTransportSessionId },
    rawBody: {
      jsonrpc: "2.0",
      id: 2,
      method: "session/new",
      params: { cwd: "/", mcpServers },
    },
  });
  const sessRes = await readAcpRpcResult(sess.stream, 2);
  if (sessRes.error) {
    throw new Error(`ACP session/new failed: ${sessRes.error.message}`);
  }
  const acpSessionId = (sessRes.result as { sessionId?: string })?.sessionId;
  if (!acpSessionId) {
    throw new Error("ACP session/new returned no sessionId");
  }
  return { acpTransportSessionId, acpSessionId };
}

/** `usage` del PromptResponse de ACP (camelCase, feature unstable_end_turn_token_usage). */
type AcpUsage = {
  totalTokens?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number | null;
  cachedWriteTokens?: number | null;
};

export interface AgentTurnUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
}

/**
 * El agente SÍ reporta el consumo del turno; antes lo tirábamos aquí (sólo se miraba
 * `agent_message_chunk` y el `done` ignoraba `result`). Ojo: son totales de la SESIÓN,
 * no del turno — el nombre del campo en ACP engaña.
 */
function normalizeAcpUsage(u: AcpUsage | undefined): AgentTurnUsage | null {
  if (!u) return null;
  const input = Number(u.inputTokens ?? 0);
  const output = Number(u.outputTokens ?? 0);
  const total = Number(u.totalTokens ?? input + output);
  if (!Number.isFinite(total) || total <= 0) return null;
  return {
    inputTokens: Number.isFinite(input) ? input : 0,
    outputTokens: Number.isFinite(output) ? output : 0,
    totalTokens: total,
    ...(u.cachedReadTokens ? { cachedReadTokens: Number(u.cachedReadTokens) } : {}),
    ...(u.cachedWriteTokens ? { cachedWriteTokens: Number(u.cachedWriteTokens) } : {}),
  };
}

// transformAcpStream: takes an ACP SSE stream of JSON-RPC notifications
// and emits the simple {type:"chunk"|"done"|"error"} SSE format that the
// embed widget already understands. The widget stays protocol-agnostic.
// Exportada SÓLO para test/acpStream.test.ts: es puro transformador de strings y es donde
// se perdía el `usage` que el agente sí reporta.
export function transformAcpStream(
  upstream: ReadableStream<Uint8Array>,
  promptId: number
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";

  function emit(controller: ReadableStreamDefaultController, evt: unknown) {
    controller.enqueue(encoder.encode(`data: ${JSON.stringify(evt)}\n\n`));
  }

  function handleEvent(
    controller: ReadableStreamDefaultController,
    raw: string
  ) {
    type AcpContent = { text?: string } | Array<{ text?: string }>;
    for (const evt of parseSSEDataLines(raw) as Array<{
      method?: string;
      params?: { update?: { sessionUpdate?: string; content?: AcpContent } };
      id?: number;
      result?: { stopReason?: string; usage?: AcpUsage };
      error?: { message: string };
    }>) {
      // ACP notification with content chunks. Goose emits `content` as a
      // singular object {type:"text", text:"..."} but the spec also allows
      // an array — handle both.
      if (evt.method === "session/update") {
        const upd = evt.params?.update;
        if (upd?.sessionUpdate === "agent_message_chunk" && upd.content) {
          const arr = Array.isArray(upd.content) ? upd.content : [upd.content];
          const text = arr.map((c) => c.text ?? "").join("");
          if (text) emit(controller, { type: "chunk", value: text });
        }
        continue;
      }
      // Final response to the original prompt id → done
      if (evt.id === promptId) {
        if (evt.error) {
          emit(controller, { type: "error", message: evt.error.message });
        } else {
          // El PromptResponse trae el consumo del turno (feature ACP
          // `unstable_end_turn_token_usage`; camelCase). Se emite ANTES del done, como
          // evento propio, para no cambiar la forma de `done` que ya lee el widget.
          const usage = normalizeAcpUsage(evt.result?.usage);
          if (usage) emit(controller, { type: "usage", ...usage });
          emit(controller, { type: "done", stopReason: evt.result?.stopReason });
        }
      }
    }
  }

  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n\n")) !== -1) {
            const event = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 2);
            handleEvent(controller, event);
          }
        }
      } catch (e) {
        emit(controller, {
          type: "error",
          message: e instanceof Error ? e.message : String(e),
        });
      } finally {
        controller.close();
      }
    },
  });
}

// Un status !ok del host, con el status y el cuerpo a la mano. El mensaje
// conserva el formato de siempre: hay callers que lo leen con regex.
/** El host no contestó a tiempo. La operación puede seguir corriendo allá. */
export class SandboxHostTimeoutError extends Error {
  constructor(
    public method: string,
    public path: string,
    public timeoutMs: number
  ) {
    super(`sandbox host ${method} ${path} → timeout after ${timeoutMs}ms`);
    this.name = "SandboxHostTimeoutError";
  }
}

export class SandboxHostError extends Error {
  constructor(
    method: string,
    path: string,
    public status: number,
    public body: string
  ) {
    super(`sandbox host ${method} ${path} → ${status}: ${body.slice(0, 500)}`);
    this.name = "SandboxHostError";
  }
}

// Para las rutas REST: un 4xx del host se reenvía tal cual al cliente
// (404 "sandbox not found", 400 "extend would not move expiresAt forward")
// en vez de morir como 500 "Unexpected Server Error". Los 5xx sí son nuestros.
//
// El host envuelve los errores del agente DENTRO de la VM como 502 con el
// status real en el texto (`agent /files/read → 404: {"error":"open …: no such
// file"}`). Un archivo que no existe debe llegar al cliente como 404, no como
// 500 "Unexpected Server Error": el SDK y los adaptadores (eve) devuelven `null`
// solo ante 404 y reintentan/abortan ante 5xx.
export function hostErrorResponse(e: unknown): Response | null {
  // Timeout contra el host: la operación puede seguir allá (p. ej. un snapshot grande
  // mantiene la caja ocupada varios minutos). 504 con la pista, nunca un 500 pelón.
  if (e instanceof SandboxHostTimeoutError) {
    return Response.json(
      {
        error: "SandboxHostTimeout",
        message: `El host no respondió en ${Math.round(e.timeoutMs / 1000)} s (${e.method} ${e.path.replace(/^\/v1/, "")}). La operación puede seguir en curso: consulta GET /sandboxes/:id y reintenta en unos minutos.`,
      },
      { status: 504 }
    );
  }
  if (!(e instanceof SandboxHostError)) return null;
  let status = e.status;
  let raw = e.body;
  // El daemon contesta 409 {"error":"Busy"} al instante mientras corre un snapshot/fork
  // (antes se colgaba minutos). Se nombra como el resto de errores de caja; los demás
  // 409 del host siguen pasando tal cual.
  if (status === 409) {
    try {
      const j = JSON.parse(raw);
      if (j?.error === "Busy") {
        return Response.json(
          {
            error: "SandboxBusy",
            message:
              typeof j.message === "string" && j.message
                ? j.message
                : "The sandbox is busy with a snapshot or fork; retry in a few minutes.",
          },
          { status: 409 }
        );
      }
    } catch {}
  }
  // Caja recién creada (o dormida) sobre la que ya se pide exec/bg/files: el
  // host responde 503 "sandbox not running yet (status=starting)". No es un
  // fallo nuestro sino un estado transitorio del cliente → 409 con el status
  // para que el llamador espere `status=running` en vez de reintentar a ciegas.
  if (status === 503) {
    const m = /sandbox not running(?: yet)?(?: \(status=(\w+)\))?/.exec(parseHostMessage(raw));
    if (m) {
      const st = m[1] ?? "starting";
      return Response.json(
        {
          error: "SandboxNotReady",
          status: st,
          message: `La caja está en status=${st}; espera a status=running (GET /sandboxes/:id) antes de exec/bg/files.`,
        },
        { status: 409 }
      );
    }
  }
  if (status === 502) {
    const msg = parseHostMessage(raw);
    const m = /agent \S+ → (\d{3}): ([\s\S]*)$/.exec(msg);
    if (m) {
      status = Number(m[1]);
      raw = m[2].trim();
    } else if (/dial tcp|no route to host|connection refused|connection reset|EOF/i.test(msg)) {
      // El host no alcanza al agente DENTRO de la caja: VM pausada (snapshot en curso),
      // reiniciando o colgada. No es un fallo de la API: 409 con qué hacer.
      return Response.json(
        {
          error: "SandboxUnreachable",
          message:
            "La caja no responde por dentro (puede estar a mitad de un snapshot, reiniciando o colgada). Espera un poco y reintenta; si sigue, destrúyela.",
          detail: msg.slice(0, 300),
        },
        { status: 409 }
      );
    }
  }
  if (status >= 500) {
    // Cualquier otro 5xx del host: se reporta como 502 con su mensaje, para que el
    // cliente vea QUÉ pasó en lugar de "Unexpected Server Error".
    return Response.json(
      { error: "SandboxHostError", status, message: parseHostMessage(raw).slice(0, 500) || `sandbox host → ${status}` },
      { status: 502 }
    );
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = { error: raw || `sandbox host → ${status}` };
  }
  return Response.json(body, { status });
}

/** Envuelve un loader/action de recurso para que un 4xx del host o del agente salga con su status. */
export function withHostErrors<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R | Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      return hostErrorResponse(e) ?? Promise.reject(e);
    }
  };
}

// `{"error":"agent /files/read → 404: …"}` → el texto interior; si no es JSON, tal cual.
function parseHostMessage(raw: string): string {
  try {
    const j = JSON.parse(raw);
    if (j && typeof j.error === "string") return j.error;
  } catch {}
  return raw;
}

export async function callHost<T>(
  method: "GET" | "POST" | "PUT" | "DELETE" | "PATCH",
  path: string,
  body?: unknown,
  ownerId?: string,
  timeoutMs = 120_000,
  asOperator = false
): Promise<T> {
  ensureConfigured();
  const url = `${HOST_URL.replace(/\/$/, "")}${path}`;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${HOST_TOKEN}`,
    "Content-Type": "application/json",
  };
  if (ownerId) headers["X-Easybits-Owner"] = ownerId;
  // Operator break-glass: only deliberate platform flows pass asOperator. The
  // header is the sole way to destroy/suspend a Protected box on the host.
  if (asOperator && OPERATOR_TOKEN) headers["X-Operator-Token"] = OPERATOR_TOKEN;

  // Solo GET es idempotente → reintentar ante red/5xx. POST/DELETE no se
  // reintentan para evitar doble-spawn de VMs o doble-destroy.
  const maxAttempts = method === "GET" ? 3 : 1;
  let lastErr: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        // Reintenta solo en 502/503/504 (host transitoriamente caído).
        if (
          attempt < maxAttempts &&
          (res.status === 502 || res.status === 503 || res.status === 504)
        ) {
          lastErr = new Error(
            `sandbox host ${method} ${path} → ${res.status}`
          );
          await new Promise((r) => setTimeout(r, attempt === 1 ? 300 : 900));
          continue;
        }
        throw new SandboxHostError(method, path, res.status, text);
      }
      return (await res.json()) as T;
    } catch (e) {
      const isTimeout = e instanceof Error && e.name === "TimeoutError";
      const wrapped = isTimeout ? new SandboxHostTimeoutError(method, path, timeoutMs) : e;
      // Reintenta errores de red/timeout solo en GET.
      if (attempt < maxAttempts && (isTimeout || e instanceof TypeError)) {
        lastErr = wrapped;
        await new Promise((r) => setTimeout(r, attempt === 1 ? 300 : 900));
        continue;
      }
      throw wrapped;
    }
  }
  throw lastErr;
}

// Resolve the OWNER id to send to the host for a box-addressed op, AND authorize
// the caller in one shot (micro-IAM, see ../delegation):
//   - no db.sandbox row → ephemeral box → owner is the caller (today's behavior);
//   - caller IS the owner → owner;
//   - caller has a "machines" delegation over the owner's account → owner;
//   - otherwise → 404 (not yours, not delegated → never reaches the host).
// The host is owner-scoped (X-Easybits-Owner), so a delegate MUST send the
// owner's id or the box is invisible — this is the single place that decides it.
/**
 * ¿Esta caja cuenta contra `concurrentSandboxes`? Sólo las activas que NO son
 * máquinas de hosting. Una máquina vendida (`metadata.eb_tier`, sólo la escriben
 * createPermanent/make_permanent) se cobra aparte, siempre está encendida y no
 * es una caja de agente: contarla dejaba a quien desplegaba su app con una caja
 * menos para sus agentes (un Mega con su micro quedaba en 1 de 2).
 */
export function countsAsAgentBox(s: Pick<SandboxRecord, "status" | "metadata">): boolean {
  return (s.status === "running" || s.status === "starting") && !s.metadata?.eb_tier && !s.metadata?.eb_work;
}

/**
 * ¿Esta caja ocupa un lugar del plan aunque esté dormida? Las persistentes (agentes ACP,
 * templates de marca) viven hasta 30 días y despiertan solas por su dominio, sin pasar por
 * aquí: lo que se limita es cuántas EXISTEN, no cuántas están despiertas. Las máquinas de
 * hosting (`eb_tier`) se cobran aparte y no cuentan.
 */
// `eb_work`: caja de trabajo de una web app sin publicar (createWorkBox); tiene su propio
// cupo por plan y no le quita lugar a los agentes.
export function countsAgainstPlan(s: Pick<SandboxRecord, "status" | "metadata">): boolean {
  return (s.status === "running" || s.status === "starting" || s.status === "suspended") && !s.metadata?.eb_tier && !s.metadata?.eb_work;
}

/**
 * Cupo de cajas persistentes por plan (`concurrentSandboxes` + reservas): Byte 1, Mega 2,
 * Tera 5. Antes lo persistente se saltaba el cupo entero y una cuenta gratis podía levantar
 * agentes ACP de 2 GB sin límite (auditoría del 12-oct-2026). `replacing` = la caja que se
 * está recreando (revive): no se cuenta. Admin y `courtesyHosting` sin tope. fail-open si el
 * host no contesta, igual que el cupo de efímeras.
 */
export async function assertAccountBoxBudget(
  ctx: AuthContext,
  opts: { replacing?: string } = {}
): Promise<void> {
  if (isAdminUser(ctx.user) || (ctx.user as { courtesyHosting?: boolean }).courtesyHosting) return;
  // callHost directo: listSandboxes exige READ y un ctx de sólo WRITE haría fail-open callado.
  const list = await callHost<SandboxRecord[]>("GET", `/v1/sandbox?owner=${ctx.user.id}`, undefined, ctx.user.id).catch(
    () => null
  );
  if (!Array.isArray(list)) return;
  const taken = list.filter((s) => s.sandboxId !== opts.replacing && countsAgainstPlan(s));
  const planKey = getUserPlan(ctx.user);
  const { getReservedCapacity } = await import("./sandboxReservations");
  const reserved = await getReservedCapacity(ctx.user.id).catch(() => ({ machines: 0, agents: 0 }));
  const max = PLANS[planKey].concurrentSandboxes + reserved.machines;
  if (taken.length < max) return;
  const names = taken.map((s) => `«${s.name || s.sandboxId}»`).join(", ");
  const higher = (Object.keys(PLANS) as Array<keyof typeof PLANS>).filter(
    (k) => PLANS[k].concurrentSandboxes > PLANS[planKey].concurrentSandboxes
  );
  const upgrade = higher.map((k) => `${PLANS[k].name}: ${PLANS[k].concurrentSandboxes}`).join(" · ");
  const message =
    `Tu plan ${PLANS[planKey].name} incluye ${max} ${max === 1 ? "agente" : "agentes"} y ya tienes ${names}. ` +
    (upgrade ? `Borra uno para crear otro, o sube de plan (${upgrade}).` : `Borra uno para crear otro.`);
  throw new Response(
    JSON.stringify({
      error: "AgentLimitReached",
      message,
      max,
      existing: taken.map((s) => ({ sandboxId: s.sandboxId, name: s.name ?? null })),
      upgradeUrl: "https://www.easybits.cloud/planes",
    }),
    { status: 403, headers: { "content-type": "application/json" } }
  );
}

export async function effectiveOwnerId(
  ctx: AuthContext,
  sandboxId: string,
  opts: { supportRead?: boolean } = {}
): Promise<string> {
  // Unified surface: a box is owned via db.sandbox (permanent machine) OR
  // db.agent (autonomous agent). Resolve the owner from whichever tracks it, so
  // delegation works the same whether the box is a machine or an agent.
  let ownerId = (
    await db.sandbox.findUnique({ where: { sandboxId }, select: { ownerId: true } })
  )?.ownerId;
  if (!ownerId) {
    ownerId = (
      await db.agent.findFirst({ where: { sandboxId }, select: { ownerId: true } })
    )?.ownerId;
  }
  if (!ownerId) return ctx.user.id; // not tracked → ephemeral, caller owns it
  if (ownerId === ctx.user.id) return ownerId; // owner
  if (await can(ctx, ownerId, SCOPES.MACHINES)) return ownerId; // delegated
  // Soporte: un admin puede LEER (get, files ls/read) la caja de otra cuenta para
  // auditar. Nunca escribir ni ejecutar. Queda en el log con quién, qué caja y de quién.
  if (opts.supportRead && isAdminUser(ctx.user)) {
    console.warn(`[support-read] ${ctx.user.email} → ${sandboxId} (owner ${ownerId})`);
    return ownerId;
  }
  throw new Response(
    JSON.stringify({ error: "SandboxNotFound", message: "Sandbox no encontrado." }),
    { status: 404, headers: { "content-type": "application/json" } }
  );
}


// Clase de tamaño → recursos crudos que entiende el host. "s" = default del
// template (no enviamos overrides). El host clampa por seguridad (1-8 vCPU,
// ≤8192 MB, ≤24576 MB disco). diskMb adjunta un volumen ext4 en /app.
const SIZE_RESOURCES: Record<
  "s" | "m" | "l" | "xl",
  { vcpus?: number; memoryMb?: number; diskMb?: number }
> = {
  s: {},
  m: { vcpus: 2, memoryMb: 2048, diskMb: 4096 },
  l: { vcpus: 4, memoryMb: 4096, diskMb: 12288 },
  xl: { vcpus: 8, memoryMb: 8192, diskMb: 24576 },
};
const SIZE_ORDER = ["s", "m", "l", "xl"] as const;

export async function createSandbox(
  ctx: AuthContext,
  params: {
    template?: SandboxTemplate;
    timeoutSeconds?: number;
    name?: string;
    metadata?: Record<string, string>;
    persistent?: boolean;
    size?: "s" | "m" | "l" | "xl";
    // Sleep/wake: suspender al idle (snapshot) en vez de destruir; destruir a
    // hardTtlSeconds. Reenviados verbatim al host (/v1/sandbox).
    suspendOnIdle?: boolean;
    hardTtlSeconds?: number;
    // Explicit resource override (wins over `size`/template default). Used by the
    // fleetAgent to size workers per channel (e.g. 512MB tiny VMs). Firecracker sets RAM
    // at boot — not hot-resizable; to "grow" you spawn a bigger/another VM.
    memoryMb?: number;
    vcpus?: number;
    env?: Record<string, string>;
    // Plantilla derivada (template-snapshot): nacer con el bootstrap ya hecho. Por
    // id (`derivedTemplate`) o por clave de contenido (`templateKey`+`templateHash`).
    // Con esto `template` es opcional (el host toma el base del derivado).
    derivedTemplate?: string;
    templateKey?: string;
    templateHash?: string;
    // Nacer en frío aunque el host tenga dorado de la forma: la caja se va a capturar como
    // plantilla derivada y un clon del dorado no tiene el .cow que se copia (501).
    coldBoot?: boolean;
    // Clasificación para la telemetría de ciclo de vida (SandboxSession). NO se
    // reenvía al host: solo etiqueta el intervalo para poder desglosar el uso por
    // tipo de caja. Lo pone el caller porque el template no basta (claude-worker
    // es worker de flota Y agente embed standalone).
    kind?: SandboxSessionKind;
    /** Revive: la caja perdida que esta reemplaza no cuenta contra el cupo del plan. */
    budgetReplacing?: string;
  }
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  const plan = PLANS[getUserPlan(ctx.user)];
  // `python` (python:3.12-slim) no está horneada en ningún fierro (18-oct-2026: «template python
  // not found»); `code-interpreter` es la misma imagen con pip y sí existe en los dos.
  if (params.template === "python") params = { ...params, template: "code-interpreter" };

  // Derivado: resuelve el template base desde el catálogo (para gates/telemetría);
  // si el par no está en DB el host decide (404 DerivedTemplateNotProvisioned).
  const derived = resolveDerivedParams(params);
  if (derived && !params.template) {
    const row = await db.derivedTemplate
      .findFirst({ where: { ownerId: ctx.user.id, ...derived }, select: { template: true } })
      .catch(() => null);
    if (row) params = { ...params, template: row.template as SandboxTemplate };
  }
  if (!params.template && !derived) {
    throw new Response(
      JSON.stringify({ error: "TemplateRequired", message: "Indica `template`, o `derivedTemplate`, o `templateKey`+`templateHash`." }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }

  // Gate de tamaño por plan (aplica también a persistentes — una VM grande
  // cuesta independientemente del reaper). "s" siempre permitido.
  const size = params.size ?? "s";
  if (SIZE_ORDER.indexOf(size) > SIZE_ORDER.indexOf(plan.maxSandboxSize)) {
    throw new Response(
      JSON.stringify({
        error: "SandboxSizeExceeded",
        message: `Tu plan permite VMs hasta tamaño "${plan.maxSandboxSize}". Sube de plan para usar "${size}".`,
        requested: size,
        max: plan.maxSandboxSize,
      }),
      { status: 403, headers: { "content-type": "application/json" } }
    );
  }
  const resources = { ...SIZE_RESOURCES[size] };
  // eve-nitro: `eve build` (rolldown, rss ~1.9 GB) se OOM-mata con 2048 MB; medido
  // en prod 2026-09-17, con 4096 pasa. Piso por template, el caller aún puede subirlo.
  if (params.template === "eve-nitro" && (resources.memoryMb ?? 0) < 4096) resources.memoryMb = 4096;
  // Explicit override (fleetAgent worker sizing). Sent to the host, which honors
  // memoryMb/vcpus over the template default.
  if (params.memoryMb) resources.memoryMb = params.memoryMb;
  if (params.vcpus) resources.vcpus = params.vcpus;
  // Templates persistentes (agentes de marca) opt-in al flag persistent → el host
  // les salta el reaper. NO cuentan contra el cap anti-runaway ni contra el TTL por
  // plan, pero SÍ contra el cupo de cajas del plan (assertAccountBoxBudget, abajo).
  // `params.persistent` permite a un caller (p.ej. Ghosty Launch) pedir una VM
  // always-on para hostear una app web sobre un template genérico (node/bun/etc).
  const persistent =
    params.persistent === true ||
    params.template === "ghostyclaw" ||
    params.template === "ghosty-lite" ||
    params.template === "open-ghosty" ||
    params.template === "lang-ghosty" ||
    params.template === "rust-ghosty" ||
    params.template === "ghosty-gc" ||
    params.template === "cagent-ghosty";

  if (persistent && !params.metadata?.eb_tier) {
    await assertAccountBoxBudget(ctx, { replacing: params.budgetReplacing });
  }

  // Anti-runaway SOLO para efímeras: tope de cajas activas concurrentes por plan
  // (hace real el "N simultáneos" de plans.ts; corta loops de sandbox_create).
  // fail-open: si listSandboxes falla o no devuelve array, NO bloqueamos el spawn.
  if (!persistent) {
    const list = await listSandboxes(ctx).catch(() => [] as SandboxRecord[]);
    const active = (Array.isArray(list) ? list : []).filter(countsAsAgentBox).length;
    // Budget = plan.concurrentSandboxes + add-ons reservados. MISMO denominador
    // que el fleetAgent (spawnVm) y el HUD ("X/N sandboxes") — sin esto, comprar add-ons
    // no subía este límite (quedaba en 3 aunque el HUD dijera 5).
    const { getReservedCapacity } = await import("./sandboxReservations");
    const reserved = await getReservedCapacity(ctx.user.id).catch(() => ({ machines: 0, agents: 0 }));
    const sandboxBudget = plan.concurrentSandboxes + reserved.machines;
    if (active >= sandboxBudget) {
      throw new Response(
        JSON.stringify({
          error: "SandboxLimitReached",
          message: `Límite de ${sandboxBudget} cajas activas alcanzado. Suspende o borra una, o sube de plan.`,
          active,
          max: sandboxBudget,
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      );
    }
    if (params.timeoutSeconds && params.timeoutSeconds > plan.maxSandboxTtlSeconds) {
      throw new Response(
        JSON.stringify({
          error: "SandboxTtlExceeded",
          message: `Tu plan permite sesiones de hasta ${Math.round(plan.maxSandboxTtlSeconds / 3600)}h. Sube a Tera para sesiones de hasta 24h.`,
          requested: params.timeoutSeconds,
          max: plan.maxSandboxTtlSeconds,
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      );
    }
  }
  const timeout = Math.min(
    Math.max(params.timeoutSeconds ?? DEFAULT_TIMEOUT_S, 30),
    plan.maxSandboxTtlSeconds
  );
  const env = params.template ? withTemplateEnv(params.template, params.env) : params.env;
  // ⚠️ Medido 2026-09-17: el `env` de creación NO llega a /exec ni /bg en templates
  // base (el host sólo lo aplica a las units de los templates agente). Hasta que el
  // host lo exponga, el valor viaja también en metadata para que el usuario lo lea
  // (GET /sandboxes/:id) y lo pase en el env del /bg de `eve start`.
  const metadata =
    env?.EASYBITS_DB_URL && params.template === "eve-nitro"
      ? { ...(params.metadata ?? {}), eve_db_url: env.EASYBITS_DB_URL }
      : params.metadata;
  const rec = await callHost<SandboxRecord>(
    "POST",
    "/v1/sandbox",
    {
      template: params.template,
      timeoutSeconds: timeout,
      name: params.name,
      metadata,
      persistent,
      maxTtlSeconds: plan.maxSandboxTtlSeconds,
      suspendOnIdle: params.suspendOnIdle,
      hardTtlSeconds: params.hardTtlSeconds,
      env,
      ...resources,
      ...(derived ?? {}),
      ...(params.coldBoot ? { coldBoot: true } : {}),
    },
    ctx.user.id
  ).catch((e) => {
    throw derivedTemplateError(e) ?? e;
  });
  // Telemetría de ciclo de vida: abre el intervalo de esta caja. Fire-and-forget
  // — openSandboxSession se auto-cachea, nunca puede tumbar un spawn.
  void openSandboxSession({
    ownerId: ctx.user.id,
    sandboxId: rec.sandboxId,
    kind: params.kind ?? "sandbox",
    template: params.template ?? rec.template,
    memMb: resources.memoryMb,
    vcpus: resources.vcpus,
    persistent,
    startedAt: rec.createdAt ? new Date(rec.createdAt) : undefined,
  });
  return rec;
}

// Env que un template necesita para nacer "conectado" sin que el usuario pegue nada.
// eve-nitro: el estado durable de eve (`@easybits.cloud/eve-world`) vive en EasyBits DB
// vía el passthrough del mesh — la caja no lleva token, el daemon deriva el namespace
// del owner por su IP. Una base por caja (`eve-<id>`), creada al primer uso. La barra
// final es obligatoria: el cliente hrana resuelve rutas relativas y sin ella pisa el
// último segmento. El world cae a `world-local` si el env falta (correr fuera de EasyBits).
export const MESH_DB_PASSTHROUGH = "http://172.20.0.1:8090/v1/db";
function withTemplateEnv(
  template: SandboxTemplate,
  env?: Record<string, string>
): Record<string, string> | undefined {
  if (template !== "eve-nitro" || env?.EASYBITS_DB_URL) return env;
  const id = randomBytes(6).toString("hex");
  return { ...(env ?? {}), EASYBITS_DB_URL: `${MESH_DB_PASSTHROUGH}/eve-${id}/` };
}

// Lower-level create for ALWAYS-ON machines (hosting product). Bypasses the
// per-plan size/TTL/concurrency gates — machines have their own gate (paid
// plan + Stripe item, enforced in machineOperations.createMachine) — and
// passes explicit {vcpus, memoryMb, diskMb} from HOSTING_CATALOG instead of
// the s/m/l/xl enum. Always persistent (no reaper). `cpuMode` is forwarded to
// the host for the reserved-CPU cgroup floor (host honors it when supported;
// ignored for shared).
export async function createSandboxRaw(
  ctx: AuthContext,
  params: {
    template: SandboxTemplate;
    name?: string;
    metadata?: Record<string, string>;
    vcpus: number;
    memoryMb: number;
    diskMb: number;
    cpuMode?: "shared" | "reserved";
    // protected: lock against destroy/suspend (host requires X-Operator-Token).
    // Defaults OFF at create so the caller's billing-failure rollback (a normal
    // destroy) still works; callers lock the box via persistSandbox AFTER
    // billing is attached. See createPermanent.
    protected?: boolean;
    // Nacer de una plantilla derivada por (key, hash); el host la busca del owner y,
    // si la key es `pub:…`, de la plataforma.
    templateKey?: string;
    templateHash?: string;
  }
): Promise<SandboxRecord> {
  const rec = await callHost<SandboxRecord>(
    "POST",
    "/v1/sandbox",
    {
      template: params.template,
      ...(params.templateKey ? { templateKey: params.templateKey, templateHash: params.templateHash } : {}),
      name: params.name,
      metadata: params.metadata,
      persistent: true,
      protected: params.protected ?? false,
      vcpus: params.vcpus,
      memoryMb: params.memoryMb,
      diskMb: params.diskMb,
      cpuMode: params.cpuMode ?? "shared",
    },
    ctx.user.id
  );
  // Máquina always-on (hosting): mismo intervalo, kind "machine" para poder
  // separar el consumo facturado del efímero.
  void openSandboxSession({
    ownerId: ctx.user.id,
    sandboxId: rec.sandboxId,
    kind: "machine",
    template: params.template,
    memMb: params.memoryMb,
    vcpus: params.vcpus,
    persistent: true,
    startedAt: rec.createdAt ? new Date(rec.createdAt) : undefined,
  });
  return rec;
}

// Promote an existing (ephemeral) sandbox to always-on: clears the host reaper
// so the VM survives past its TTL. This is the host capability that makes
// "spin up, then keep it permanent" safe — without it, billing a flat machine
// over an ephemeral box would let the reaper destroy a VM we're charging for.
// Returns the updated record. Host endpoint: POST /v1/sandbox/:id/persist.
export async function persistSandbox(
  ctx: AuthContext,
  sandboxId: string,
  opts?: { protected?: boolean }
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  return callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/persist`,
    { protected: opts?.protected ?? true },
    ctx.user.id
  );
}

// Server-to-server suspend (no AuthContext) — used by the Stripe webhook to
// pause a delinquent owner's machines. Owner-scoped on the host via the header.
export async function suspendSandboxRaw(
  ownerId: string,
  sandboxId: string
): Promise<SandboxRecord> {
  const rec = await callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/suspend`,
    {},
    ownerId
  );
  void markSandboxSuspended(sandboxId);
  return rec;
}

// Server-to-server exec (no AuthContext) — used by trusted internal jobs such
// as the backup cron. Owner-scoped on the host via the header. Do NOT expose
// to user/agent surfaces (no scope check); only call from server-side crons.
export async function execSandboxRaw(
  ownerId: string,
  sandboxId: string,
  command: string,
  timeoutSeconds = 120
): Promise<ExecResult> {
  const t = Math.min(timeoutSeconds, 600);
  return callHost<ExecResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/exec`,
    { command, timeoutSeconds: t },
    ownerId,
    (t + 15) * 1000
  );
}

export async function listSandboxes(ctx: AuthContext): Promise<SandboxRecord[]> {
  requireScope(ctx, "READ");
  return callHost<SandboxRecord[]>("GET", `/v1/sandbox?owner=${ctx.user.id}`, undefined, ctx.user.id);
}

export async function getSandbox(ctx: AuthContext, sandboxId: string): Promise<SandboxRecord> {
  requireScope(ctx, "READ");
  return callHost<SandboxRecord>("GET", `/v1/sandbox/${sandboxId}`, undefined, await effectiveOwnerId(ctx, sandboxId, { supportRead: true }));
}

export interface WaitUntilRunningOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

export async function waitUntilRunning(
  ctx: AuthContext,
  sandboxId: string,
  options: WaitUntilRunningOptions = {}
): Promise<SandboxRecord> {
  const { timeoutMs = 30_000, intervalMs = 500 } = options;
  const deadline = Date.now() + timeoutMs;
  let last: SandboxRecord | undefined;
  while (Date.now() <= deadline) {
    last = await getSandbox(ctx, sandboxId);
    if (last.status === "running") return last;
    if (last.status === "error") {
      const reason = last.metadata?.error ?? "unknown error";
      throw new Error(`sandbox ${sandboxId} failed to start: ${reason}`);
    }
    if (last.status === "stopped") {
      throw new Error(`sandbox ${sandboxId} is stopped`);
    }
    // A suspended box never transitions to running on its own — only resumeSandbox
    // wakes it. Polling here would burn the whole timeout. Caller must resume first.
    if (last.status === "suspended") {
      throw new Error(`sandbox ${sandboxId} is suspended`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(
    `sandbox ${sandboxId} not running after ${timeoutMs}ms (last status=${last?.status ?? "unknown"})`
  );
}

export async function destroySandbox(
  ctx: AuthContext,
  sandboxId: string,
  opts?: { asOperator?: boolean }
): Promise<{ ok: true }> {
  // WRITE (no DELETE): destruir una caja efímera es simétrico con crearla
  // (sandbox_create también es WRITE), y el host es owner-scoped — un agente
  // solo puede matar SUS propias cajas. Esto deja que un agente con token WRITE
  // (embed agt_* o key WRITE) administre sus N cajas concurrentes a placer:
  // sandbox_destroy + agent_run_destroy (que delega aquí) ya no dan 403.
  // El destroy de agentes PERSISTENTES sigue gateado con DELETE en destroyAgent().
  requireScope(ctx, "WRITE");
  // Codex con el plan del usuario: si Codex renovó la sesión dentro de la caja, guardarla en
  // el vault antes de que se pierda (OpenAI rota el refresh token). Best-effort, ≤8 s.
  if (!opts?.asOperator) {
    const { saveCodexBeforeDestroy } = await import("./codexAuth");
    await saveCodexBeforeDestroy(ctx, sandboxId);
  }
  // eb.compute: revocar las virtual keys del sandbox (fire-and-forget).
  void revokeSandboxKeys(sandboxId);
  // asOperator: solo flujos deliberados de plataforma (releasePermanent,
  // rollback de billing) pueden matar una caja Protected. El path MCP/agente
  // NUNCA pasa asOperator → un agente/leaked key recibe 403 en cajas protegidas.
  const result = await callHost<{ ok: true }>(
    "DELETE",
    `/v1/sandbox/${sandboxId}`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId),
    undefined,
    opts?.asOperator ?? false
  );
  // Propaga el destroy al registro Agent (worker de fleetAgent o agente persistente):
  // el router del fleetAgent NO corre la reconciliación de la UI (getAgent/listAgents),
  // así que sin esto el Agent se queda en "running" y routeMessage sigue
  // entregando tráfico a una caja muerta. "lost" es el mismo estado terminal que
  // produce probeRealStatus en un 404 — el cold path de pickOrSpawn lo excluye y
  // re-spawnea un worker limpio.
  await db.agent.updateMany({ where: { sandboxId }, data: { status: "lost" } }).catch(() => {});
  // Cierra el intervalo de telemetría. DESPUÉS del callHost a propósito: si el
  // destroy fue rechazado (403 en una caja protegida) la caja sigue viva, y una
  // sesión cerrada por error no se repara nunca — el reconciliador solo mira las
  // ABIERTAS. Fire-and-forget como el revokeSandboxKeys de arriba: si esto falla,
  // el reconciliador la cierra en el siguiente barrido.
  void closeSandboxSession(sandboxId, "destroy");
  return result;
}

export interface FleetStats {
  totalStarted: number;
  running: number;
  /** Sum of MemMB of running/starting VMs the host knows about. */
  memUsedMb: number;
  /** Host-wide RAM cap the box admits (SANDBOX_MAX_TOTAL_MEM_MB / detected). */
  memMaxMb: number;
}

// Fleet-wide counters from the host (no user scope — server-to-server with the
// host token). Powers the public "started sandboxes" metric.
export async function getFleetStats(): Promise<FleetStats> {
  return callHost<FleetStats>("GET", "/v1/stats");
}

// Refresh a sandbox's TTL before the auto-destroy reaper fires. No-op on
// persistent boxes (host returns { persistent, noop }). The remaining-lifetime
// window is the per-plan max (Mega 4h, Tera 24h), enforced by the host via the
// maxTtlSeconds we pass; asking for a bigger window than the plan allows → 403.
export async function extendSandbox(
  ctx: AuthContext,
  sandboxId: string,
  extendSeconds?: number
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  const plan = PLANS[getUserPlan(ctx.user)];
  if (extendSeconds && extendSeconds > plan.maxSandboxTtlSeconds) {
    throw new Response(
      JSON.stringify({
        error: "SandboxTtlExceeded",
        message: `Tu plan permite sesiones de hasta ${Math.round(plan.maxSandboxTtlSeconds / 3600)}h. Sube a Tera para sesiones de hasta 24h.`,
        requested: extendSeconds,
        max: plan.maxSandboxTtlSeconds,
      }),
      { status: 403, headers: { "content-type": "application/json" } }
    );
  }
  return callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/extend`,
    { extendSeconds: extendSeconds ?? 300, maxTtlSeconds: plan.maxSandboxTtlSeconds },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// Snapshot the sandbox to disk and free its CPU/IP. The TTL is PAUSED while
// suspended — the host saves the remaining lifetime and restores it on resume,
// so no extendSandbox call is needed afterward. Resume with resumeSandbox.
/**
 * Siesta por inactividad en una caja YA creada: al vencer el TTL el reaper la
 * DUERME (snapshot, resume ~1s) en vez de destruirla; `hardTtlSeconds` es el
 * plazo, contado desde ahora, tras el cual sí se destruye aunque duerma.
 * `suspendOnIdle:false` la devuelve al esquema efímero (el host rechaza con
 * 409 si el TTL ya venció — antes extend o persist).
 */
export async function setSandboxIdlePolicy(
  ctx: AuthContext,
  sandboxId: string,
  params: { suspendOnIdle: boolean; idleTtlSeconds?: number; hardTtlSeconds?: number }
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  if (params.suspendOnIdle && !params.idleTtlSeconds) {
    throw new Response(
      JSON.stringify({ error: "BadRequest", message: "idleTtlSeconds required when suspendOnIdle is true" }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  return callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/idle`,
    params,
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export async function suspendSandbox(
  ctx: AuthContext,
  sandboxId: string,
  opts?: { asOperator?: boolean }
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  // asOperator: igual que en destroySandbox, solo flujos deliberados de
  // plataforma pueden dormir una caja Protected — el host responde 403
  // ("X-Operator-Token required to suspend") a todo lo demás. Sin esto,
  // releasePermanent no podía suspender NINGUNA caja pagada: lockBox la protege
  // al comprarla y nadie la desprotege al liberarla, así que el suspend moría en
  // un 403 silencioso y la VM se quedaba corriendo, ya sin cobro, hasta que el
  // purge la alcanzaba 7 días después.
  const rec = await callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/suspend`,
    {},
    await effectiveOwnerId(ctx, sandboxId),
    undefined,
    opts?.asOperator ?? false
  );
  // Sella el segmento RUNNING. Va por sandboxId (la sesión abierta ya sabe de
  // quién es), así no añadimos ninguna resolución de owner al path caliente.
  void markSandboxSuspended(sandboxId);
  return rec;
}

// Restore a suspended sandbox from its snapshot (same TAP/IP/MAC/rootfs/volumes).
// The host restores the lifetime that remained at suspend time and re-arms the
// auto-destroy timer, returning the record with the refreshed expiresAt.
/**
 * Declara el BOOTSTRAP de una caja: el script que corre cada vez que despierta.
 *
 * El hueco que cierra: una caja restaurada de un snapshot revive SIN boot — no
 * corre systemd otra vez, ni el entrypoint, ni .bashrc. Una caja dormida tres
 * días despierta con el repo de hace tres días y las convenciones del proyecto
 * sin releer, y nada lo señala.
 *
 * Lo EJECUTA el host, no este código, y es a propósito: el camino caliente de
 * resume no pasa por aquí. El daemon despierta la caja ante cualquier petición
 * —el proxy de un puerto, un mensaje al agente, el hairpin del dominio público—
 * y sólo una minoría de los despertares reales llega por `resumeSandbox`.
 * Ejecutarlo aquí significaría que el agente recibe su primer mensaje con el
 * trabajo previo sin hacer, que es justo lo que esto promete evitar.
 *
 * ⚠️ La receta viaja en `metadata`, que se devuelve en los listados: NUNCA metas
 * una credencial en el script. Referencia lo que ya vive dentro de la VM.
 */
/**
 * Puntos de restauración que el HOST tiene de una caja.
 *
 * Son otro producto que los snapshots de usuario: los crea el daemon solo
 * (`auto-backup:`), viven en el fierro, se copian fuera del sitio con restic y
 * los gobierna su propia retención. EasyBits no los registra en Mongo, así que
 * la única forma de saber si una máquina está respaldada es PREGUNTARLE al host.
 *
 * Sin esto, el informe nocturno llamaba "desprotegida" a una máquina con siete
 * puntos de restauración, sólo porque no declaraba `runspec.dataPaths`.
 */
export async function listHostBackups(
  ownerId: string,
  sandboxId: string
): Promise<Array<{ snapshotId: string; createdAt: string; sizeBytes: number }>> {
  const res = await callHost<{ backups?: unknown[] } | unknown[]>(
    "GET",
    `/v1/sandbox/${sandboxId}/backups`,
    undefined,
    ownerId
  ).catch(() => null);
  if (!res) return [];
  const arr = Array.isArray(res)
    ? res
    : Array.isArray((res as { backups?: unknown[] }).backups)
      ? (res as { backups: unknown[] }).backups
      : [];
  return arr as Array<{ snapshotId: string; createdAt: string; sizeBytes: number }>;
}

export async function setSandboxBootstrap(
  ctx: AuthContext,
  sandboxId: string,
  params: { script?: string; mode?: "async" | "blocking"; timeoutSeconds?: number }
): Promise<{ ok: true; metadata: Record<string, string> }> {
  requireScope(ctx, "WRITE");
  const metadata: Record<string, string> = {};
  // Cadena vacía = borrar la clave en el host. Es la forma de APAGAR el
  // bootstrap sin tener que destruir la caja.
  if (params.script !== undefined) metadata.eb_boot = params.script;
  if (params.mode !== undefined) metadata.eb_boot_mode = params.mode;
  if (params.timeoutSeconds !== undefined) {
    metadata.eb_boot_timeout = String(params.timeoutSeconds);
  }
  return callHost(
    "PATCH",
    `/v1/sandbox/${sandboxId}/metadata`,
    { metadata },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// Marca en el HOST qué es esta caja: vendida, de qué tier y con qué modo de CPU.
//
// No es cosmética. El host decide con `eb_tier` la colocación en el box de
// hosting, la exención de los barridos y la inclusión en su respaldo — y, sobre
// todo, `liveSet()` sólo cuenta como viva una caja `lost` si la lleva. Una caja
// sin marca está a un reconcile fallido de que el barrido de huérfanas le borre
// el disco.
//
// Hasta ahora la marca sólo se escribía en el create, así que una caja PROMOVIDA
// con makePermanent nacía sin ella para siempre. Va con `asOperator` porque el
// host reserva estas claves al operador: un cliente que pudiera escribirlas
// fingiría ser una máquina vendida para esquivar los barridos.
export async function setSandboxTierMetadata(
  ctx: AuthContext,
  sandboxId: string,
  params: { tier: string; cpuMode?: string }
): Promise<{ ok: true; metadata: Record<string, string> }> {
  requireScope(ctx, "WRITE");
  return callHost(
    "PATCH",
    `/v1/sandbox/${sandboxId}/metadata`,
    {
      metadata: {
        eb_tier: params.tier,
        eb_persistent: "1",
        ...(params.cpuMode ? { eb_cpu_mode: params.cpuMode } : {}),
      },
    },
    await effectiveOwnerId(ctx, sandboxId),
    120_000,
    true
  );
}

// `env`: el host lo reescribe en el guest (/etc/sandbox-env/env + env_file de la unit)
// al despertar, ANTES del bootstrap. ⚠️ Sólo toca ARCHIVOS: el proceso que ya corría
// dentro del snapshot conserva su environ viejo. Para que un runtime de agente lo
// lea hay que reiniciar su unit (ver refreshAgentEnv).
export async function resumeSandbox(
  ctx: AuthContext,
  sandboxId: string,
  opts: { env?: Record<string, string> } = {}
): Promise<SandboxRecord> {
  requireScope(ctx, "WRITE");
  const rec = await callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/resume`,
    opts.env ? { env: opts.env } : {},
    await effectiveOwnerId(ctx, sandboxId)
  );
  void markSandboxResumed(sandboxId);
  return rec;
}

// Despierta una caja de AGENTE con env nuevo y lo hace efectivo: resume con `env`
// (el host reescribe los archivos) + `agent/start` (reinicia la unit y espera su
// health). Sin el reinicio el runtime seguiría con el environ congelado en el
// snapshot. Cuesta el arranque del proceso (~1-3 s) encima del resume, así que el
// caller sólo debe usarlo cuando el env CAMBIÓ (compara hashes; ver flota).
export async function refreshAgentEnv(
  ctx: AuthContext,
  agent: { sandboxId: string; template: string; embedToken: string; name?: string | null },
  baseEnv: Record<string, string>
): Promise<Record<string, string>> {
  const template = agent.template as SandboxTemplate;
  const env = await prepareAgentEnv(
    ctx,
    { template, env: baseEnv, name: agent.name ?? undefined },
    agent.embedToken
  );
  const tpl = await resolveTemplate(ctx, template);
  // Mismo contrato que el create: un env incompleto (vault caído → sin credencial del
  // motor) NO se escribe encima de una caja que funcionaba. Lanza 400; el caller cae
  // al resume sin env.
  validateRequiredEnv(tpl, env);
  await resumeSandbox(ctx, agent.sandboxId, { env });
  await startAgent(ctx, agent.sandboxId, {
    env,
    port: tpl.agent?.port,
    healthPath: tpl.agent?.health_path,
    unit: tpl.agent?.unit,
    envFile: tpl.agent?.env_file,
  });
  return env;
}

// ─────────────── plantillas derivadas (template-snapshot) ───────────────
//
// Una plantilla derivada es el delta de disco de una caja YA preparada (npm
// install, seeds, skills…) capturado en el host con clave de contenido
// (key, hash). Desde entonces cada create con ese par nace con el bootstrap
// hecho, en el tiempo de un create normal (~9 ms de dmsetup + boot ~1.9 s), sin
// copiar GB por hijo. Idempotente por (owner, key, hash). Sin credenciales dentro
// (el host hace scrub); el `env` lo pone cada hijo. Contrato: sandbox-host
// docs/derived-templates.md.

export interface DerivedTemplateRecord {
  derivedId: string;
  key: string;
  hash: string;
  name?: string;
  ownerId: string;
  sourceId: string;
  baseTemplate: string;
  templateVersion?: string;
  vcpus?: number;
  memMb?: number;
  cpuMode?: string;
  volumes?: { name: string; mountPath: string }[];
  sizeBytes: number;
  createdAt: string;
  lastUsedAt?: string;
  /** true si ya existía para (key, hash) y no se tocó la caja. */
  reused?: boolean;
}

export const DERIVED_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function resolveDerivedParams(p: {
  derivedTemplate?: string;
  templateKey?: string;
  templateHash?: string;
}): { derivedTemplate: string } | { templateKey: string; templateHash: string } | null {
  if (p.derivedTemplate) return { derivedTemplate: p.derivedTemplate };
  if (p.templateKey || p.templateHash) {
    if (!p.templateKey || !p.templateHash) {
      throw new Response(
        JSON.stringify({ error: "InvalidDerivedTemplate", message: "templateKey y templateHash van juntos." }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
    return { templateKey: p.templateKey, templateHash: p.templateHash };
  }
  return null;
}

// Los errores de derivado del host salen como Response JSON con su status (mismo
// estilo que SandboxLimitReached) para que REST/SDK/MCP los distingan sin parsear
// texto: 404 DerivedTemplateNotProvisioned → el consumidor hace prewarm; 409
// DerivedTemplateStale → el base se rehorneó, volver a capturar; 409
// DerivedTemplateInUse → hay hijos vivos.
const DERIVED_ERRORS = new Set([
  "DerivedTemplateNotProvisioned",
  "DerivedTemplateStale",
  "DerivedTemplateInUse",
  "DerivedTemplateUnsupported",
]);
function derivedTemplateError(e: unknown): Response | null {
  if (!(e instanceof SandboxHostError)) return null;
  let body: any;
  try {
    body = JSON.parse(e.body);
  } catch {
    return null;
  }
  if (!body || typeof body.error !== "string" || !DERIVED_ERRORS.has(body.error)) return null;
  return new Response(JSON.stringify(body), {
    status: e.status,
    headers: { "content-type": "application/json" },
  });
}

function assertDerivedKey(v: string, field: string) {
  if (!DERIVED_KEY_RE.test(v)) {
    throw new Response(
      JSON.stringify({
        error: "InvalidDerivedTemplate",
        message: `${field} inválido: [A-Za-z0-9][A-Za-z0-9._:-]{0,127}`,
      }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
}

// Owner de un derivado por su id (fila DerivedTemplate): owner / delegado
// MACHINES / si no hay fila el caller (el host responde 404 si no es suyo).
async function effectiveDerivedOwnerId(ctx: AuthContext, derivedId: string): Promise<string> {
  const row = await db.derivedTemplate.findUnique({ where: { derivedId }, select: { ownerId: true } });
  if (!row) return ctx.user.id;
  if (row.ownerId === ctx.user.id) return row.ownerId;
  if (await can(ctx, row.ownerId, SCOPES.MACHINES)) return row.ownerId;
  throw new Response(
    JSON.stringify({ error: "DerivedTemplateNotFound", message: "Plantilla derivada no encontrada." }),
    { status: 404, headers: { "content-type": "application/json" } }
  );
}

// Captura el delta de una caja RUNNING como plantilla derivada (key, hash). La caja
// sigue viva (pausa de ~la copia). Idempotente: si el par ya existe, `reused: true`.
export async function createTemplateSnapshot(
  ctx: AuthContext,
  sandboxId: string,
  opts: { key: string; hash: string; name?: string }
): Promise<DerivedTemplateRecord> {
  requireScope(ctx, "WRITE");
  assertDerivedKey(opts.key, "key");
  assertDerivedKey(opts.hash, "hash");
  const ownerId = await effectiveOwnerId(ctx, sandboxId);
  const meta = await callHost<DerivedTemplateRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/template-snapshot`,
    { key: opts.key, hash: opts.hash, name: opts.name },
    ownerId,
    300_000
  ).catch((e) => {
    throw derivedTemplateError(e) ?? e;
  });
  await db.derivedTemplate
    .upsert({
      where: { derivedId: meta.derivedId },
      create: {
        ownerId,
        derivedId: meta.derivedId,
        key: meta.key,
        hash: meta.hash,
        name: opts.name,
        template: meta.baseTemplate,
        sourceId: meta.sourceId,
        sizeBytes: BigInt(Math.round(meta.sizeBytes ?? 0)),
      },
      update: { sizeBytes: BigInt(Math.round(meta.sizeBytes ?? 0)), status: "available" },
    })
    .catch(() => {});
  return meta;
}

// ¿Existe el derivado? Por (key, hash) o por id. Lanza Response 404
// `DerivedTemplateNotProvisioned` si no: es la comprobación barata antes de
// decidir si hay que bootstrapear.
export async function getTemplateSnapshot(
  ctx: AuthContext,
  ref: { key: string; hash: string } | { derivedId: string }
): Promise<DerivedTemplateRecord> {
  requireScope(ctx, "READ");
  if ("derivedId" in ref) {
    const ownerId = await effectiveDerivedOwnerId(ctx, ref.derivedId);
    return callHost<DerivedTemplateRecord>(
      "GET",
      `/v1/template-snapshot/${encodeURIComponent(ref.derivedId)}`,
      undefined,
      ownerId
    ).catch((e) => {
      throw derivedTemplateError(e) ?? e;
    });
  }
  assertDerivedKey(ref.key, "key");
  assertDerivedKey(ref.hash, "hash");
  return callHost<DerivedTemplateRecord>(
    "GET",
    `/v1/template-snapshot?key=${encodeURIComponent(ref.key)}&hash=${encodeURIComponent(ref.hash)}`,
    undefined,
    ctx.user.id
  ).catch((e) => {
    throw derivedTemplateError(e) ?? e;
  });
}

// Lista del owner. Fuente: el host (verdad sobre qué existe en disco); la fila DB
// es catálogo. Se reconcilia: filas sin derivado en el host se marcan stale.
export async function listTemplateSnapshots(ctx: AuthContext): Promise<DerivedTemplateRecord[]> {
  requireScope(ctx, "READ");
  const res = await callHost<DerivedTemplateRecord[] | { items?: DerivedTemplateRecord[] }>(
    "GET",
    "/v1/template-snapshot",
    undefined,
    ctx.user.id
  );
  const items = Array.isArray(res) ? res : res?.items ?? [];
  return items.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

// Borra el derivado (host + catálogo). 409 DerivedTemplateInUse si hay hijos vivos.
export async function deleteTemplateSnapshot(
  ctx: AuthContext,
  derivedId: string
): Promise<{ ok: boolean }> {
  requireScope(ctx, "DELETE");
  const ownerId = await effectiveDerivedOwnerId(ctx, derivedId);
  const res = await callHost<{ ok: boolean }>(
    "DELETE",
    `/v1/template-snapshot/${encodeURIComponent(derivedId)}`,
    undefined,
    ownerId
  ).catch((e) => {
    throw derivedTemplateError(e) ?? e;
  });
  await db.derivedTemplate.deleteMany({ where: { derivedId } }).catch(() => {});
  return res;
}

// ─────────────── snapshot + fork (copy-on-write clone) ───────────────

// A named, persisted image captured from a running box. Mirrors the host's
// SnapshotMeta. The image can be forked into N children (see forkSandbox).
export interface SnapshotRecord {
  snapshotId: string;
  name?: string;
  sourceId: string;
  ownerId: string;
  template: string;
  vcpus: number;
  memMb: number;
  cpuMode?: string;
  volumes?: { name: string; mountPath: string }[];
  hasMem: boolean;
  sizeBytes: number;
  createdAt: string;
}

// Authorize a snapshot-addressed op AND resolve its owner in one shot — the
// snapshot analogue of effectiveOwnerId, keyed by snapshotId via the
// SandboxSnapshot row (owner / MACHINES-delegate / else 404).
export async function effectiveSnapshotOwnerId(
  ctx: AuthContext,
  snapshotId: string
): Promise<string> {
  const row = await db.sandboxSnapshot.findUnique({
    where: { snapshotId },
    select: { ownerId: true },
  });
  if (!row) return ctx.user.id; // untracked → caller owns it
  if (row.ownerId === ctx.user.id) return row.ownerId;
  if (await can(ctx, row.ownerId, SCOPES.MACHINES)) return row.ownerId;
  throw new Response(
    JSON.stringify({ error: "SnapshotNotFound", message: "Snapshot no encontrado." }),
    { status: 404, headers: { "content-type": "application/json" } }
  );
}

// Capture a named image of a RUNNING sandbox without tearing it down (pause →
// snapshot → freeze disks → resume). The source box keeps running. Records a
// SandboxSnapshot row for the owner's catalog; the host holds the real files.
export async function snapshotSandbox(
  ctx: AuthContext,
  sandboxId: string,
  opts?: { name?: string }
): Promise<SnapshotRecord> {
  requireScope(ctx, "WRITE");
  const ownerId = await effectiveOwnerId(ctx, sandboxId);
  // El snapshot copia disco + memoria: una caja ubuntu normal pasó de los 120 s por
  // defecto (medido 2026-09-25) y el cliente recibía 500 mientras el host seguía
  // copiando — sin fila SandboxSnapshot y con la caja ocupada varios minutos. 10 min
  // como el techo de template-snapshot ×2 (éste lleva memoria).
  const meta = await callHost<SnapshotRecord>(
    "POST",
    `/v1/sandbox/${sandboxId}/snapshot`,
    { name: opts?.name },
    ownerId,
    600_000
  );
  const src = await db.sandbox
    .findUnique({ where: { sandboxId }, select: { tier: true } })
    .catch(() => null);
  await db.sandboxSnapshot
    .upsert({
      where: { snapshotId: meta.snapshotId },
      create: {
        ownerId,
        snapshotId: meta.snapshotId,
        sourceSandboxId: sandboxId,
        name: opts?.name,
        template: meta.template,
        tier: src?.tier,
        vcpus: meta.vcpus,
        memMb: meta.memMb,
        sizeBytes: BigInt(Math.round(meta.sizeBytes ?? 0)),
        hasMem: meta.hasMem ?? true,
      },
      update: {
        sizeBytes: BigInt(Math.round(meta.sizeBytes ?? 0)),
        name: opts?.name,
      },
    })
    .catch(() => {});
  return meta;
}

// List the caller's snapshots (owner catalog, from SandboxSnapshot rows).
export async function listSnapshots(ctx: AuthContext): Promise<SnapshotRecord[]> {
  requireScope(ctx, "READ");
  const rows = await db.sandboxSnapshot.findMany({
    where: { ownerId: ctx.user.id, status: "available" },
    orderBy: { createdAt: "desc" },
  });
  return rows.map((r) => ({
    snapshotId: r.snapshotId,
    name: r.name ?? undefined,
    sourceId: r.sourceSandboxId,
    ownerId: r.ownerId,
    template: r.template ?? "",
    vcpus: r.vcpus ?? 0,
    memMb: r.memMb ?? 0,
    hasMem: r.hasMem,
    sizeBytes: Number(r.sizeBytes),
    createdAt: r.createdAt.toISOString(),
  }));
}

// Delete a snapshot: remove the host files + the catalog row. Owner-scoped.
export async function deleteSnapshot(
  ctx: AuthContext,
  snapshotId: string
): Promise<{ ok: boolean }> {
  requireScope(ctx, "DELETE");
  const ownerId = await effectiveSnapshotOwnerId(ctx, snapshotId);
  const res = await callHost<{ ok: boolean }>(
    "DELETE",
    `/v1/snapshot/${snapshotId}`,
    undefined,
    ownerId
  );
  await db.sandboxSnapshot.deleteMany({ where: { snapshotId } }).catch(() => {});
  return res;
}

// Fork N copy-on-write children from a snapshot (`snapshotId`) OR snapshot-then-
// fork a live box (`sandboxId`, Morph-style branch). Children are ephemeral boxes
// booted with fresh IPs (collision-free); the whole fan-out counts against the
// SAME per-plan concurrency budget as createSandbox.
export async function forkSandbox(
  ctx: AuthContext,
  params: {
    snapshotId?: string;
    sandboxId?: string;
    count?: number;
    name?: string;
    metadata?: Record<string, string>;
    timeoutSeconds?: number;
  }
): Promise<SandboxRecord[]> {
  requireScope(ctx, "WRITE");
  if (!params.snapshotId && !params.sandboxId) {
    throw new Response(
      JSON.stringify({ error: "BadRequest", message: "fork requires snapshotId or sandboxId" }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  const plan = PLANS[getUserPlan(ctx.user)];
  const count = Math.min(Math.max(params.count ?? 1, 1), 16);

  // Same anti-runaway budget as createSandbox — a fork of `count` boots `count`
  // concurrent ephemeral boxes. fail-open if listing the fleet fails.
  const list = await listSandboxes(ctx).catch(() => [] as SandboxRecord[]);
  const active = (Array.isArray(list) ? list : []).filter(countsAsAgentBox).length;
  const { getReservedCapacity } = await import("./sandboxReservations");
  const reserved = await getReservedCapacity(ctx.user.id).catch(() => ({
    machines: 0,
    agents: 0,
  }));
  const budget = plan.concurrentSandboxes + reserved.machines;
  if (active + count > budget) {
    throw new Response(
      JSON.stringify({
        error: "SandboxLimitReached",
        message: `Fork de ${count} excede tu límite de ${budget} cajas activas (${active} en uso). Suspende/borra algunas o sube de plan.`,
        active,
        requested: count,
        max: budget,
      }),
      { status: 403, headers: { "content-type": "application/json" } }
    );
  }

  const body = {
    count,
    name: params.name,
    metadata: params.metadata,
    timeoutSeconds: params.timeoutSeconds,
    maxTtlSeconds: plan.maxSandboxTtlSeconds,
  };
  let resp: { snapshotId: string; count: number; children: SandboxRecord[] };
  if (params.snapshotId) {
    const ownerId = await effectiveSnapshotOwnerId(ctx, params.snapshotId);
    resp = await callHost(
      "POST",
      `/v1/snapshot/${params.snapshotId}/fork`,
      body,
      ownerId
    );
  } else {
    const ownerId = await effectiveOwnerId(ctx, params.sandboxId!);
    resp = await callHost("POST", `/v1/sandbox/${params.sandboxId}/fork`, body, ownerId);
  }
  const children = resp.children ?? [];
  // fork NO pasa por createSandbox (pega directo al host), así que abre sus
  // propios intervalos o los hijos —cajas reales que consumen RAM— no se medirían.
  for (const c of children) {
    void openSandboxSession({
      ownerId: ctx.user.id,
      sandboxId: c.sandboxId,
      kind: "fork",
      template: c.template,
      startedAt: c.createdAt ? new Date(c.createdAt) : undefined,
    });
  }
  return children;
}

// Poll the ghostyclaw VM's /chat/ready endpoint via exec curl-from-inside.
// We can't HTTP the VM directly from EasyBits (Fly has no route to the
// Firecracker subnet), so we exec curl on the VM via sandbox-agent.
// Returns true when {ready: true}, false on timeout (default 10 min covers
// worst-case first-boot build of nanoclaw-agent image).
async function pollGhostyclawReady(
  ctx: AuthContext,
  sandboxId: string,
  token: string,
  maxAttempts = 60, // 60 * 10s = 10 min
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((r) => setTimeout(r, 10_000));
    try {
      const result = await execCommand(ctx, sandboxId, {
        command: `curl -fsS -H "Authorization: Bearer ${token}" http://127.0.0.1:8787/chat/ready 2>/dev/null`,
        timeoutSeconds: 5,
      });
      const parsed = JSON.parse(result.stdout.trim());
      if (parsed?.ready === true) return true;
    } catch {
      // ignore — sandbox-agent or curl may not be ready yet; retry next tick
    }
  }
  return false;
}

export async function execCommand(
  ctx: AuthContext,
  sandboxId: string,
  // `stdin` es la vía limpia para una credencial: no aparece en la línea de
  // comando (`ps`) ni en `/proc/<pid>/environ`. El host ya lo aceptaba de punta
  // a punta (handlers.go → fc.ExecReq.Stdin → sandbox-agent), sólo que EasyBits
  // no lo exponía.
  params: {
    command: string;
    cwd?: string;
    timeoutSeconds?: number;
    env?: Record<string, string>;
    stdin?: string;
  }
): Promise<ExecResult> {
  requireScope(ctx, "WRITE");
  const timeoutSeconds = Math.min(params.timeoutSeconds ?? 60, 600);
  return callHost<ExecResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/exec`,
    {
      command: params.command,
      cwd: params.cwd,
      timeoutSeconds,
      env: params.env,
      stdin: params.stdin,
    },
    await effectiveOwnerId(ctx, sandboxId),
    // El host puede tardar hasta timeoutSeconds — dar margen al fetch.
    (timeoutSeconds + 15) * 1000
  );
}

// ── Adopción de recursos (plataforma → user) ─────────────────────────────────
// Reasigna el owner de una caja en el HOST (tag de billing/listing). Las cajas
// efímeras de team NO tienen fila Sandbox (esa es solo para máquinas permanentes
// facturadas), así que el ownership vive host-side; mover el tag mueve la caja al
// cupo del user (el host lista por owner). La caja re-keyea su credencial operativa
// aparte (ver el endpoint admin/adopt-team). Owner del header = el nuevo dueño.
// asOperator: una máquina VENDIDA está protegida y el host exige X-Operator-Token para
// cambiarle dueño (traspaso entre cuentas, p. ej. scripts/transfer-acali.mts).
export async function reassignSandboxOwnerHost(
  sandboxId: string,
  newOwnerId: string,
  opts: { asOperator?: boolean } = {}
): Promise<void> {
  await callHost("PATCH", `/v1/sandbox/${sandboxId}/owner`, { newOwner: newOwnerId }, newOwnerId, 120_000, opts.asOperator ?? false);
}

// Cuenta las cajas del owner en el host (live + suspended, excluye destroyed) para
// el gate de cupo de la adopción. El host lista por `?owner=`.
export async function countOwnerHostSandboxes(ownerId: string): Promise<number> {
  const list = await callHost<unknown>("GET", `/v1/sandbox?owner=${encodeURIComponent(ownerId)}`, undefined, ownerId).catch(() => []);
  const arr = Array.isArray(list) ? list : Array.isArray((list as { sandboxes?: unknown[] })?.sandboxes) ? (list as { sandboxes: unknown[] }).sandboxes : [];
  // Las máquinas de hosting (`eb_tier`) no ocupan cupo de cajas: ver countsAsAgentBox.
  return arr.filter(
    (s) =>
      (s as { status?: string })?.status !== "destroyed" &&
      !(s as { metadata?: Record<string, string> })?.metadata?.eb_tier
  ).length;
}

export async function runCode(
  ctx: AuthContext,
  sandboxId: string,
  params: { code: string; lang?: "python" | "node" | "bash"; timeoutSeconds?: number }
): Promise<ExecResult> {
  requireScope(ctx, "WRITE");
  const timeoutSeconds = Math.min(params.timeoutSeconds ?? 60, 600);
  return callHost<ExecResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/run-code`,
    {
      code: params.code,
      lang: params.lang ?? "python",
      timeoutSeconds,
    },
    await effectiveOwnerId(ctx, sandboxId),
    (timeoutSeconds + 15) * 1000
  );
}

export async function writeFile(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string; content: string; encoding?: "utf8" | "base64" }
): Promise<{ ok: true; bytes: number }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: true; bytes: number }>(
    "POST",
    `/v1/sandbox/${sandboxId}/files/write`,
    { path: params.path, content: params.content, encoding: params.encoding ?? "utf8" },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export async function readFile(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string; encoding?: "utf8" | "base64" }
): Promise<{ content: string; size: number; encoding: string }> {
  requireScope(ctx, "READ");
  const qs = new URLSearchParams({ path: params.path, encoding: params.encoding ?? "utf8" });
  return callHost(
    "GET",
    `/v1/sandbox/${sandboxId}/files/read?${qs.toString()}`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId, { supportRead: true })
  );
}

export async function listFiles(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string }
): Promise<{ entries: FileEntry[] }> {
  requireScope(ctx, "READ");
  const qs = new URLSearchParams({ path: params.path });
  return callHost(
    "GET",
    `/v1/sandbox/${sandboxId}/files/list?${qs.toString()}`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId, { supportRead: true })
  );
}

export async function deleteFile(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string; recursive?: boolean }
): Promise<{ ok: true }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${sandboxId}/files/delete`,
    { path: params.path, recursive: params.recursive ?? false },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export async function moveFile(
  ctx: AuthContext,
  sandboxId: string,
  params: { from: string; to: string }
): Promise<{ ok: true }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${sandboxId}/files/move`,
    { from: params.from, to: params.to },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export async function mkdir(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string }
): Promise<{ ok: true }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${sandboxId}/files/mkdir`,
    { path: params.path },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// Single-quote a string for safe interpolation into a /bin/sh command line.
// Wraps in '…' and escapes embedded single quotes as '\'' — the standard trick.
export function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

// Surgical in-place edit: read the file, replace oldString → newString, write it
// back. Pure app-side composition of readFile + writeFile — no host primitive
// needed. Avoids the shell-escaping hell of patching files through exec. By
// default replaces ALL occurrences; pass replaceAll:false to touch only the
// first (and to fail when oldString is ambiguous). Throws if oldString is absent.
export async function editFile(
  ctx: AuthContext,
  sandboxId: string,
  params: { path: string; oldString: string; newString: string; replaceAll?: boolean }
): Promise<{ ok: true; path: string; replacements: number; bytes: number }> {
  requireScope(ctx, "WRITE");
  if (params.oldString === params.newString) {
    throw new Error("oldString and newString are identical — nothing to change");
  }
  const current = await readFile(ctx, sandboxId, { path: params.path, encoding: "utf8" });
  const text = current.content;
  const occurrences = text.split(params.oldString).length - 1;
  if (occurrences === 0) {
    throw new Error(`oldString not found in ${params.path}`);
  }
  if (occurrences > 1 && params.replaceAll === false) {
    throw new Error(
      `oldString found ${occurrences}× in ${params.path} — pass replaceAll:true to replace all, or give a more specific oldString`
    );
  }
  const replaceAll = params.replaceAll !== false;
  const next = replaceAll
    ? text.split(params.oldString).join(params.newString)
    : text.replace(params.oldString, params.newString);
  const replacements = replaceAll ? occurrences : 1;
  const w = await writeFile(ctx, sandboxId, { path: params.path, content: next, encoding: "utf8" });
  return { ok: true, path: params.path, replacements, bytes: w.bytes };
}

// Read recent journald logs from inside the VM. There is no host /logs route —
// this runs journalctl over the existing exec primitive, so it's a convenience
// wrapper, not new host plumbing. READ-scoped (uses execSandboxRaw to bypass the
// WRITE gate that exec normally enforces, since reading logs is non-mutating).
// `unit` filters to one systemd service (e.g. "ghosty-gc-runtime"); omit for the
// whole journal. `follow`/streaming is intentionally NOT supported here.
export async function readLogs(
  ctx: AuthContext,
  sandboxId: string,
  params: { unit?: string; lines?: number; since?: string; grep?: string }
): Promise<{ unit: string | null; command: string; output: string; exitCode: number }> {
  requireScope(ctx, "READ");
  const lines = Math.min(Math.max(params.lines ?? 200, 1), 5000);
  const parts = ["journalctl", "--no-pager", "-n", String(lines)];
  if (params.unit) parts.push("-u", shQuote(params.unit));
  if (params.since) parts.push("--since", shQuote(params.since));
  let command = parts.join(" ");
  if (params.grep) command += ` | grep -- ${shQuote(params.grep)}`;
  const owner = await effectiveOwnerId(ctx, sandboxId);
  const res = await execSandboxRaw(owner, sandboxId, command, 30);
  return { unit: params.unit ?? null, command, output: res.stdout || res.stderr, exitCode: res.exitCode };
}

// Control the service daemon running inside the VM via systemctl, plus a
// build-then-restart "rebuild". Convenience over exec — no host route.
//  - status:  systemctl status <unit> (READ) | running-units list if no unit
//  - restart: systemctl restart <unit> (WRITE) — unit required
//  - rebuild: run buildCommand in cwd, then restart <unit> if given (WRITE)
export async function runtimeControl(
  ctx: AuthContext,
  sandboxId: string,
  params: { action: "restart" | "rebuild" | "status"; unit?: string; buildCommand?: string; cwd?: string }
): Promise<{ action: string; unit: string | null; output: string; exitCode: number; buildOutput?: string }> {
  const unit = params.unit ?? null;
  if (params.action === "status") {
    requireScope(ctx, "READ");
    const owner = await effectiveOwnerId(ctx, sandboxId);
    const command = unit
      ? `systemctl status ${shQuote(unit)} --no-pager -l || systemctl is-active ${shQuote(unit)}`
      : `systemctl list-units --type=service --state=running --no-pager`;
    const res = await execSandboxRaw(owner, sandboxId, command, 20);
    return { action: "status", unit, output: res.stdout || res.stderr, exitCode: res.exitCode };
  }
  requireScope(ctx, "WRITE");
  if (params.action === "rebuild") {
    if (!params.buildCommand) {
      throw new Error("buildCommand is required for action 'rebuild' (e.g. 'npm run build')");
    }
    const prefix = params.cwd ? `cd ${shQuote(params.cwd)} && ` : "";
    const build = await execCommand(ctx, sandboxId, {
      command: `${prefix}${params.buildCommand}`,
      timeoutSeconds: 600,
    });
    let output = "";
    let exitCode = build.exitCode;
    if (unit && build.exitCode === 0) {
      const r = await execCommand(ctx, sandboxId, {
        command: `systemctl restart ${shQuote(unit)} && systemctl is-active ${shQuote(unit)}`,
        timeoutSeconds: 60,
      });
      output = (r.stdout || r.stderr).trim();
      exitCode = r.exitCode;
    }
    return { action: "rebuild", unit, buildOutput: build.stdout || build.stderr, output, exitCode };
  }
  // restart
  if (!unit) {
    throw new Error("unit is required for action 'restart' (e.g. 'ghosty-gc-runtime')");
  }
  const r = await execCommand(ctx, sandboxId, {
    command: `systemctl restart ${shQuote(unit)} && systemctl is-active ${shQuote(unit)}`,
    timeoutSeconds: 60,
  });
  return { action: "restart", unit, output: (r.stdout || r.stderr).trim(), exitCode: r.exitCode };
}

// Atomic hotfix: apply N surgical edits, then optionally rebuild and restart the
// service — in one call. The build is skipped-onto-restart guard: if the build
// exits non-zero we do NOT restart (you keep the running daemon). Edits are
// applied first and sequentially; a failing edit aborts before any build/restart.
export async function applyPatch(
  ctx: AuthContext,
  sandboxId: string,
  params: {
    edits: Array<{ path: string; oldString: string; newString: string; replaceAll?: boolean }>;
    rebuild?: { buildCommand: string; cwd?: string };
    restart?: { unit: string };
  }
): Promise<{
  applied: Array<{ path: string; replacements: number }>;
  buildOutput?: string;
  buildExitCode?: number;
  restarted?: boolean;
  status?: string;
}> {
  requireScope(ctx, "WRITE");
  if (!params.edits?.length) {
    throw new Error("edits[] must contain at least one edit");
  }
  const applied: Array<{ path: string; replacements: number }> = [];
  for (const e of params.edits) {
    const r = await editFile(ctx, sandboxId, e);
    applied.push({ path: e.path, replacements: r.replacements });
  }
  const out: {
    applied: typeof applied;
    buildOutput?: string;
    buildExitCode?: number;
    restarted?: boolean;
    status?: string;
  } = { applied };
  if (params.rebuild) {
    const prefix = params.rebuild.cwd ? `cd ${shQuote(params.rebuild.cwd)} && ` : "";
    const build = await execCommand(ctx, sandboxId, {
      command: `${prefix}${params.rebuild.buildCommand}`,
      timeoutSeconds: 600,
    });
    out.buildOutput = build.stdout || build.stderr;
    out.buildExitCode = build.exitCode;
    if (build.exitCode !== 0) {
      out.restarted = false; // build failed — leave the running daemon untouched
      return out;
    }
  }
  if (params.restart) {
    const r = await execCommand(ctx, sandboxId, {
      command: `systemctl restart ${shQuote(params.restart.unit)} && systemctl is-active ${shQuote(params.restart.unit)}`,
      timeoutSeconds: 60,
    });
    out.restarted = r.exitCode === 0;
    out.status = (r.stdout || r.stderr).trim();
  }
  return out;
}

export interface ExposedPort {
  url: string;
  host: string;
  port: number;
  // warning: sólo viene cuando el host SONDEÓ el guest y vio que el puerto ya
  // escucha, pero únicamente en 127.0.0.1 → el proxy público dialea la IP del
  // guest y dará 502. No viene en el caso normal de exponer antes de arrancar
  // el server. Es informativo: la ruta se publica igual.
  warning?: string;
}

// Expose a port running inside the sandbox as a public URL
// (https://sb-<id>-<port>.sandboxes.easybits.cloud). The unguessable sandboxId
// is the capability. The URL is live while the sandbox is running.
// Ports the public proxy can NOT serve: it only speaks HTTP. The host rejects
// these with a 400 since Aug 2026; we mirror the check here so the caller gets
// the same message without a round-trip. Before the host fix, expose(22)
// returned a URL that RESOLVED TO THE HOST — SSH landed on the host's sshd,
// never inside the box. Use exposeSandboxRawPort for L4.
const NON_HTTP_PORTS = new Set([22, 23, 25, 445, 3389]);

export async function exposeSandboxPort(
  ctx: AuthContext,
  sandboxId: string,
  port: number
): Promise<ExposedPort> {
  requireScope(ctx, "WRITE");
  if (NON_HTTP_PORTS.has(port)) {
    throw new Error(
      `port ${port} is not an HTTP port; /expose only publishes HTTP. Use expose-raw (sandboxExposeRawPort) for TCP/UDP forwards.`
    );
  }
  return callHost<ExposedPort>(
    "POST",
    `/v1/sandbox/${sandboxId}/expose`,
    { port },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export interface RawForwardResult {
  hostPort: number;   // unique host port from the pool (49000-49999)
  guestPort: number;  // the port the service listens on inside the VM
  protocol: "udp" | "tcp";
  host?: string;      // public host to dial (cname.sandboxes.easybits.cloud)
  endpoint?: string;  // "<host>:<hostPort>" — use this, don't build it by hand
  ok: boolean;
}

// Expose a raw layer-4 (UDP/TCP) port into the sandbox via iptables DNAT.
// Allocates a unique host port (49000-49999) → guest port, so multiple VMs
// can use the same internal port (e.g. all livekit-svc VMs on UDP 7882)
// without collision. Returns hostPort so callers can tell the service which
// port to announce externally (e.g. LiveKit node_port for ICE candidates).
// Capability-gated host-side: only templates that declare raw_ports may call
// this. Torn down with the VM (fc.ClearForwards on destroy/suspend).
export async function exposeSandboxRawPort(
  ctx: AuthContext,
  sandboxId: string,
  port: number,
  protocol: "udp" | "tcp" = "udp"
): Promise<RawForwardResult> {
  requireScope(ctx, "WRITE");
  const raw = await callHost<RawForwardResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/expose-raw`,
    { port, protocol },
    await effectiveOwnerId(ctx, sandboxId)
  ).catch(rethrowNoSshForTemplate);
  // Los fallbacks que ya hacía enableSandboxSsh, aquí también: quien llama a la
  // tool suelta recibía `hostPort` a secas y no tenía a dónde marcar. `guestPort`
  // cae al puerto pedido, que es el que el host acaba de gatear por capability.
  const host = raw.host || SANDBOX_CNAME_TARGET;
  const res: RawForwardResult = {
    ...raw,
    guestPort: raw.guestPort ?? port,
    host,
    endpoint: raw.endpoint || `${host}:${raw.hostPort}`,
  };
  await rememberRawForward(sandboxId, res, port);
  return res;
}

// Un 403 del host significa "este template no declara ese raw port" y es una
// respuesta DEFINITIVA: reintentar o probar otro puerto no lleva a ningún lado.
// Sin esto sube el error crudo del transporte y el agente lo lee como un fallo
// transitorio.
function rethrowNoSshForTemplate(e: unknown): never {
  const msg = e instanceof Error ? e.message : String(e);
  if (/\b403\b/.test(msg))
    throw new Error(
      `este template no expone ese puerto (SSH sólo en templates que lo declaran; dev-box es la caja recomendada para entrar por ssh). Respuesta definitiva: no reintentes. Detalle: ${msg}`
    );
  throw e instanceof Error ? e : new Error(msg);
}

// ── Política de egress por caja ──────────────────────────────────────────
// Mismo shape que eve/@vercel/sandbox: "allow-all" | "deny-all" | { allow: { dominio: [] } }.
// El host la resuelve a IPs por microVM (refresco DNS), la persiste y la vuelve a
// aplicar al reanudar. `transform` (inyectar headers en el firewall) NO existe aquí:
// se rechaza antes de llegar al host para que el error sea explícito y no un 400 opaco.
export type SandboxNetworkPolicy =
  | "allow-all"
  | "deny-all"
  | { allow: Record<string, Array<Record<string, never>>> };

export function parseNetworkPolicy(input: unknown): SandboxNetworkPolicy {
  if (input === "allow-all" || input === "deny-all") return input;
  if (input && typeof input === "object" && "allow" in input) {
    const allow = (input as { allow: unknown }).allow;
    if (!allow || typeof allow !== "object" || Array.isArray(allow))
      throw new Error("network policy: `allow` must be an object keyed by domain");
    const out: Record<string, Array<Record<string, never>>> = {};
    for (const [domain, rules] of Object.entries(allow as Record<string, unknown>)) {
      if (domain.includes("*") && domain !== "*")
        throw new Error(`network policy: wildcards are not supported ("${domain}"); list exact hosts or IPs`);
      if (!/^(\*|[a-z0-9.:-]+)$/i.test(domain))
        throw new Error(`network policy: invalid host "${domain}"`);
      if (rules !== undefined && !Array.isArray(rules))
        throw new Error(`network policy: rules for "${domain}" must be an array`);
      for (const r of (rules ?? []) as unknown[]) {
        if (r && typeof r === "object" && "transform" in (r as object))
          throw new Error(
            "network policy: `transform` (header injection at the firewall) is not supported; use allow-all, deny-all or a domain allow-list"
          );
      }
      out[domain] = [];
    }
    return { allow: out };
  }
  throw new Error('network policy must be "allow-all", "deny-all" or { allow: { "<domain>": [] } }');
}

// Respuesta del host: `resolved` = IPs vigentes por host; `unresolved` NO es error
// (el host refresca DNS cada 60 s y lo reintenta).
export type NetworkPolicyResult = {
  ok: boolean;
  policy: SandboxNetworkPolicy;
  mode?: "allow-all" | "deny-all" | "allow-list";
  resolved?: Record<string, string[]>;
  unresolved?: string[];
  scope?: string;
};

export async function setSandboxNetworkPolicy(
  ctx: AuthContext,
  sandboxId: string,
  policy: unknown
): Promise<NetworkPolicyResult> {
  requireScope(ctx, "WRITE");
  const parsed = parseNetworkPolicy(policy);
  const res = await callHost<Partial<NetworkPolicyResult>>(
    "PUT",
    `/v1/sandbox/${sandboxId}/network-policy`,
    parsed,
    await effectiveOwnerId(ctx, sandboxId)
  );
  return { ...res, ok: true, policy: res.policy ?? parsed };
}

export async function getSandboxNetworkPolicy(
  ctx: AuthContext,
  sandboxId: string
): Promise<NetworkPolicyResult> {
  requireScope(ctx, "READ");
  const res = await callHost<Partial<NetworkPolicyResult>>(
    "GET",
    `/v1/sandbox/${sandboxId}/network-policy`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId)
  );
  return { ...res, ok: true, policy: res.policy ?? "allow-all" };
}

// Tear down a raw forward. Same capability gate as expose-raw.
export async function unexposeSandboxRawPort(
  ctx: AuthContext,
  sandboxId: string,
  port: number,
  protocol: "udp" | "tcp" = "udp"
): Promise<{ ok: boolean }> {
  requireScope(ctx, "WRITE");
  const res = await callHost<{ ok: boolean }>(
    "POST",
    `/v1/sandbox/${sandboxId}/unexpose-raw`,
    { port, protocol },
    await effectiveOwnerId(ctx, sandboxId)
  );
  await forgetRawForward(sandboxId, port, protocol);
  return res;
}

// hostPort is NOT stable: it comes from a pool and is released when the box is
// destroyed, so it can be re-assigned to somebody else's box. We cache the last
// mapping on the Sandbox row so a caller can show it without a round-trip, but
// the row is a cache — re-expose (idempotent) to get the authoritative value,
// and never hardcode it in docs or UI.
type RawForwardCache = Record<string, { hostPort: number; host?: string; endpoint?: string }>;

const rawKey = (port: number, protocol: string) => `${protocol}:${port}`;

// `requestedPort` es el puerto del guest que pedimos. El host DEBERÍA devolverlo
// en `guestPort`, pero un daemon viejo no lo hace: sin este default la clave
// quedaba `tcp:undefined` y TODOS los forwards TCP de la caja se pisaban entre sí
// — y `forgetRawForward`, que sí usa el puerto del argumento, nunca los borraba.
async function rememberRawForward(sandboxId: string, res: RawForwardResult, requestedPort: number) {
  if (!res?.ok) return;
  try {
    const row = await db.sandbox.findUnique({ where: { sandboxId }, select: { rawForwards: true } });
    if (!row) return; // ephemeral box (no Prisma row) — nothing to cache
    const map = ((row.rawForwards as RawForwardCache) || {}) as RawForwardCache;
    map[rawKey(res.guestPort ?? requestedPort, res.protocol)] = {
      hostPort: res.hostPort,
      host: res.host,
      endpoint: res.endpoint,
    };
    await db.sandbox.update({ where: { sandboxId }, data: { rawForwards: map } });
  } catch (e) {
    console.error("rawForwards cache write failed:", e);
  }
}

async function forgetRawForward(sandboxId: string, port: number, protocol: string) {
  try {
    const row = await db.sandbox.findUnique({ where: { sandboxId }, select: { rawForwards: true } });
    if (!row?.rawForwards) return;
    const map = { ...(row.rawForwards as RawForwardCache) };
    delete map[rawKey(port, protocol)];
    await db.sandbox.update({ where: { sandboxId }, data: { rawForwards: map } });
  } catch (e) {
    console.error("rawForwards cache clear failed:", e);
  }
}

// ─────────────── SSH (llave + forward L4) ───────────────

export interface SandboxSshAccess extends RawForwardResult {
  command: string; // ssh -p <hostPort> root@<host> — listo para copiar
  user: "root";
  // El camino por el 443. Va aquí y no en una llamada aparte porque es lo que hay
  // que entregarle a una persona: el `command` de arriba usa un puerto alto, y un
  // puerto alto no atraviesa la red de una oficina ni una VPN corporativa.
  tunnel: {
    setup: string;
    command: string;
    why: string;
  };
}

// El sshd de la caja es FAIL-CLOSED: sin llave autorizada no arranca, así que
// una caja a la que nadie inyectó nada no tiene superficie SSH ni siquiera
// cerrada. Por eso enableSandboxSsh hace las dos mitades: inyecta la llave y
// reinicia el unit ANTES de pedir el forward.
//
// Varias llaves van separadas por COMA, no por salto de línea: el daemon
// rechaza valores de env con newline y el unit convierte las comas a renglones.
function assertSshKeys(keys: string[]): string {
  if (!keys.length) throw new Error("at least one SSH public key is required");
  for (const k of keys) {
    if (/[\n\r]/.test(k)) throw new Error("SSH keys must not contain newlines — pass them as separate array items");
    if (!/^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-\S+|sk-\S+)\s+\S+/.test(k.trim()))
      throw new Error(`not a public key: ${k.slice(0, 24)}…`);
  }
  return keys.map((k) => k.trim()).join(",");
}

// Habilita SSH en una caja: inyecta las llaves en /app/secrets.env, reinicia
// box-sshd y expone el 22 por L4. Acceso SOLO por llave, como root
// (PasswordAuthentication no). La host key persiste en /app/ssh/, así que el
// fingerprint sobrevive reinicios y resume — el usuario no ve el warning de
// MITM en cada boot.
//
// Sólo templates que declaren el 22 en raw_ports (hoy: ghosty-studio). Un 403
// del expose-raw significa "este template no tiene SSH": es definitivo.
// Devuelve el nombre de la caja si NINGUNA otra del mismo dueño lo comparte; si
// no, el sandboxId. Es lo que decide si el comando que entregamos puede ser corto.
async function uniqueSandboxName(ctx: AuthContext, sandboxId: string): Promise<string> {
  try {
    const all = await listSandboxes(ctx);
    const me = all.find((s) => s.sandboxId === sandboxId);
    if (!me?.name) return sandboxId;
    return all.filter((s) => s.name === me.name).length === 1 ? me.name : sandboxId;
  } catch {
    return sandboxId;
  }
}

export async function enableSandboxSsh(
  ctx: AuthContext,
  sandboxId: string,
  publicKeys: string[]
): Promise<SandboxSshAccess> {
  requireScope(ctx, "WRITE");
  const value = assertSshKeys(publicKeys);
  // El unit reintenta solo (arrancaría en unos segundos con sólo escribir el
  // archivo), pero hacemos el restart explícito para no depender del timing.
  // REEMPLAZA la línea, no la anexa: con `>>` la segunda llamada dejaba dos
  // SSH_AUTHORIZED_KEYS en el archivo, ganaba la última y las llaves anteriores
  // se perdían EN SILENCIO (y el archivo crecía sin fin). También volvía ambiguo
  // el "revocar quitando la llave" que promete la doc.
  //
  // `is-active` al final porque `systemctl restart` sale 0 aunque el servicio
  // muera después: sin comprobarlo devolvíamos un endpoint hacia un sshd caído.
  const r = await execCommand(ctx, sandboxId, {
    command:
      `mkdir -p /app && touch /app/secrets.env && ` +
      `grep -v '^SSH_AUTHORIZED_KEYS=' /app/secrets.env > /app/secrets.env.tmp; ` +
      `echo ${shQuote(`SSH_AUTHORIZED_KEYS=${value}`)} >> /app/secrets.env.tmp && ` +
      `mv /app/secrets.env.tmp /app/secrets.env && ` +
      `systemctl restart box-sshd && systemctl is-active box-sshd`,
    timeoutSeconds: 60,
  });
  if (r.exitCode !== 0)
    throw new Error(`ssh key injection failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`);

  const fwd = await exposeSandboxRawPort(ctx, sandboxId, 22, "tcp");
  const host = fwd.host || SANDBOX_CNAME_TARGET;
  // El nombre resuelve sólo si es inequívoco: `ssh-proxy` falla ante un nombre
  // repetido en vez de elegir, porque entrar a la caja equivocada es peor que no
  // entrar. Si hay duda, se entrega el id.
  const sshHostLabel = await uniqueSandboxName(ctx, sandboxId);
  return {
    ...fwd,
    host,
    endpoint: fwd.endpoint || `${host}:${fwd.hostPort}`,
    user: "root",
    // `command` usa el puerto del pool. Sigue aquí porque funciona y no rompemos a
    // nadie, pero un puerto alto NO atraviesa la red de una oficina ni una VPN
    // corporativa — y eso llega como "no me conecta" desde una red que no se puede
    // reproducir. Por eso se devuelve también el camino por el 443, que es el que
    // hay que entregarle a una persona.
    command: `ssh -o HostKeyAlias=${sandboxId} -p ${fwd.hostPort} root@${host}`,
    tunnel: {
      setup: [
        `npm i -g @easybits.cloud/cli`,
        `easybits login   # or: easybits login - < key.txt`,
        `# in ~/.ssh/config:`,
        `Host *.ghosty`,
        `  ProxyCommand easybits ssh-proxy %h`,
        `  User root`,
      ].join("\n"),
      // Con el NOMBRE si la caja tiene uno: `ssh taller.ghosty` son 15 caracteres
      // contra 46 del id. Va decidido AQUÍ, no en las docs, para que el agente
      // sólo tenga que entregar lo que recibe — pedirle que lo construya es
      // pedirle que se equivoque.
      command: `ssh ${sshHostLabel}.ghosty`,
      why: "Rides 443, so it works from offices and corporate VPNs where a high port silently fails. The tunnel does not authenticate: the SSH session authenticates end-to-end against the box's sshd.",
    },
  };
}

// ─────────────── Túnel SSH (sin puertos) ───────────────

// El túnel entra por el 443 de Caddy y sale al 22 del guest, sin gastar un puerto
// WAN por caja. Existe porque un puerto alto no atraviesa la red de una oficina ni
// una VPN corporativa, y eso llega como "no me conecta" desde una red que no
// podemos ver ni reproducir.
//
// El ticket se firma con HMAC en vez de validarse contra la base de datos porque
// el borde (sandbox-router) no puede resolver un `eb_sk_...` — eso exige sha256 +
// Prisma — y la base de datos no puede estar en el camino crítico de cada
// conexión SSH.
//
// El ticket NO lleva identidad: sólo dice "esta caja, hasta esta hora". Quién
// puede entrar lo decide el `box-sshd` de la caja contra las llaves inyectadas, y
// la sesión SSH se autentica de punta a punta — el túnel sólo mueve bytes opacos.
const SSH_TICKET_TTL_SECONDS = 120;
const SSH_TUNNEL_HOST =
  process.env.SSH_TUNNEL_HOST || "cname.sandboxes.easybits.cloud";

export interface SandboxSshTicket {
  ticket: string;
  url: string;
  expiresAt: string;
}

export async function issueSandboxSshTicket(
  ctx: AuthContext,
  sandboxId: string
): Promise<SandboxSshTicket> {
  requireScope(ctx, "WRITE");
  const secret = process.env.SSH_TICKET_SECRET;
  if (!secret) throw new Error("SSH_TICKET_SECRET not configured; tunnel is disabled");
  // Autoriza igual que cualquier otra operación sobre la caja: 404 si no es tuya
  // ni tienes delegación.
  await effectiveOwnerId(ctx, sandboxId);

  const exp = Math.floor(Date.now() / 1000) + SSH_TICKET_TTL_SECONDS;
  const payload = Buffer.from(JSON.stringify({ sid: sandboxId, exp })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  const ticket = `${payload}.${sig}`;
  return {
    ticket,
    url: `wss://${SSH_TUNNEL_HOST}/_ssh?t=${encodeURIComponent(ticket)}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

// Cierra el forward del 22. La llave sigue inyectada (el sshd queda vivo pero
// inalcanzable desde fuera); para revocar el acceso hay que quitarla de
// /app/secrets.env.
export async function disableSandboxSsh(
  ctx: AuthContext,
  sandboxId: string
): Promise<{ ok: boolean }> {
  return unexposeSandboxRawPort(ctx, sandboxId, 22, "tcp");
}

// ─────────────── Custom domains (CNAME) ───────────────

export interface SandboxDomain {
  domain: string;
  port: number;
}

// DNS targets the customer points their record at. Override via env if the
// edge IP / branded CNAME host ever change.
const SANDBOX_PUBLIC_IP = process.env.SANDBOX_PUBLIC_IP || "54.38.94.14";
const SANDBOX_CNAME_TARGET =
  process.env.SANDBOX_CNAME_TARGET || "cname.sandboxes.easybits.cloud";

export interface DomainDnsRecord {
  type: "A" | "CNAME"; // apex → A, subdomain → CNAME
  name: string; // the record name (the domain itself)
  value: string; // IP (A) or branded host (CNAME)
  note: string;
}

export interface AddDomainResult {
  domain: string;
  port: number;
  url: string;
  cname: string; // legacy: branded CNAME target (kept for back-compat)
  dns: DomainDnsRecord; // the exact record the customer must create
}

// A domain is "apex/root" if it has only two labels (e.g. fancyfiles.app).
// Apex can't use a CNAME (DNS rule), so it needs an A record. Subdomains
// (app.cliente.com) use a CNAME. NOTE: this 2-label heuristic doesn't cover
// multi-part TLDs like co.uk — refine with the public-suffix list if needed.
function isApex(domain: string): boolean {
  return domain.split(".").filter(Boolean).length <= 2;
}

// Attach a custom domain to a sandbox port. Returns the exact DNS record the
// customer must create (`dns`): A→IP for apex, CNAME→branded host for a
// subdomain. Caddy then mints the TLS cert on-demand and serves the sandbox at
// https://<domain>. One domain → one sandbox.
export async function addSandboxDomain(
  ctx: AuthContext,
  sandboxId: string,
  domain: string,
  port: number
): Promise<AddDomainResult> {
  requireScope(ctx, "WRITE");
  domain = domain.toLowerCase().trim();
  const r = await callHost<{ domain: string; port: number; url: string; cname: string }>(
    "POST",
    `/v1/sandbox/${sandboxId}/domain`,
    { domain, port },
    await effectiveOwnerId(ctx, sandboxId)
  );
  const dns: DomainDnsRecord = isApex(domain)
    ? {
        type: "A",
        name: domain,
        value: SANDBOX_PUBLIC_IP,
        note: "Dominio raíz (apex): crea un registro A. El apex no admite CNAME.",
      }
    : {
        type: "CNAME",
        name: domain,
        value: SANDBOX_CNAME_TARGET,
        note: "Subdominio: crea un registro CNAME.",
      };
  return { ...r, dns };
}

// Detach a custom domain from a sandbox.
export async function removeSandboxDomain(
  ctx: AuthContext,
  sandboxId: string,
  domain: string
): Promise<{ ok: boolean }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: boolean }>(
    "DELETE",
    `/v1/sandbox/${sandboxId}/domain`,
    { domain },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// List the custom domains attached to a sandbox (read from its metadata).
export async function listSandboxDomains(
  ctx: AuthContext,
  sandboxId: string
): Promise<SandboxDomain[]> {
  requireScope(ctx, "READ");
  const sb = await callHost<SandboxRecord>(
    "GET",
    `/v1/sandbox/${sandboxId}`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId)
  );
  const md = sb.metadata ?? {};
  return Object.entries(md)
    .filter(([k]) => k.startsWith("domain:"))
    .map(([k, v]) => ({ domain: k.slice("domain:".length), port: parseInt(v, 10) }));
}

export interface DomainVerification {
  domain: string;
  ready: boolean; // true once it resolves AND serves over TLS
  dns: { resolved: boolean; cname?: string[] };
  https: { ok: boolean; status?: number; error?: string };
  hint: string;
}

// Verify a custom domain after the customer set their CNAME: checks DNS resolves
// and that https://<domain> serves with a valid cert (which also confirms Caddy
// minted the on-demand cert and routing works). Lets the agent tell the user
// "ya quedó" vs "falta el CNAME / espera la propagación".
/**
 * ¿El dominio ya apunta a nosotros? Sólo DNS y con tope de tiempo, para la lista de sitios:
 * el chequeo completo (`verifySandboxDomain`, HTTPS con 8 s) sería demasiado lento por tarjeta.
 * Un dominio que no apunta aquí no puede ser el nombre del sitio: la tarjeta lo presentaba
 * como tal y la liga no abría nada.
 */
export async function domainPointsHere(domain: string, ms = 1500): Promise<boolean> {
  const check = (async () => {
    const cname = await dns.resolveCname(domain).catch(() => [] as string[]);
    if (cname.some((c) => c.replace(/\.$/, "").toLowerCase() === SANDBOX_CNAME_TARGET)) return true;
    const a = await dns.resolve4(domain).catch(() => [] as string[]);
    return a.includes(SANDBOX_PUBLIC_IP);
  })();
  const timeout = new Promise<boolean>((r) => setTimeout(() => r(false), ms));
  return Promise.race([check, timeout]);
}

export async function verifySandboxDomain(
  ctx: AuthContext,
  domain: string
): Promise<DomainVerification> {
  requireScope(ctx, "READ");
  domain = domain.toLowerCase().trim();

  let resolved = false;
  let cname: string[] | undefined;
  try {
    resolved = (await dns.resolve4(domain).catch(() => [])).length > 0;
    cname = await dns.resolveCname(domain).catch(() => undefined);
    if (cname?.length) resolved = true;
  } catch {
    /* resolved stays false */
  }

  let https: DomainVerification["https"] = { ok: false };
  try {
    const res = await fetch(`https://${domain}/`, {
      signal: AbortSignal.timeout(8000),
      redirect: "manual",
    });
    https = { ok: true, status: res.status };
  } catch (e) {
    https = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  const ready = https.ok;
  const hint = ready
    ? "El dominio ya sirve correctamente."
    : !resolved
      ? "El DNS no resuelve aún: crea el CNAME hacia cname.sandboxes.easybits.cloud y espera la propagación (puede tardar minutos)."
      : "El DNS resuelve pero aún no sirve: el certificado TLS se emite en el primer acceso. Reintenta en ~30s y verifica que el sandbox esté running con el puerto sirviendo.";

  return { domain, ready, dns: { resolved, cname }, https, hint };
}

// ─────────────── Background processes ───────────────

export interface BgStartResult {
  execId: string;
  status: string;
}

export interface BgStatusResult {
  status: "running" | "exited";
  exitCode?: number;
  stdout: string;
  stderr: string;
  startedAt: string;
}

// Start a long-running command in the background (returns immediately with an
// execId). Poll with execBackgroundStatus; stop with execBackgroundKill. Use for
// servers/dev processes — pair with exposeSandboxPort to reach them.
export async function execBackground(
  ctx: AuthContext,
  sandboxId: string,
  params: { command: string; cwd?: string; env?: Record<string, string> }
): Promise<BgStartResult> {
  requireScope(ctx, "WRITE");
  return callHost<BgStartResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/exec/background`,
    { command: params.command, cwd: params.cwd, env: params.env },
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export interface BgProcessInfo {
  execId: string;
  command: string;
  cwd?: string;
  status: "running" | "exited";
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  pid: number;
  pgid: number;
  stdoutBytes: number;
  stderrBytes: number;
  logsExpired?: boolean;
}

export interface BgListResult {
  count: number;
  processes: BgProcessInfo[];
}

// Lista los procesos en background de la caja. Es la salida de emergencia
// cuando se perdió el execId: sin esto, un proceso vivo queda inalcanzable.
// Devuelve tamaños, no cuerpos — para los logs está execBackgroundStatus.
export async function execBackgroundList(
  ctx: AuthContext,
  sandboxId: string
): Promise<BgListResult> {
  requireScope(ctx, "READ");
  return callHost<BgListResult>(
    "GET",
    `/v1/sandbox/${sandboxId}/exec/background`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export async function execBackgroundStatus(
  ctx: AuthContext,
  sandboxId: string,
  execId: string
): Promise<BgStatusResult> {
  requireScope(ctx, "READ");
  return callHost<BgStatusResult>(
    "GET",
    `/v1/sandbox/${sandboxId}/exec/background/${encodeURIComponent(execId)}`,
    undefined,
    await effectiveOwnerId(ctx, sandboxId)
  );
}

export interface BgKillResult {
  ok: true;
  status?: "running" | "exited";
  exitCode?: number;
  signal?: "SIGTERM" | "SIGKILL";
  alreadyExited?: boolean;
}

// Mata el GRUPO de procesos, no solo el shell: SIGTERM, gracia, SIGKILL. Matar
// algo ya terminado devuelve ok:true con alreadyExited — nunca un error, porque
// el patrón documentado llama kill sin comprobar antes si terminó.
export async function execBackgroundKill(
  ctx: AuthContext,
  sandboxId: string,
  execId: string,
  opts?: { graceSeconds?: number }
): Promise<BgKillResult> {
  requireScope(ctx, "WRITE");
  const q =
    opts?.graceSeconds !== undefined
      ? `?graceSeconds=${encodeURIComponent(String(opts.graceSeconds))}`
      : "";
  return callHost<BgKillResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/exec/background/${encodeURIComponent(execId)}/kill${q}`,
    {},
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// ─────────────── Persistent Jupyter kernel ───────────────

export interface CellResult {
  type: string; // mime, e.g. "text/plain", "image/png", "text/html"
  data: string;
}

export interface RunCellResult {
  stdout: string;
  stderr: string;
  results: CellResult[];
  error?: { ename: string; evalue: string; traceback: string[] } | null;
}

// Execute a cell in the sandbox's persistent Jupyter kernel (state survives
// across calls). Requires the `code-interpreter` template. Returns stdout/stderr,
// rich results (incl. image/png charts), and any error.
export async function runCell(
  ctx: AuthContext,
  sandboxId: string,
  params: { code: string; timeoutSeconds?: number }
): Promise<RunCellResult> {
  requireScope(ctx, "WRITE");
  const timeoutSeconds = Math.min(params.timeoutSeconds ?? 120, 600);
  return callHost<RunCellResult>(
    "POST",
    `/v1/sandbox/${sandboxId}/run-cell`,
    { code: params.code, timeoutSeconds },
    await effectiveOwnerId(ctx, sandboxId),
    (timeoutSeconds + 15) * 1000
  );
}

export async function kernelRestart(
  ctx: AuthContext,
  sandboxId: string
): Promise<{ ok: true }> {
  requireScope(ctx, "WRITE");
  return callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${sandboxId}/kernel/restart`,
    {},
    await effectiveOwnerId(ctx, sandboxId)
  );
}

// ─────────────── Templates catalog ───────────────

export async function listTemplates(
  ctx: AuthContext,
  params: { tier?: TemplateInfo["tier"] } = {}
): Promise<TemplateInfo[]> {
  requireScope(ctx, "READ");
  const qs = params.tier ? `?tier=${encodeURIComponent(params.tier)}` : "";
  const out = await callHost<{ templates: TemplateInfo[] }>(
    "GET",
    `/v1/templates${qs}`,
    undefined,
    ctx.user.id
  );
  return out.templates;
}

// Una llamada agente→servicio registrada por el service-mesh (solo metadata).
export interface SvcUsageRecord {
  ts: string;
  caller: string;
  owner: string;
  sandbox: string;
  svc: string;
  path: string;
  status: number;
  ms: number;
  cost: string; // X-Cost-Unit, ej "audioSeconds=6.68"
}

// Trazas del service-mesh, owner-scoped (callHost manda X-Easybits-Owner =
// ctx.user.id, así el host filtra a las llamadas de los agentes del tenant).
export async function listSvcUsage(
  ctx: AuthContext,
  params: { svc?: string } = {}
): Promise<SvcUsageRecord[]> {
  requireScope(ctx, "READ");
  const qs = params.svc ? `?svc=${encodeURIComponent(params.svc)}` : "";
  const out = await callHost<{ usage: SvcUsageRecord[] }>(
    "GET",
    `/v1/usage${qs}`,
    undefined,
    ctx.user.id
  );
  return out.usage;
}

// Instancia de servicio "dumb" del tenant corriendo (caja whisper/piper/kokoro/
// libsql, sufijo "-svc"). La UI lo usa para saber qué servicios ya están en la
// flota y NO ofrecerlos como "lanzar".
export interface SvcInstance {
  sandboxId: string;
  template: string;
  status: string;
  name: string | null;
}

export async function listSvcInstances(ctx: AuthContext): Promise<SvcInstance[]> {
  requireScope(ctx, "READ");
  // GET /v1/sandbox está owner-scopeado por X-Easybits-Owner → las cajas del tenant.
  const out = await callHost<any[]>("GET", "/v1/sandbox", undefined, ctx.user.id);
  const arr = Array.isArray(out) ? out : [];
  return arr
    .filter(
      (s) => typeof s?.template === "string" && s.template.endsWith("-svc") && s.status === "running"
    )
    .map((s) => ({ sandboxId: s.sandboxId, template: s.template, status: s.status, name: s.name ?? null }));
}

// In-process cache of the catalog, 60s TTL. Catalog only changes on a
// sandbox-host redeploy + yaml update; rapid agent_create calls shouldn't
// pay a network round-trip per request.
let templatesCache: { tpls: TemplateInfo[]; expiresAt: number } | null = null;

export async function resolveTemplate(
  ctx: AuthContext,
  name: SandboxTemplate
): Promise<TemplateInfo> {
  if (!templatesCache || Date.now() > templatesCache.expiresAt) {
    templatesCache = {
      tpls: await listTemplates(ctx),
      expiresAt: Date.now() + 60_000,
    };
  }
  const tpl = templatesCache.tpls.find((t) => t.name === name);
  if (!tpl) throw new Error(`Unknown template: ${name}`);
  return tpl;
}

// validateRequiredEnv: cruza el contrato del template con lo que llega.
// Sigue dos reglas:
//   1. Cada EnvSpec con `required: true` debe estar presente en `env`.
//   2. Caso especial Goose (oneOf): si `GOOSE_PROVIDER=anthropic` exige
//      ANTHROPIC_API_KEY; si `=openai` exige OPENAI_API_KEY. (Ad-hoc por
//      ahora — hasta que el schema soporte `required_if` genérico.)
function validateRequiredEnv(
  tpl: TemplateInfo,
  env: Record<string, string>
): void {
  const missing: string[] = [];
  for (const spec of tpl.requiredEnv ?? []) {
    if (spec.required && !(env[spec.name]?.trim())) {
      missing.push(spec.name);
    }
  }
  if (tpl.name === "goose") {
    const provider = env.GOOSE_PROVIDER || "anthropic";
    const need =
      provider === "anthropic"
        ? "ANTHROPIC_API_KEY"
        : provider === "openai"
        ? "OPENAI_API_KEY"
        : null;
    if (need && !env[need]?.trim() && !missing.includes(need)) {
      missing.push(need);
    }
  }
  // chat-anthropic + openclaw accept ANTHROPIC_API_KEY OR ANTHROPIC_AUTH_TOKEN.
  // Managed mode (spawnAutonomous) injects AUTH_TOKEN when the host key
  // is OAuth (sk-ant-oat...) — strict required_env would reject this.
  if (tpl.name === "chat-anthropic" || tpl.name === "openclaw") {
    if (env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()) {
      const idx = missing.indexOf("ANTHROPIC_API_KEY");
      if (idx >= 0) missing.splice(idx, 1);
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required env for template "${tpl.name}": ${missing.join(", ")}`
    );
  }
}

// ─────────────── Persistent agent lifecycle ───────────────

export interface AgentEndpoint {
  ok: true;
  agentUrl: string;
  healthUrl: string;
  unit?: string;
  port?: number;
}

/**
 * El env de la caja es un EnvironmentFile de systemd: sandbox-host rechaza el arranque si un
 * valor trae \n («env value for SYSTEM_PROMPT contains newline»). Un prompt multilínea (lo
 * normal: un PROMPT.md) llegaba por dos caminos: el create con `SYSTEM_PROMPT` en el env (el
 * agente nacía sin arrancar) y el PATCH del prompt, que lo guarda en `spawnEnv` para el revive
 * (desde ahí fallaban restart, `mcp set` y el revive; medido con la CLI 2026-09-28).
 * Se siembra como archivo —lo mismo que haría el launcher, sólo si falta: el archivo manda
 * una vez creado— y se quita del env. Un prompt de un renglón sigue su camino de siempre.
 */
async function seedMultilinePrompt(
  ctx: AuthContext,
  sandboxId: string,
  env: Record<string, string>
): Promise<Record<string, string>> {
  const prompt = env.SYSTEM_PROMPT;
  if (typeof prompt !== "string" || !/[\r\n]/.test(prompt)) return env;
  const { SYSTEM_PROMPT: _p, SYSTEM_PROMPT_MODE: mode, ...rest } = env;
  const b64 = Buffer.from(prompt, "utf8").toString("base64");
  const modeCmd =
    mode === "append" || mode === "replace"
      ? ` && { [ -f ${AGENT_PROMPT_MODE_FILE} ] || echo ${mode} > ${AGENT_PROMPT_MODE_FILE}; }`
      : "";
  await execCommand(ctx, sandboxId, {
    command: `mkdir -p /data/agent && { [ -f ${AGENT_PROMPT_FILE} ] || echo ${shQuote(b64)} | base64 -d > ${AGENT_PROMPT_FILE}; }${modeCmd}`,
    timeoutSeconds: 30,
  });
  return rest;
}

export async function startAgent(
  ctx: AuthContext,
  sandboxId: string,
  params: {
    env: Record<string, string>;
    port?: number;
    healthPath?: string;
    timeoutSeconds?: number;
    unit?: string;
    envFile?: string;
  }
): Promise<AgentEndpoint> {
  requireScope(ctx, "WRITE");
  const env = await seedMultilinePrompt(ctx, sandboxId, params.env);
  return callHost<AgentEndpoint>(
    "POST",
    `/v1/sandbox/${sandboxId}/agent/start`,
    {
      env,
      port: params.port,
      healthPath: params.healthPath,
      timeoutSeconds: params.timeoutSeconds ?? 30,
      unit: params.unit,
      envFile: params.envFile,
    },
    ctx.user.id
  );
}

// Provision a runtime template (e.g. ghostyclaw) on a box that was created via
// the MACHINE path (createPermanent), giving it the same env-injection +
// runtime-start that the Agent path does — so a permanent Sandbox can host a
// configured agent runtime WITHOUT a db.agent row. Waits for the VM, writes the
// env file + starts the unit (host /agent/start), and for ghostyclaw polls
// /chat/ready. Throws on failure (caller logs / marks status). Templates without
// an `agent` spec are a no-op.
export async function provisionRuntime(
  ctx: AuthContext,
  sandboxId: string,
  template: SandboxTemplate,
  env: Record<string, string>
): Promise<void> {
  const tpl = await resolveTemplate(ctx, template);
  if (!tpl.agent) return; // plain machine, no managed runtime to start
  // The admin API (:8787) MUST bind 0.0.0.0, not its 127.0.0.1 default — else the
  // host-side admin passthrough (pairing/CLAUDE.md) can't reach it. Force it for
  // ghostyclaw so a fresh machine is pairable without manual fixup.
  if (template === "ghostyclaw" && !env.NANOCLAW_ADMIN_HOST) {
    env.NANOCLAW_ADMIN_HOST = "0.0.0.0";
  }
  validateRequiredEnv(tpl, env);
  await waitUntilRunning(ctx, sandboxId, { timeoutMs: 60_000 });
  await startAgent(ctx, sandboxId, {
    env,
    port: tpl.agent.port,
    healthPath: tpl.agent.health_path,
    unit: tpl.agent.unit,
    envFile: tpl.agent.env_file,
  });
  if (template === "ghostyclaw") {
    const token = env.NANOCLAW_ADMIN_TOKEN || "";
    const ready = await pollGhostyclawReady(ctx, sandboxId, token);
    if (!ready) {
      throw new Error("ghostyclaw not ready after 10min (agent image build likely failed)");
    }
  }
}

// Flagship agent templates that expose an in-VM admin API (:8787) and thus
// support the admin passthrough (WhatsApp pairing, CLAUDE.md CRUD). This is an
// agent-runtime capability — NOT a generic machine feature. Extend as new
// flagship agents land (rust-ghosty, etc.). A plain machine (ubuntu/node/…) has
// no admin API and is rejected even if it somehow carries an adminToken.
const ADMIN_PASSTHROUGH_TEMPLATES = new Set<string>(["ghostyclaw"]);

// Admin passthrough to a flagship agent machine's in-VM admin API (:8787) — the
// Sandbox-surface twin of agent-admin.ts, for WhatsApp pairing (/admin/whatsapp/*)
// + CLAUDE.md CRUD. Gated to ADMIN_PASSTHROUGH_TEMPLATES. Authz via
// effectiveOwnerId (owner OR "machines" delegate → 404). Bearer = box adminToken.
export async function sandboxAdmin(
  ctx: AuthContext,
  sandboxId: string,
  params: { method?: string; path: string; body?: unknown }
): Promise<unknown> {
  requireScope(ctx, "WRITE");
  if (!params.path || !params.path.startsWith("/admin/")) {
    throw new Response(JSON.stringify({ error: "path must start with /admin/" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  }
  const ownerId = await effectiveOwnerId(ctx, sandboxId); // owner or delegate, else 404
  const row = await db.sandbox.findUnique({
    where: { sandboxId },
    select: { adminToken: true, template: true },
  });
  if (!row?.template || !ADMIN_PASSTHROUGH_TEMPLATES.has(row.template)) {
    throw new Response(
      JSON.stringify({ error: "AdminNotSupported", message: "Este sandbox no es un agente insignia con admin API (pairing/CLAUDE.md no aplican)." }),
      { status: 403, headers: { "content-type": "application/json" } }
    );
  }
  if (!row?.adminToken) {
    throw new Response(
      JSON.stringify({ error: "NoAdminToken", message: "Este sandbox no tiene admin token (no es un runtime gestionado)." }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  const proxyBody = {
    port: 8787,
    path: params.path,
    method: params.method ?? "GET",
    headers: { Authorization: `Bearer ${row.adminToken}`, Accept: "application/json" },
    rawBody: params.body !== undefined ? params.body : "",
  };
  return callHost<unknown>("POST", `/v1/sandbox/${sandboxId}/agent/message`, proxyBody, ownerId);
}

// High-level: spawn sandbox + wait running + start agent runtime + persist Agent
// row + return public handles. Distinct from `agent_run` (Claude one-shot
// managed) — this returns a long-lived agent reachable at agentUrl + an
// embedToken that can authenticate browser requests without exposing the
// owner's API key.
export interface CreatedAgent {
  agentId: string;
  embedToken: string;
  sandboxId: string;
  agentUrl: string;
  healthUrl: string;
  template: SandboxTemplate;
  expiresAt: Date | null;
  /** Comando copy-paste para chatear desde la terminal con ghosty-tui (solo templates de chat web SSE). */
  tuiCommand?: string;
}

// Templates que sirven el chat web SSE (POST /message) — los únicos a los que
// la CLI ghosty-tui (https://github... /Users/bliss/ghosty-tui) puede hablarle.
// Daemons (ghostyclaw/openclaw, WhatsApp) y workstations computer-* no entran:
// mostrarles un comando de chat por terminal sería engañoso.
const SSE_CHAT_TEMPLATES = new Set<string>([
  "rust-ghosty",
  "ghosty-gc",
  "open-ghosty",
  "lang-ghosty",
  "cagent-ghosty",
  "ghosty-lite",
]);

/** Comando listo para pegar que abre un chat de terminal contra el agente. */
function tuiCommandFor(template: string, agentId: string, embedToken: string): string | undefined {
  if (!SSE_CHAT_TEMPLATES.has(template)) return undefined;
  return `ghosty-tui --agent ${agentId} --token ${embedToken}`;
}

// Templates cuyo cerebro arma el MCP `easybits` a partir de EASYBITS_API_KEY (y, en
// Code Mode, pega a la REST API v2 con EASYBITS_BASE_URL). SIN la key el runtime NO
// registra el server → el agente se queda sin NINGUNA tool de EasyBits y su
// EASYBITS_TOOL_GROUP/buckets quedan inertes, aunque la app se los mande por turno.
// Vivía duplicado en 3 ramas por template (y faltaba entero en codex-worker, que por
// eso arrancaba mudo de tools); una sola lista evita que el próximo motor lo repita.
const EASYBITS_TOOLED_TEMPLATES = new Set<string>([
  "claude-worker",
  "codex-worker",
  "gemini-worker",
  "ghosty-gc",
  "ghosty-lite",
  "open-ghosty",
  "lang-ghosty",
  "rust-ghosty",
  "cagent-ghosty",
]);

// Los workers de la FLOTA son always-on y su llave ES su acceso a las tools: si el
// dueño no tiene una en el vault se MINTEA persistente con sus scopes. Los demás
// templates se quedan en solo-vault (comportamiento previo): sin key corren con sus
// tools locales, que es aceptable para ellos y evita minteos sorpresa.
const EASYBITS_MINTING_TEMPLATES = new Set<string>([
  "claude-worker",
  "codex-worker",
  "gemini-worker",
  "ghosty-gc",
  // ghosty-lite: la EASYBITS_API_KEY es a la vez su cerebro (provider `easybits` →
  // proxy medido) y su acceso al MCP. Sin ella arranca mudo Y sin LLM, así que se
  // mintea igual que un worker de flota.
  "ghosty-lite",
]);

async function injectEasybitsAccess(
  ctx: AuthContext,
  params: { template: SandboxTemplate; name?: string },
  env: Record<string, string>
): Promise<void> {
  // Base de la REST API v2 para Code Mode. Se inyecta siempre (inofensivo); el grupo
  // lean se activa per-fleet-agent vía persona.env.EASYBITS_TOOL_GROUP = "scripting".
  if (!env.EASYBITS_BASE_URL) {
    env.EASYBITS_BASE_URL = (
      process.env.BASE_URL ||
      process.env.EASYBITS_URL ||
      process.env.SITE_URL ||
      "https://www.easybits.cloud"
    ).replace(/\/$/, "");
  }
  if (env.EASYBITS_API_KEY) return; // el env del caller siempre gana
  const ebKey = await getSecretValue(ctx.user.id, "EASYBITS_API_KEY").catch(() => null);
  if (ebKey) {
    env.EASYBITS_API_KEY = ebKey;
    return;
  }
  if (!EASYBITS_MINTING_TEMPLATES.has(params.template)) return;
  // Mint UNA vez y guardarla en el vault como EASYBITS_API_KEY: el siguiente spawn
  // (recycle, cold boot) la reusa por la rama de arriba. Antes se minteaba una key
  // nueva por cada spawn y nunca se revocaba — 469 keys ACTIVE huérfanas en 3
  // semanas (222 solo de tania-0), todas con WRITE/DELETE vivas para siempre.
  const minted = await createApiKey(ctx.user.id, {
    name: `${params.template}-${params.name || "fleetAgent"}`,
    scopes: ctx.scopes,
  });
  await createSecret(ctx.user.id, { name: "EASYBITS_API_KEY", value: minted.raw }).catch(() => {});
  env.EASYBITS_API_KEY = minted.raw;
}


// ─────────────── ACP agents: stable identity ───────────────
//
// Un agente `protocol: "acp"` (goose / ghosty-lite) se habla por WebSocket DESDE FUERA
// (Ghosty Teams, un editor). La URL de `expose()` lleva el sandboxId dentro, así que
// recrear la caja invalidaba todo lo que la había guardado: el agente quedaba `lost`
// para siempre y el cliente veía un 404. Ahora la identidad es el AGENTE, no la caja:
//   - dominio fijo `acp-<agentId>.<dominio>` (el router del host lo sigue de caja en caja)
//   - `persistent + suspendOnIdle`: duerme en vez de morir al vencer el TTL
//   - `spawnEnv` cifrado en la fila, para poder VOLVER A LEVANTARLA con el mismo env
//   - `ensureAgentBox()`: recrea sobre la MISMA fila cuando el host ya no la tiene
const ACP_PUBLIC_DOMAIN = process.env.SANDBOX_PUBLIC_DOMAIN || "sandboxes.easybits.cloud";
// Cuánto ocio aguanta antes de DORMIRSE (no de morir: con `suspendOnIdle` se suspende y el
// siguiente mensaje la despierta en ~1s; morir es cosa del hard TTL, 30 días).
//
// 2h y no 15min porque un cliente ACP se conecta por WEBSOCKET: al suspenderse se le cae el
// socket, y reconectar a media sesión es fricción que el usuario ve. Con 15 minutos, una
// clase o una sesión de trabajo con pausas se cortaba sola. El coste es RAM retenida más
// tiempo — no cupo: una caja dormida ya cuenta en el budget igual que una viva.
const ACP_IDLE_SECONDS = 2 * 3600;
const ACP_HARD_TTL_SECONDS = 30 * 24 * 3600;

export function acpHostFor(agentId: string): string {
  return `acp-${agentId}.${ACP_PUBLIC_DOMAIN}`;
}

export function acpWsUrlFor(agentId: string, messagePath = "/acp"): string {
  return `wss://${acpHostFor(agentId)}${messagePath}`;
}

// Fija el dominio estable de un agente ACP sobre su caja actual. Idempotente: el host
// mueve el dominio si ya apuntaba a otra caja (es justo lo que hace posible el revive).
async function bindAcpDomain(ctx: AuthContext, agentId: string, sandboxId: string, port: number): Promise<void> {
  await exposeSandboxPort(ctx, sandboxId, port);
  await callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${sandboxId}/domain`,
    { domain: acpHostFor(agentId), port },
    ctx.user.id
  );
}

// Bring-up de un runtime de agente sobre una caja YA creada: espera la VM, arranca el
// unit con el env, siembra archivos, hace el handshake ACP y publica puertos. Devuelve
// los campos que van a la fila. Lo comparten `createAgent` (caja nueva) y
// `ensureAgentBox` (caja recreada sobre una fila existente).
async function bringUpAgentRuntime(
  ctx: AuthContext,
  args: {
    agentId: string;
    sandboxId: string;
    template: SandboxTemplate;
    tpl: Awaited<ReturnType<typeof resolveTemplate>>;
    env: Record<string, string>;
    embedToken: string;
    protocol: string;
    port: number;
    messagePath: string;
    seedFiles?: Array<{ name: string; contentBase64: string }>;
    /** ACP: MCP servers a declarar en session/new (aún con `$secret:` sin resolver). */
    mcpServers?: AcpMcpServer[];
  }
): Promise<{
  agentUrl: string;
  acpSessionId: string | null;
  acpTransportSessionId: string | null;
  desktopUrl: string | null;
  terminalUrl: string | null;
}> {
  const { sandboxId, template, tpl, env, protocol, port, messagePath } = args;
  await waitUntilRunning(ctx, sandboxId, { timeoutMs: 30_000 });
  // eb.compute: inyecta una ComputeKey como OPENAI_API_KEY para que el
  // código del agente llame al LLM managed sin traer su propia key.
  // Acotado a harnesses de EJECUCIÓN DE CÓDIGO — los chat runtimes
  // (chat-openai/ghostyclaw/openclaw) tienen su propia auth de LLM y no
  // deben ser redirigidos al gateway. BYOK gana (skip si ya hay key).
  void COMPUTE_AUTOINJECT_TEMPLATES; // eb.compute retirado (14-dic-2026): sin ComputeKey.
  const ep = await startAgent(ctx, sandboxId, {
    env,
    port: tpl.agent?.port,
    healthPath: tpl.agent?.health_path,
    unit: tpl.agent?.unit,
    envFile: tpl.agent?.env_file,
  });
  // Sembrar archivos de conocimiento en el workspace (drop del form). La VM ya está
  // running y el runtime creó /data/workspace. Best-effort: un archivo que falle no
  // aborta el spawn. El agente (CodeWhale) los consulta con sus tools.
  if (args.seedFiles?.length) {
    for (const f of args.seedFiles) {
      const safe =
        (f.name || "archivo").replace(/[/\\]/g, "_").replace(/^\.+/, "").slice(0, 120) ||
        "archivo";
      try {
        await writeFile(ctx, sandboxId, {
          path: `/data/workspace/${safe}`,
          content: f.contentBase64,
          encoding: "base64",
        });
      } catch (e) {
        console.error(`seed file "${safe}" failed for agent ${args.agentId}:`, e);
      }
    }
  }
  let acpSessionId: string | null = null;
  let acpTransportSessionId: string | null = null;
  let agentUrl = ep.agentUrl;
  if (protocol === "acp") {
    // El env del bring-up trae el token (createAgent lo garantiza para ACP; reviveAgentBox
    // lo trae del spawnEnv descifrado), así que aquí no hace falta volver a leer la fila.
    const handshake = await runAcpHandshake(
      sandboxId,
      ctx.user.id,
      port,
      messagePath,
      args.env.ACP_AGENT_TOKEN,
      args.mcpServers?.length
        ? await expandAcpMcpSecrets(args.mcpServers, ctx.user.id)
        : []
    );
    acpSessionId = handshake.acpSessionId;
    acpTransportSessionId = handshake.acpTransportSessionId;
    // La URL que se enseña y se guarda es la ESTABLE. Si el dominio falla, el agente
    // sigue running pero con la URL de la caja: se dice en el log, no se tumba el spawn.
    try {
      await bindAcpDomain(ctx, args.agentId, sandboxId, port);
      agentUrl = acpWsUrlFor(args.agentId, messagePath);
    } catch (e) {
      console.error(`acp domain bind failed for agent ${args.agentId}:`, e);
    }
  }
  // Ghostyclaw-specific readiness: poll /chat/ready until docker+agent
  // image are both up (up to 10 min, covers worst-case first-boot agent
  // image build). UI input stays disabled while status=="building".
  if (template === "ghostyclaw") {
    const ready = await pollGhostyclawReady(ctx, sandboxId, args.embedToken);
    if (!ready) {
      throw new Error("ghostyclaw not ready after 10min (agent image build likely failed)");
    }
  }
  // Desktop templates: expón :6080 (websockify/noVNC) y guarda la URL
  // pública. Best-effort — si falla, el agente sigue running sin desktop.
  let desktopUrl: string | null = null;
  if (DESKTOP_TEMPLATES.has(template)) {
    try {
      const exposed = await exposeSandboxPort(ctx, sandboxId, 6080);
      desktopUrl = `${exposed.url}/vnc.html?autoconnect=true&resize=remote`;
    } catch (e) {
      console.error(`expose 6080 (desktop) failed for ${sandboxId}:`, e);
    }
  }
  // Terminal web (ttyd→tmux en :7681). ttyd corre sin basic-auth (el iframe no
  // puede pasar credenciales en la URL → 401); el subdominio capability es la
  // auth, igual que el noVNC del escritorio.
  let terminalUrl: string | null = null;
  if (TERMINAL_TEMPLATES.has(template)) {
    try {
      const exposed = await exposeSandboxPort(ctx, sandboxId, 7681);
      terminalUrl = exposed.url;
    } catch (e) {
      console.error(`expose 7681 (terminal) failed for ${sandboxId}:`, e);
    }
  }
  return { agentUrl, acpSessionId, acpTransportSessionId, desktopUrl, terminalUrl };
}


// Env FINAL de una caja de agente: el del caller + lo que el template exige (tokens
// internos, credenciales del vault, acceso a EasyBits). Se extrajo de createAgent para
// que un RESUME pueda recomputarlo con el MISMO embedToken de la fila y reescribirlo
// en el guest (refreshAgentEnv): rotar una credencial o cambiar el modelo ya no exige
// reciclar la caja. Idempotente: todo lo que mintea consulta el vault primero.
export async function prepareAgentEnv(
  ctx: AuthContext,
  params: {
    template: SandboxTemplate;
    env: Record<string, string>;
    name?: string;
    mcpServers?: AcpMcpServer[];
  },
  embedToken: string
): Promise<Record<string, string>> {
  const env = { ...params.env };
  // Zona horaria del negocio (CDMX) por default. Sin esto la VM hereda la TZ del
  // host (UTC en el bare-metal) y el cerebro razona con la hora equivocada. Origen
  // canónico: cubre todos los callers (MCP agent_create, POST /api/v2/agents, panel).
  // El caller puede sobreescribir pasando TZ explícito. Requiere tzdata en el rootfs
  // para runtimes Rust/Go (Node trae ICU); ver templates/*/Dockerfile.
  if (!env.TZ) env.TZ = "America/Mexico_City";
  if (params.template === "openclaw") {
    env.OPENCLAW_GATEWAY_TOKEN = embedToken;
  }
  if (params.template === "ghostyclaw") {
    env.NANOCLAW_ADMIN_TOKEN = embedToken;
  }
  // ghosty-lite / open-ghosty / lang-ghosty / rust-ghosty serve /admin/whatsapp/*
  // gated by ADMIN_TOKEN; the UI's admin proxy sends the embedToken as Bearer, so match.
  if (
    params.template === "ghosty-lite" ||
    params.template === "open-ghosty" ||
    params.template === "lang-ghosty" ||
    params.template === "rust-ghosty" ||
    params.template === "ghosty-gc" ||
    params.template === "claude-worker" ||
    params.template === "cagent-ghosty" ||
    params.template === "computer-ghosty" ||
    params.template === "computer-ghosty-gemini" ||
    params.template === "livekit-svc"
  ) {
    env.ADMIN_TOKEN = embedToken;
  }
  // claude-worker (cerebro Claude Agent SDK, tarifa plana con OAuth Max del DUEÑO,
  // no proxy medido). El OAuth llega por fleetAgent.persona.env (CLAUDE_CODE_OAUTH_TOKEN);
  // si no viene, se resuelve del vault del dueño. GOTCHA: el Claude CLI corre como
  // root dentro de la VM → exige IS_SANDBOX=1 o sale exit 1.
  if (params.template === "claude-worker") {
    if (!env.IS_SANDBOX) env.IS_SANDBOX = "1";
    if (!env.CLAUDE_CODE_OAUTH_TOKEN) {
      const oauth = await getSecretValue(ctx.user.id, "CLAUDE_CODE_OAUTH_TOKEN").catch(() => null);
      if (oauth) env.CLAUDE_CODE_OAUTH_TOKEN = oauth;
    }
    // EASYBITS_BASE_URL + EASYBITS_API_KEY los resuelve injectEasybitsAccess (abajo,
    // común a todos los templates con tools de EasyBits).
    // FORMMY_SECRET_KEY: hasta ahora sólo llegaba al env del PROCESO HIJO del MCP de
    // formmy, no al del worker — así que un script del agente (Code Mode / una skill)
    // no podía registrar en el CRM aunque el conector estuviera conectado. Se inyecta
    // sólo si el dueño ya la tiene en su vault (nunca se mintea desde acá).
    if (!env.FORMMY_SECRET_KEY) {
      const fk = await getSecretValue(ctx.user.id, "FORMMY_SECRET_KEY").catch(() => null);
      if (fk) {
        env.FORMMY_SECRET_KEY = fk;
        if (!env.FORMMY_API_URL) env.FORMMY_API_URL = "https://formmy.app";
      }
    }
  }
  // livekit-svc (self-hosted recording studio): the LiveKit SFU and the box's
  // own token minting share ONE key pair, both internal to the VM. Generate it
  // so the studio is one-click — the user never pastes LiveKit creds. Caller
  // env wins (e.g. to pin a known pair). ADMIN_TOKEN above gates /admin/recording*.
  if (params.template === "livekit-svc") {
    if (!env.LK_API_KEY) env.LK_API_KEY = "lk_" + randomBytes(8).toString("hex");
    if (!env.LK_API_SECRET) env.LK_API_SECRET = randomBytes(32).toString("hex");
    // Para que el botón "Detener" de la sala suba la grabación a los Files del
    // dueño (permanente). El box notifica acá con su ADMIN_TOKEN (= embedToken).
    if (!env.EASYBITS_INGEST_URL) env.EASYBITS_INGEST_URL = "https://www.easybits.cloud/api/v2/studio/ingest";
  }
  // (open-ghosty / lang-ghosty / rust-ghosty / cagent-ghosty también arman el MCP de
  // easybits desde EASYBITS_API_KEY — lo resuelve injectEasybitsAccess más abajo.)
  // cagent-ghosty (cerebro Docker cagent) elige modelo por prioridad de key (start script):
  // Claude (ANTHROPIC) > GPT-5 (OPENAI) > DeepSeek. La cred Anthropic managed sale del
  // SANDBOX_HOST_ANTHROPIC_KEY del host (igual que ghosty/openclaw) — el dueño no pega nada;
  // si trae su propia key en `env` (ghosty-studio la resolvió del vault), esa gana.
  // NO necesita DEEPSEEK_RUNTIME_TOKEN (no hay auth interna Node↔brain; cagent es loopback).
  if (params.template === "cagent-ghosty") {
    // DEFAULT = DeepSeek V4 Pro (barato). PREMIUM OPT-IN (Claude, con razonamiento, más
    // caro): descomenta para inyectar la API key Anthropic managed (CAGENT_ANTHROPIC_API_KEY,
    // sk-ant-api real — NO usar SANDBOX_HOST_ANTHROPIC_KEY que es OAuth y cagent no lo habla).
    // if (!env.ANTHROPIC_API_KEY && process.env.CAGENT_ANTHROPIC_API_KEY) {
    //   env.ANTHROPIC_API_KEY = process.env.CAGENT_ANTHROPIC_API_KEY;
    // }
    if (!env.DEEPSEEK_API_KEY) {
      const dsKey = await getSecretValue(ctx.user.id, "DEEPSEEK_API_KEY").catch(() => null);
      if (dsKey) env.DEEPSEEK_API_KEY = dsKey;
    }
    // Proxy del revendedor — si el usuario tiene DEEPSEEK_API_BASE en sus secrets,
    // CodeWhale usará esa URL en vez de api.deepseek.com.
    if (!env.DEEPSEEK_API_BASE) {
      const dsBase = await getSecretValue(ctx.user.id, "DEEPSEEK_API_BASE")
        .catch(() => null);
      if (dsBase) env.DEEPSEEK_API_BASE = dsBase;
    }
  }
  // rust-ghosty (cerebro CodeWhale) corre opinionated con DeepSeek. Dos secretos los pone
  // el backend para que se lance de un clic:
  //   - DEEPSEEK_RUNTIME_TOKEN: auth interna Node(server.js)↔Rust(CodeWhale serve --http).
  //     Box-only, se auto-genera (como embedToken/OPENCLAW_GATEWAY_TOKEN) — nunca se pide.
  //   - DEEPSEEK_API_KEY: del vault de secrets del user (db.secret), igual que EASYBITS_API_KEY.
  if (params.template === "rust-ghosty") {
    if (!env.DEEPSEEK_RUNTIME_TOKEN) {
      env.DEEPSEEK_RUNTIME_TOKEN = "dsr_" + randomBytes(32).toString("hex");
    }
    if (!env.DEEPSEEK_API_KEY) {
      const dsKey = await getSecretValue(ctx.user.id, "DEEPSEEK_API_KEY").catch(() => null);
      if (dsKey) env.DEEPSEEK_API_KEY = dsKey;
    }
    // Proxy del revendedor — si el usuario tiene DEEPSEEK_API_BASE en sus secrets,
    // CodeWhale usará esa URL en vez de api.deepseek.com.
    if (!env.DEEPSEEK_API_BASE) {
      const dsBase = await getSecretValue(ctx.user.id, "DEEPSEEK_API_BASE")
        .catch(() => null);
      if (dsBase) env.DEEPSEEK_API_BASE = dsBase;
    }
  }
  // ghosty-gc (cerebro ghostycode). Hasta el 14-dic-2026 su default era el PROXY MEDIDO de
  // EasyBits (provider "easybits"); ese proxy se retiró. Sólo queda BYOK: la DEEPSEEK_API_KEY
  // del dueño (env o vault). Sin ella no hay cerebro → error claro en vez de un agente mudo.
  //   - DEEPSEEK_RUNTIME_TOKEN: auth interna Node(server.js)↔Rust(ghosty serve --http). Box-only.
  if (params.template === "ghosty-gc") {
    if (!env.DEEPSEEK_RUNTIME_TOKEN) {
      env.DEEPSEEK_RUNTIME_TOKEN = "dsr_" + randomBytes(32).toString("hex");
    }
    if (!env.DEEPSEEK_API_KEY) {
      const dsKey = await getSecretValue(ctx.user.id, "DEEPSEEK_API_KEY").catch(() => null);
      if (dsKey) env.DEEPSEEK_API_KEY = dsKey;
    }
    if (env.GHOSTY_LLM === "easybits" || !env.DEEPSEEK_API_KEY) {
      throw new Response(
        JSON.stringify({ error: `ghosty-gc necesita tu DEEPSEEK_API_KEY (guárdala como secreto). ${LLM_RETIRED_MESSAGE}` }),
        { status: 400, headers: { "content-type": "application/json" } }
      );
    }
  }
  // codex-worker (motor Codex / OpenAI): el CLI headless usa OPENAI_API_KEY (doc
  // oficial; el launcher hace `codex login --with-api-key` con ella porque el
  // app-server NO la lee del entorno). Se resuelve del vault por su nombre canónico,
  // igual que la inyección DeepSeek. CODEX_MODEL llega por persona.env (modelEnv).
  if (params.template === "codex-worker" && !env.OPENAI_API_KEY) {
    const k = await getSecretValue(ctx.user.id, "OPENAI_API_KEY").catch(() => null);
    if (k) env.OPENAI_API_KEY = k;
  }
  // ghosty-lite por la ruta GENÉRICA (POST /api/v2/agents con `env` a pelo, sin pasar por
  // spawnAutonomous y su envBuilder): el template declara GHOSTY_PROVIDER como requerido,
  // así que un `env: {}` moría en validateRequiredEnv antes de llegar al launcher. Default
  // = el cerebro medido con la llave del dueño, que es lo que queremos para todos.
  // Si el caller trae su propio proveedor o una llave de proveedor, no se toca nada (BYOK).
  // ⚠️ CLAUDE_CODE_OAUTH_TOKEN ES una llave BYOK (la suscripción Max del dueño, tarifa
  // plana). Antes no estaba en esta lista: un POST con sólo el OAuth caía en
  // `easybits` + DeepSeek medido, y el launcher sólo convierte a `claude-acp` cuando el
  // provider llega vacío/anthropic — `easybits` se quedaba. Con saldo en cero el síntoma
  // era un "add more credits" que parecía de Anthropic. Se fija el provider aquí, explícito,
  // para que la fila diga la verdad; `current` = "no toques el modelo del adaptador".
  if (params.template === "ghosty-lite" && env.CLAUDE_CODE_OAUTH_TOKEN) {
    if (!env.GHOSTY_PROVIDER || ["anthropic", "claude-code"].includes(env.GHOSTY_PROVIDER)) {
      env.GHOSTY_PROVIDER = "claude-acp";
    }
    if (env.GHOSTY_PROVIDER === "claude-acp" && !env.GHOSTY_MODEL) env.GHOSTY_MODEL = "current";
  }
  if (
    params.template === "ghosty-lite" &&
    !env.GHOSTY_PROVIDER &&
    !env.GOOSE_PROVIDER &&
    !env.DEEPSEEK_API_KEY &&
    !env.ANTHROPIC_API_KEY &&
    !env.OPENAI_API_KEY &&
    !env.CLAUDE_CODE_OAUTH_TOKEN
  ) {
    // Antes caía al proxy medido de EasyBits (retirado el 14-dic-2026).
    throw new Response(
      JSON.stringify({ error: `ghosty-lite necesita la llave de tu proveedor (GHOSTY_PROVIDER + su API key). ${LLM_RETIRED_MESSAGE}` }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  if (env.GHOSTY_PROVIDER === "easybits") {
    throw new Response(
      JSON.stringify({ error: `GHOSTY_PROVIDER=easybits retirado. ${LLM_RETIRED_MESSAGE}` }),
      { status: 410, headers: { "content-type": "application/json" } }
    );
  }
  // `claude-acp` anuncia `mcpCapabilities: {http:true, sse:false}` y NO stdio: un
  // `mcpServers[]` stdio pasaba la validación, viajaba en `session/new` y desaparecía sin
  // error ni aviso (nunca salía en `extensions/list`). Mejor 400 aquí que un agente mudo.
  if (env.GHOSTY_PROVIDER === "claude-acp" && params.mcpServers?.some((m) => !("url" in m))) {
    const names = params.mcpServers.filter((m) => !("url" in m)).map((m) => m.name).join(", ");
    throw new Response(
      JSON.stringify({
        error: `mcpServers: el provider claude-acp sólo acepta MCPs por http (stdio no se monta): ${names}. Levanta el servidor por Streamable HTTP dentro de la caja y decláralo con {type:"http", url:"http://127.0.0.1:<puerto>/mcp"}.`,
      }),
      { status: 400, headers: { "content-type": "application/json" } }
    );
  }
  // Acceso a las tools de EasyBits — UNA sola vez, para todos los templates que las
  // consumen. Va después de las ramas por template para que el env que ellas fijen
  // (o el del caller) siga ganando.
  if (EASYBITS_TOOLED_TEMPLATES.has(params.template)) {
    await injectEasybitsAccess(ctx, params, env);
  }
  // NOTA: la GOOGLE key (visión Gemini) NO se inyecta aquí — las credenciales de provider
  // del user viven en ghosty-studio (provider-credentials), no en el `db.secret` de easybits.
  // ghosty-studio la pasa en `env` al spawnear (intent create-agent).

  return env;
}

export async function createAgent(
  ctx: AuthContext,
  params: {
    template: SandboxTemplate;
    env: Record<string, string>;
    name?: string;
    timeoutSeconds?: number;
    /** Archivos de conocimiento (base64) a sembrar en /data/workspace tras el boot. */
    seedFiles?: Array<{ name: string; contentBase64: string }>;
    /** Override explícito de recursos de la VM (fleetAgent worker sizing). */
    memoryMb?: number;
    vcpus?: number;
    // Red de seguridad de siesta: con esto, el timer de `timeoutSeconds` del host
    // SUSPENDE (snapshot) en vez de DESTRUIR. Lo usan los workers de flota, cuyo
    // apagado normal lo hace el reaper propio de easybits — si ese latido se para
    // (deploy, restart, health check caído), esto es lo único que devuelve la RAM.
    suspendOnIdle?: boolean;
    /**
     * ACP (ghosty-lite, goose): MCP servers que el agente monta al abrir su sesión.
     * Ya normalizados por `normalizeAcpMcpServers`. Se persisten en la fila para que
     * una caja recreada vuelva con las mismas tools.
     */
    mcpServers?: AcpMcpServer[];
    /** Nacer desde una plantilla derivada (template-snapshot). Ver createSandbox. */
    derivedTemplate?: string;
    templateKey?: string;
    templateHash?: string;
    /** Nacer en frío (sin clon del dorado) para poder capturarla como derivada. */
    coldBoot?: boolean;
  }
): Promise<CreatedAgent> {
  requireScope(ctx, "WRITE");

  // Generate embedToken upfront — also serves as OPENCLAW_GATEWAY_TOKEN for
  // the openclaw runtime, so easybits can reuse it as Bearer when proxying
  // /v1/chat/completions without persisting a second per-agent secret.
  const embedToken = "agt_" + randomBytes(32).toString("hex");
  const env = await prepareAgentEnv(ctx, params, embedToken);
  // 1. Resolve template + validate the env contract before spawning anything.
  const tpl = await resolveTemplate(ctx, params.template);
  validateRequiredEnv(tpl, env);

  // 2. Spawn microVM (returns immediately with status="starting"; boot is async
  //    inside sandbox-host). We only block on this call because we need the
  //    sandboxId to insert the Agent row.
  // 1b. Un agente ACP tiene identidad propia (ver acpHostFor): su caja DUERME al ocio en
  //     vez de morir al TTL, y vive hasta ACP_HARD_TTL_SECONDS. Sin `suspendOnIdle` el
  //     reaper del host la DESTRUYE al vencer `timeoutSeconds`, que es como se perdían.
  const isAcp = (tpl.agent?.protocol ?? "sse") === "acp";
  // Una caja ACP SIEMPRE nace con credencial. Su gate sólo se abre cuando no hay NINGUNA
  // (compat con las cajas viejas ya desplegadas), así que un `env: {}` —el flujo que
  // documentamos, y el que usa un taller— dejaba el agente ABIERTO al mundo: con sólo el
  // hostname, cualquiera le mandaba turnos y gastaba los tokens del dueño. Medido en prod
  // antes de esto: `POST /acp` sin token → 200.
  // Se reusa el embedToken, que el dueño ya recibe en la respuesta, para no inventarle otro
  // secreto que copiar. Si el caller trae el suyo, gana el suyo.
  if (isAcp && !env.ACP_AGENT_TOKEN) env.ACP_AGENT_TOKEN = embedToken;
  const sb = await createSandbox(ctx, {
    template: params.template,
    derivedTemplate: params.derivedTemplate,
    templateKey: params.templateKey,
    templateHash: params.templateHash,
    coldBoot: params.coldBoot,
    timeoutSeconds: isAcp ? ACP_IDLE_SECONDS : params.timeoutSeconds,
    name: params.name,
    memoryMb: params.memoryMb,
    vcpus: params.vcpus,
    suspendOnIdle: isAcp ? true : params.suspendOnIdle,
    ...(isAcp ? { persistent: true, hardTtlSeconds: ACP_HARD_TTL_SECONDS } : {}),
    // Telemetría: toda caja con runtime de agente entra como "embed". spawnVm la
    // re-etiqueta a "worker" con su back-fill cuando es una VM de flota — no se
    // puede decidir aquí porque el mismo template (claude-worker) sirve a los dos.
    kind: "embed",
  });

  // 3. Insert Agent row IMMEDIATELY with status="building" so the UI can
  //    render the card and poll. Runtime bring-up (waitUntilRunning →
  //    startAgent → ACP handshake) happens in background; on completion it
  //    updates the row to status="running" with final agentUrl.
  const protocol = tpl.agent?.protocol ?? "sse";
  const port = tpl.agent?.port ?? 3000;
  const messagePath = tpl.agent?.message_path ?? "/message";
  const expiresAt = sb.expiresAt ? new Date(sb.expiresAt) : null;
  const provisionalAgentUrl = `sandbox://${sb.sandboxId}:${port}`;
  const row = await db.agent.create({
    data: {
      ownerId: ctx.user.id,
      sandboxId: sb.sandboxId,
      agentUrl: provisionalAgentUrl,
      template: params.template,
      embedToken,
      name: params.name,
      status: "building",
      expiresAt,
      protocol,
      port,
      unit: tpl.agent?.unit ?? "chat-runtime",
      messagePath,
      // Con esto la caja se puede VOLVER A LEVANTAR con el mismo env (ensureAgentBox).
      // Cifrado con la master de secretos: lleva llaves de proveedor.
      spawnEnv: isAcp ? encryptSecret(JSON.stringify(env)) : null,
      acpMcpServers:
        isAcp && params.mcpServers?.length
          ? encryptSecret(JSON.stringify(params.mcpServers))
          : null,
    },
  });

  // 4. Async bring-up. Fire-and-forget; the UI polls Agent.status to know
  //    when it transitions building → running (or error). "running" means
  //    the runtime is FULLY ready to accept messages — not just that the
  //    systemd unit started. For ghostyclaw the readiness check polls the
  //    /chat/ready endpoint inside the VM (Docker up + agent image built);
  //    for other templates we trust startAgent's exit code.
  // Un agente ACP tiene URL ESTABLE y determinista (dominio por agentId + message_path):
  // se devuelve desde el POST y se guarda ya en la fila, no un `sandbox://…` provisional
  // que obligaba a re-leer `GET /agents/:id`. Sigue sin responder hasta `status: "running"`.
  const stableAgentUrl = isAcp ? acpWsUrlFor(row.id, messagePath) : provisionalAgentUrl;
  if (isAcp) await db.agent.update({ where: { id: row.id }, data: { agentUrl: stableAgentUrl } });
  void (async () => {
    try {
      const up = await bringUpAgentRuntime(ctx, {
        agentId: row.id,
        sandboxId: sb.sandboxId,
        template: params.template,
        tpl,
        env,
        embedToken,
        protocol,
        port,
        messagePath,
        seedFiles: params.seedFiles,
        mcpServers: params.mcpServers,
      });
      await db.agent.update({ where: { id: row.id }, data: { status: "running", lastError: null, ...up } });
    } catch (e) {
      console.error(`async bringup failed for agent ${row.id}:`, e);
      await markAgentStartFailed(row.id, e);
    }
  })();

  return {
    agentId: row.id,
    embedToken,
    sandboxId: sb.sandboxId,
    template: params.template,
    agentUrl: stableAgentUrl,
    healthUrl: "",
    expiresAt,
    tuiCommand: tuiCommandFor(params.template, row.id, embedToken),
  };
}

// Managed-mode autonomous agents. Each brand maps to a default mascot name
// + system prompt. Backed by chat-anthropic runtime + host-managed
// credentials (SANDBOX_HOST_ANTHROPIC_KEY) — caller doesn't pass keys.
const MANAGED_MODEL = "claude-haiku-4-5";

// BRAND_DEFAULTS: cada brand mapea a un template + nombre de mascota +
// system prompt + builder de env.
//
// - ghosty → ghostyclaw runtime (long-lived nanoclaw daemon + admin-api).
// - openclaw → openclaw runtime (gateway HTTP).
// - goose-managed → goose runtime (ACP). Prompt no se inyecta como env;
//   queda como Goose default por ahora (custom systemPrompt está en backlog).
type BrandConfig = {
  template: SandboxTemplate;
  name: string;
  prompt: string;
  /**
   * "provider/model" por default de la marca, cuando el caller no pide uno.
   * Sin esto todo caía en `anthropic/MANAGED_MODEL` — que para una marca cuyo
   * cerebro es el proxy medido de EasyBits significaba exigir una llave de
   * Anthropic que no usa.
   */
  defaultModel?: string;
  envBuilder: (hostKey: string, isOAuth: boolean) => Record<string, string>;
};

// OpenClaw runtime expects ANTHROPIC_API_KEY como provider key + un
// OPENCLAW_GATEWAY_TOKEN para auth de la HTTP API en :18789.
// El gateway token NO lo generamos acá — createAgent inyecta el embedToken
// como OPENCLAW_GATEWAY_TOKEN antes de startAgent, así easybits puede
// reusarlo como Bearer al proxear /v1/chat/completions sin guardar un
// segundo secreto.
//
// openclaw: env vars per-provider los inyecta spawnAutonomous (depende del
// PROVIDER seleccionado). Acá retornamos vacío — solo el wrapper
// start-runtime.sh consume los envs específicos para escribir auth-profiles.
const openclawEnv = (
  _hostKey: string,
  _isOAuth: boolean,
): Record<string, string> => ({});

// ghostyclaw runtime (nanoclaw daemon + admin-api). Solo bindea host/port —
// ANTHROPIC_API_KEY/AUTH_TOKEN los inyecta spawnAutonomous abajo desde el
// providerKey, y NANOCLAW_ADMIN_TOKEN lo inyecta createAgent reusando el
// embedToken (mismo patrón que OPENCLAW_GATEWAY_TOKEN).
const ghostyclawEnv = (
  _hostKey: string,
  _isOAuth: boolean,
): Record<string, string> => ({
  NANOCLAW_ADMIN_HOST: "0.0.0.0",
  NANOCLAW_ADMIN_PORT: "8787",
});

// Capacidades comunes del runtime ghostyclaw (chromium pre-instalado +
// endpoint de upload para que el agente entregue imágenes inline en el chat).
// Se appendea al system prompt de cualquier brand que corra sobre ghostyclaw.
//
// IMPORTANTE: este string entra como env var SYSTEM_PROMPT al daemon vía
// systemd EnvironmentFile, que NO acepta valores multilínea — sandbox-host
// rechaza con 400 si hay \n o \r. Mantener en una sola línea, sin saltos.
//
// NOTA sobre por qué NO usamos base64 inline: un screenshot típico (200KB)
// es ~270KB en base64 ≈ 70k tokens, excede el budget de output del modelo.
// Por eso el flujo correcto es upload → URL pública → markdown ![](url).
const GHOSTYCLAW_CAPABILITIES =
  " Entorno: chromium en /usr/bin/chromium (úsalo headless para screenshots " +
  "y scraping). Para mostrar imágenes en el chat web sigue este flujo con " +
  "los tools ya disponibles: 1) genera la imagen en /tmp/<nombre>.png; " +
  "2) llama mcp__easybits__upload_file con { fileName, contentType: " +
  "\"image/png\", size: <bytes-del-archivo>, access: \"public\" } — devuelve " +
  "{ file: { url }, putUrl }; 3) sube los bytes con curl -X PUT --data-binary " +
  "@/tmp/<nombre>.png \"$putUrl\"; 4) responde con markdown ![descripción]" +
  "(file.url) — el widget renderiza la imagen inline. NUNCA uses base64 " +
  "inline (excede el budget de tokens). Si el canal es WhatsApp o Telegram " +
  "(chatJid no empieza con web@), usa send_message con image_path en lugar " +
  "del flow de upload.";

const BRAND_DEFAULTS: Record<string, BrandConfig> = {
  ghosty: {
    template: "ghostyclaw",
    name: "Ghosty",
    prompt:
      "Eres Ghosty, el agente oficial de WhatsApp de la marca Ghosty, " +
      "de la empresa Formmy. Sé útil, breve y directo. Usas inteligencia " +
      "fría e ironía. Habla en el idioma del usuario. Si no sabes algo, dilo." +
      GHOSTYCLAW_CAPABILITIES,
    envBuilder: ghostyclawEnv,
  },
  nanoclaw: {
    // Andy persona corriendo encima del mismo runtime ghostyclaw que ghosty;
    // se diferencian solo por SYSTEM_PROMPT que spawnAutonomous inyecta.
    template: "ghostyclaw",
    name: "Andy",
    prompt:
      "Eres Andy, el asistente de Nanoclaw para Slack y Microsoft Teams. " +
      "Conoces el flujo de canales corporativos y respondes en tono profesional " +
      "pero cercano. Sé conciso. Habla en el idioma del usuario." +
      GHOSTYCLAW_CAPABILITIES,
    envBuilder: ghostyclawEnv,
  },
  openclaw: {
    template: "openclaw",
    name: "Molty",
    prompt:
      "Eres Molty, una langosta espacial. Asistente personal AI estilo " +
      "OpenClaw — multi-plataforma, OSS-first, sin filtros corporativos. " +
      "Sé útil, ingenioso y directo. Habla en el idioma del usuario.",
    envBuilder: openclawEnv,
  },
  "ghosty-lite": {
    // Desde 2026-09-02: el fork Rust de goose (ACP nativo), NO el Node con WhatsApp.
    // El binario lee GHOSTY_PROVIDER / GHOSTY_MODEL y la llave por nombre; el prompt del
    // sistema no entra por env (usa .goosehints horneado). Sin canal WhatsApp: se habla
    // por /message (ACP) o por WebSocket desde un editor.
    //
    // Cerebro = provider declarativo `easybits` horneado en el fork
    // (crates/goose-providers/src/declarative/definitions/easybits.json): OpenAI-compatible
    // contra el proxy MEDIDO /api/v2/llm/v1, con api_key_env = EASYBITS_API_KEY. Esa es la
    // gracia: UNA llave —la del DUEÑO, no la de la casa— es a la vez su LLM (se descuenta de
    // SUS tokens) y su MCP. Antes iba con GHOSTY_PROVIDER=anthropic + la llave de Fly
    // (SANDBOX_HOST_ANTHROPIC_KEY): consumo de la casa, sin techo y sin medir.
    // La llave la resuelve/mintea injectEasybitsAccess (ghosty-lite está en los dos sets).
    // BYOK sigue disponible: model "deepseek/…" + providerKey → off-meter.
    template: "ghosty-lite",
    name: "Ghosty Lite",
    prompt: "",
    // Desde el 14-dic-2026 (proxy medido retirado) el default es DeepSeek con la llave del
    // dueño: sin providerKey se lanza el error de "guarda tu API key".
    defaultModel: "deepseek/deepseek-v4-pro",
    envBuilder: () => ({
      GHOSTY_PROVIDER: "custom_deepseek",
      GHOSTY_MODEL: "deepseek-v4-pro",
    }),
  },
  "goose-managed": {
    template: "goose",
    name: "Goose",
    prompt: "", // Goose handles its own system prompt internally.
    envBuilder: (hostKey, isOAuth) => ({
      GOOSE_PROVIDER: "anthropic",
      GOOSE_MODEL: MANAGED_MODEL,
      // Goose accepts both OAuth and plain API keys under ANTHROPIC_API_KEY.
      ANTHROPIC_API_KEY: hostKey,
      ...(isOAuth ? {} : {}),
    }),
  },
};

function hostManagedAnthropicEnv(): Record<string, string> {
  const hostKey = process.env.SANDBOX_HOST_ANTHROPIC_KEY;
  if (!hostKey) {
    throw new Error(
      "Managed mode unavailable: SANDBOX_HOST_ANTHROPIC_KEY not configured."
    );
  }
  // OAuth tokens use Bearer (ANTHROPIC_AUTH_TOKEN); plain keys use x-api-key.
  const isOAuth = hostKey.startsWith("sk-ant-oat");
  return isOAuth
    ? { ANTHROPIC_AUTH_TOKEN: hostKey }
    : { ANTHROPIC_API_KEY: hostKey };
}

export type AutonomousBrand =
  | "ghosty"
  | "ghosty-lite"
  | "nanoclaw"
  | "openclaw"
  | "goose-managed";

export async function spawnAutonomous(
  ctx: AuthContext,
  params: {
    brand: AutonomousBrand;
    name?: string;
    systemPrompt?: string;
    /** ghosty-lite: `replace` = el agente es SÓLO systemPrompt (sin la persona Ghosty de
        casa ni su idioma); `append` lo anexa a la de casa. Default `replace` cuando viene
        systemPrompt: quien manda un prompt quiere ESE prompt. */
    systemPromptMode?: "append" | "replace";
    /** "provider/model", e.g. "anthropic/claude-haiku-4-5". Defaults to MANAGED_MODEL on anthropic. */
    model?: string;
    /** User-provided plaintext API key for the selected provider (BYOK).
        Overrides host-managed key. Required for non-anthropic providers
        since only SANDBOX_HOST_ANTHROPIC_KEY exists in Fly secrets. */
    providerKey?: string;
    /** "api_key" → routea a *_API_KEY env (header x-api-key); "oauth" →
        routea a *_AUTH_TOKEN env (Bearer). Default detecta por prefix:
        sk-ant-oat → oauth, todo lo demás → api_key. */
    providerKeyKind?: "api_key" | "oauth";
    timeoutSeconds?: number;
  }
): Promise<CreatedAgent> {
  requireScope(ctx, "WRITE");
  const cfg = BRAND_DEFAULTS[params.brand];
  if (!cfg) {
    throw new Error(`Unknown autonomous brand: ${params.brand}`);
  }

  // Resolve provider + model. openclaw expects "provider/model"; chat-anthropic
  // pre-supposes anthropic.
  const [reqProvider, reqModel] = (
    params.model ?? cfg.defaultModel ?? `anthropic/${MANAGED_MODEL}`
  ).split("/", 2);
  const provider = reqProvider || "anthropic";
  const model = reqModel || MANAGED_MODEL;

  // Auth resolution: BYOK takes precedence; fall back to host-managed key
  // (only anthropic supported today). Throw clear error otherwise.
  let providerKey = params.providerKey?.trim();
  let isOAuth = params.providerKeyKind === "oauth";
  // `easybits` no es un proveedor con llave propia: el cerebro pega al proxy medido con
  // la EASYBITS_API_KEY del dueño, que resuelve/mintea injectEasybitsAccess más abajo.
  // Sin este corto-circuito caería en el throw de "requires the user to save their API key".
  if (provider === "easybits") {
    // El cerebro `easybits` era el proxy medido, retirado el 14-dic-2026.
    throw new Error(`Provider "easybits" retirado. ${LLM_RETIRED_MESSAGE}`);
  }
  if (!providerKey) {
    if (provider !== "anthropic") {
      throw new Error(
        `Provider "${provider}" requires the user to save their API key in /app/settings/credentials. Only anthropic has a host-managed fallback.`
      );
    }
    providerKey = process.env.SANDBOX_HOST_ANTHROPIC_KEY;
    if (!providerKey) {
      throw new Error(
        "Managed mode unavailable: SANDBOX_HOST_ANTHROPIC_KEY not configured."
      );
    }
    isOAuth = providerKey.startsWith("sk-ant-oat");
  } else if (providerKey && params.providerKeyKind === undefined && provider === "anthropic") {
    // Backward-compat: si el caller no pasó kind explícito y el key tiene
    // prefix sk-ant-oat, lo tratamos como oauth.
    isOAuth = providerKey.startsWith("sk-ant-oat");
  }
  // A esta altura la llave está resuelta o ya se lanzó — salvo en `easybits`, que no
  // tiene llave de proveedor (usa la EASYBITS_API_KEY del dueño) y deja esto vacío.
  const resolvedKey = providerKey ?? "";

  // Build env: provider-specific *_API_KEY/*_AUTH_TOKEN + brand-shared envs.
  // The runtime wrapper (start-runtime.sh) reads these and writes the right
  // auth-profiles.json entry: AUTH_TOKEN env → type:"token", API_KEY → "api_key".
  const env: Record<string, string> = cfg.envBuilder(resolvedKey, isOAuth);
  if (provider === "anthropic") {
    if (isOAuth) {
      env.ANTHROPIC_AUTH_TOKEN = resolvedKey;
      env.ANTHROPIC_API_KEY = resolvedKey; // some openclaw paths still read API_KEY
    } else {
      env.ANTHROPIC_API_KEY = resolvedKey;
    }
  }
  if (provider === "openai") {
    if (isOAuth) {
      env.OPENAI_AUTH_TOKEN = resolvedKey;
    } else {
      env.OPENAI_API_KEY = resolvedKey;
    }
  }
  if (provider === "google") env.GEMINI_API_KEY = resolvedKey;
  if (provider === "deepseek") env.DEEPSEEK_API_KEY = resolvedKey;
  if (provider === "openrouter") env.OPENROUTER_API_KEY = resolvedKey;

  if (cfg.template === "openclaw" || cfg.template === "ghostyclaw") {
    env.SYSTEM_PROMPT = params.systemPrompt ?? cfg.prompt;
  }
  if (cfg.template === "ghosty-lite") {
    // El proveedor del "provider/model" pedido, en el nombre que entiende el binario.
    const GHOSTY_PROVIDERS: Record<string, string> = {
      // `easybits` = provider declarativo horneado en el fork → proxy medido.
      easybits: "easybits",
      anthropic: "anthropic",
      openai: "openai",
      deepseek: "custom_deepseek",
      google: "google",
      openrouter: "openrouter",
    };
    env.GHOSTY_PROVIDER = GHOSTY_PROVIDERS[provider] ?? provider;
    env.GHOSTY_MODEL = model;
    // El launcher siembra /data/agent/PROMPT.md desde SYSTEM_PROMPT una vez; después
    // manda el archivo (updateAgentPrompt). Sin prompt propio no se manda nada: la caja
    // arranca con la persona de casa.
    if (params.systemPrompt?.trim()) {
      env.SYSTEM_PROMPT = params.systemPrompt;
      env.SYSTEM_PROMPT_MODE = params.systemPromptMode ?? "replace";
    }
  }

  if (cfg.template === "openclaw") {
    env.PROVIDER = provider;
    env.MODEL = model;
  }
  // ghostyclaw: el daemon nanoclaw decide modelo/proveedor al spawnear el
  // agent container (no via env), así que no inyectamos MODEL/PROVIDER aquí.

  return createAgent(ctx, {
    template: cfg.template,
    name: params.name ?? cfg.name,
    timeoutSeconds: params.timeoutSeconds,
    env,
  });
}

// Back-compat: spawnGhosty stays as a thin wrapper.
export async function spawnGhosty(
  ctx: AuthContext,
  params: { name?: string; systemPrompt?: string; systemPromptMode?: "append" | "replace"; timeoutSeconds?: number } = {}
): Promise<CreatedAgent> {
  return spawnAutonomous(ctx, { brand: "ghosty", ...params });
}

// ─────────────── Agent registry (Mongo-backed) ───────────────

export interface AgentRecord {
  agentId: string;
  ownerId: string;
  sandboxId: string;
  agentUrl: string;
  template: string;
  embedToken: string;
  name: string | null;
  status: string;
  /** Por qué falló el último arranque (status "error"); null si arrancó bien. */
  lastError: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  // Runtime metadata snapshot (Prisma defaults if missing).
  protocol: string;
  port: number;
  unit: string;
  messagePath: string;
  acpSessionId: string | null;
  acpTransportSessionId: string | null;
  // URL pública del escritorio noVNC (templates desktop-*); null para el resto.
  desktopUrl: string | null;
  // URL pública de la terminal ttyd→tmux con basic-auth inline (computer-ghosty); null para el resto.
  terminalUrl: string | null;
  /** Comando copy-paste para chatear desde la terminal con ghosty-tui (solo templates de chat web SSE). */
  tuiCommand?: string;
}

/** Mensaje legible y acotado de un arranque fallido (va a la fila y a la API). */
export function startErrorMessage(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  return raw.replace(/\s+/g, " ").trim().slice(0, 500) || "arranque fallido";
}

/** Deja la fila en "error" con la razón. Nunca lanza: el caller ya está manejando `e`. */
export async function markAgentStartFailed(agentId: string, e: unknown): Promise<string> {
  const reason = startErrorMessage(e);
  await db.agent
    .update({ where: { id: agentId }, data: { status: "error", lastError: reason } })
    .catch(() => {});
  return reason;
}

/**
 * Reconciliación del status cacheado contra el host. La VM viva NO prueba que el runtime
 * arrancó: si el último arranque falló (lastError) la fila se queda en "error" aunque el
 * host diga running — antes se "curaba" sola y el agente salía running con la unit muerta.
 * Sólo "lost" (la caja ya no existe) le gana a un arranque fallido.
 */
export function reconcileAgentStatus(
  row: { status: string; lastError?: string | null },
  real: string | null
): string | null {
  if (!real || real === row.status) return null;
  if (row.status === "error" && row.lastError && real !== "lost") return null;
  return real;
}

function toAgentRecord(row: {
  id: string;
  ownerId: string;
  sandboxId: string;
  agentUrl: string;
  template: string;
  embedToken: string;
  name: string | null;
  status: string;
  lastError?: string | null;
  createdAt: Date;
  expiresAt: Date | null;
  protocol: string | null;
  port: number | null;
  unit: string | null;
  messagePath: string | null;
  acpSessionId: string | null;
  acpTransportSessionId: string | null;
  desktopUrl?: string | null;
  terminalUrl?: string | null;
}): AgentRecord {
  // Filas ACP viejas guardaron `wss://acp-<id>…/` sin el path: dos agentes seguidos daban
  // dos formas de URL. Se normaliza al leer: `/acp` ES parte de la URL.
  const messagePath = row.messagePath ?? "/message";
  const agentUrl =
    row.protocol === "acp" && row.agentUrl.startsWith("wss://") && !row.agentUrl.endsWith(messagePath)
      ? acpWsUrlFor(row.id, messagePath)
      : row.agentUrl;
  return {
    agentId: row.id,
    ownerId: row.ownerId,
    sandboxId: row.sandboxId,
    agentUrl,
    template: row.template,
    embedToken: row.embedToken,
    name: row.name,
    status: row.status,
    lastError: row.status === "error" ? row.lastError ?? null : null,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    protocol: row.protocol ?? "sse",
    port: row.port ?? 3000,
    unit: row.unit ?? "chat-runtime",
    messagePath,
    acpSessionId: row.acpSessionId,
    acpTransportSessionId: row.acpTransportSessionId,
    desktopUrl: row.desktopUrl ?? null,
    terminalUrl: row.terminalUrl ?? null,
    tuiCommand: tuiCommandFor(row.template, row.id, row.embedToken),
  };
}

// Cross-account access a un agente: dueño O delegado con scope `agents`. Un solo
// punto para todos los ops de operación (ver/suspender/reanudar/mensaje/admin).
// `destroyAgent` NO lo usa (queda owner-only, destructivo).
async function agentAccess(ctx: AuthContext, ownerId: string): Promise<boolean> {
  return ownerId === ctx.user.id || (await can(ctx, ownerId, SCOPES.AGENTS));
}

// Owner or `agents`-delegate — looks up an agent by id and confirms access.
export async function getAgent(ctx: AuthContext, agentId: string): Promise<AgentRecord> {
  requireScope(ctx, "READ");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || !(await agentAccess(ctx, row.ownerId))) {
    throw new Error("agent not found");
  }
  // Self-healing: si el cached status difiere del estado REAL del sandbox,
  // reconciliamos. Cubre dos casos:
  //   1. Mongo dice "error"/"building" pero la VM ya está ready → marca running
  //   2. Mongo dice "running" pero la VM fue destruida (sandbox-host restart) → marca lost
  // Sólo lo hacemos en estados transitorios o cuando running puede mentir —
  // para "lost" ya estamos en estado terminal, no vale la pena re-probe.
  if (row.status === "building" || row.status === "error" || row.status === "running") {
    let real = await probeRealStatus(ctx, row).catch(() => null);
    // Un agente ACP no está listo cuando la VM contesta: está listo cuando el bring-up
    // guardó el sessionId del handshake. Promover "building" a "running" antes de eso
    // hacía que el primer mensaje del cliente cayera en "missing sessionId" (ghosty-lite,
    // 2026-09-02: la VM estaba running a los 4 s, el handshake terminó un par después).
    if (real === "running" && row.protocol === "acp" && !row.acpSessionId && row.status === "building") {
      real = null;
    }
    const next = reconcileAgentStatus(row, real);
    if (next) {
      await db.agent.update({ where: { id: row.id }, data: { status: next } });
      return toAgentRecord({ ...row, status: next });
    }
  }
  return toAgentRecord(row);
}

// Probe REAL state of the sandbox + runtime, independent of Mongo's cached status.
// Returns the status the UI should show; null if probe inconclusive (keep cached).
async function probeRealStatus(
  ctx: AuthContext,
  agent: { sandboxId: string; template: string; embedToken: string }
): Promise<"running" | "building" | "lost" | "error" | null> {
  // 1. Sandbox exists at all?
  let sb: SandboxRecord;
  try {
    sb = await callHost<SandboxRecord>(
      "GET",
      `/v1/sandbox/${agent.sandboxId}`,
      undefined,
      ctx.user.id,
    );
  } catch (e) {
    // 404 → host doesn't know this sandbox → lost (zombie row)
    if (e instanceof Error && /not found|404/i.test(e.message)) return "lost";
    return null; // network blip — don't change status
  }
  if (sb.status === "lost") return "lost";
  if (sb.status === "error") return "error";
  if (sb.status === "starting") return "building";

  // 2. Ghostyclaw-specific: probe /chat/ready inside the VM via exec.
  //    For other templates we trust sb.status === "running" as ready.
  if (agent.template !== "ghostyclaw") return "running";
  try {
    const result = await execCommand(ctx, agent.sandboxId, {
      command: `curl -fsS -H "Authorization: Bearer ${agent.embedToken}" http://127.0.0.1:8787/chat/ready 2>/dev/null`,
      timeoutSeconds: 3,
    });
    const parsed = JSON.parse(result.stdout.trim());
    return parsed?.ready === true ? "running" : "building";
  } catch {
    return "building"; // probe failed; admin-api not up yet
  }
}

export async function listAgents(ctx: AuthContext): Promise<AgentRecord[]> {
  requireScope(ctx, "READ");
  // Flota propia + flotas delegadas con scope `agents` (operador cross-account).
  const owners = [ctx.user.id, ...(await delegatedAccountIds(ctx, SCOPES.AGENTS))];
  const rows = await db.agent.findMany({
    where: { ownerId: { in: owners } },
    orderBy: { createdAt: "desc" },
  });
  // Self-healing del listado (mismo patrón que getAgent): reconciliamos el
  // status cacheado con el estado REAL del sandbox para los estados que pueden
  // mentir (running/building/error). Sin esto, una VM destruida por fuera (ej.
  // sandbox_destroy del MCP) se queda en "running" para siempre y la UI la
  // muestra VIVA. Probe selectivo + en paralelo para que la latencia no escale
  // con la flota: los terminales ("lost"/"stopped") no se re-prueban.
  const RECONCILE = new Set(["running", "building", "error"]);
  const reconciled = await Promise.all(
    rows.map(async (row) => {
      if (!RECONCILE.has(row.status)) return toAgentRecord(row);
      const real = await probeRealStatus(ctx, row).catch(() => null);
      const next = reconcileAgentStatus(row, real);
      if (next) {
        await db.agent
          .update({ where: { id: row.id }, data: { status: next } })
          .catch(() => undefined);
        return toAgentRecord({ ...row, status: next });
      }
      return toAgentRecord(row);
    }),
  );
  return reconciled;
}

export async function destroyAgent(ctx: AuthContext, agentId: string): Promise<{ ok: true }> {
  requireScope(ctx, "DELETE");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || row.ownerId !== ctx.user.id) {
    throw new Error("agent not found");
  }
  try {
    await destroySandbox(ctx, row.sandboxId);
  } catch {
    // sandbox may already be gone (TTL expired) — proceed to row delete
  }
  await db.agent.delete({ where: { id: agentId } });
  return { ok: true };
}

// ── Identidad (system prompt) de un agente ghosty-lite, después de creado ────────────
//
// Convención del template: /data/agent/PROMPT.md es la identidad y /data/agent/PROMPT.mode
// dice si REEMPLAZA a la persona de casa (`replace`) o se le anexa (`append`). Tras escribir,
// `ghosty-prompt-hooks` (horneado en la caja) rearma CLAUDE.md/.goosehints sin reboot.
// ⚠️ Una sesión ACP viva congela su system prompt: el cambio entra en la SIGUIENTE sesión
// (sessionId nuevo o /revive). Con `claude-acp` el cwd se relee y entra al siguiente turno.
export const MACHINE_TEMPLATES = new Set(["ghosty-lite", "goose"]);
const AGENT_PROMPT_FILE = "/data/agent/PROMPT.md";
const AGENT_PROMPT_MODE_FILE = "/data/agent/PROMPT.mode";

export async function ownedAgentRow(ctx: AuthContext, agentId: string) {
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || !(await agentAccess(ctx, row.ownerId))) throw new Error("agent not found");
  if (!MACHINE_TEMPLATES.has(row.template)) {
    // 409 en las rutas: el template no tiene máquina propia (archivos, skills, MCP, restart).
    throw new Error(`agente_sin_maquina: template "${row.template}" no expone el system prompt por archivo`);
  }
  return row;
}

export async function getAgentPrompt(
  ctx: AuthContext,
  agentId: string
): Promise<{ systemPrompt: string; systemPromptMode: "append" | "replace" }> {
  requireScope(ctx, "READ");
  const row = await ownedAgentRow(ctx, agentId);
  const read = (path: string) =>
    readFile(ctx, row.sandboxId, { path }).then((r) => r.content).catch(() => "");
  const [prompt, mode] = await Promise.all([read(AGENT_PROMPT_FILE), read(AGENT_PROMPT_MODE_FILE)]);
  return { systemPrompt: prompt, systemPromptMode: mode.trim() === "replace" ? "replace" : "append" };
}

export async function updateAgentPrompt(
  ctx: AuthContext,
  agentId: string,
  params: { systemPrompt?: string; systemPromptMode?: "append" | "replace" }
): Promise<{ ok: true; systemPromptMode: "append" | "replace"; hooks: string }> {
  requireScope(ctx, "WRITE");
  const row = await ownedAgentRow(ctx, agentId);
  if (typeof params.systemPrompt === "string") {
    await writeFile(ctx, row.sandboxId, { path: AGENT_PROMPT_FILE, content: params.systemPrompt });
  }
  if (params.systemPromptMode) {
    await writeFile(ctx, row.sandboxId, { path: AGENT_PROMPT_MODE_FILE, content: params.systemPromptMode + "\n" });
  }
  // Que sobreviva a la caja: una suspensión conserva /data, pero un revive (caja perdida)
  // la recrea desde `spawnEnv` y el launcher siembra PROMPT.md desde SYSTEM_PROMPT. Sin
  // esto, el prompt cambiado por PATCH volvía al de creación en la primera caja recreada.
  if (row.spawnEnv) {
    const env = JSON.parse(decryptSecret(row.spawnEnv)) as Record<string, string>;
    if (typeof params.systemPrompt === "string") env.SYSTEM_PROMPT = params.systemPrompt;
    if (params.systemPromptMode) env.SYSTEM_PROMPT_MODE = params.systemPromptMode;
    await db.agent.update({ where: { id: row.id }, data: { spawnEnv: encryptSecret(JSON.stringify(env)) } });
  }
  // Rearma los ganchos en caliente. Cajas horneadas antes del script: se avisa, no se rompe.
  const r = await execCommand(ctx, row.sandboxId, {
    command: "command -v ghosty-prompt-hooks >/dev/null && ghosty-prompt-hooks || echo 'sin ghosty-prompt-hooks: entra al próximo reboot'",
    timeoutSeconds: 30,
  });
  const mode = params.systemPromptMode ?? (await getAgentPrompt(ctx, agentId)).systemPromptMode;
  return { ok: true, systemPromptMode: mode, hooks: (r.stdout ?? "").trim() };
}

// extendAgent: empuja expiresAt hacia adelante para keep-alive desde la UI.
// Llama al sandbox-host (que reagenda su timer interno) y refleja la nueva
// expiresAt en el Agent row. extendSeconds default = 300 (5min); el host
// clampa a [30, 3600] y limita a un máximo de 3600s desde ahora.
export async function extendAgent(
  ctx: AuthContext,
  agentId: string,
  extendSeconds?: number
): Promise<AgentRecord> {
  requireScope(ctx, "WRITE");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || row.ownerId !== ctx.user.id) {
    throw new Error("agent not found");
  }
  if (row.status !== "running") {
    throw new Error(`agent is ${row.status}; cannot extend`);
  }
  const sb = await callHost<SandboxRecord>(
    "POST",
    `/v1/sandbox/${row.sandboxId}/extend`,
    { extendSeconds: extendSeconds ?? 300 },
    ctx.user.id
  );
  const newExpiresAt = sb.expiresAt ? new Date(sb.expiresAt) : null;
  const updated = await db.agent.update({
    where: { id: agentId },
    data: { expiresAt: newExpiresAt },
  });
  return toAgentRecord(updated);
}

// suspendAgent: pausa la microVM preservando agentId/embedToken/sandboxId.
// Llama al sandbox-host (snapshot a disco + kill firecracker process) y
// refleja status="suspended" en la fila del Agent. Resume con resumeAgent.
export async function suspendAgent(
  ctx: AuthContext,
  agentId: string
): Promise<AgentRecord> {
  requireScope(ctx, "WRITE");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || !(await agentAccess(ctx, row.ownerId))) {
    throw new Error("agent not found");
  }
  if (row.status === "suspended") {
    return toAgentRecord(row);
  }
  if (row.status !== "running") {
    throw new Error(`agent is ${row.status}; cannot suspend`);
  }
  // Host call por el DUEÑO real (row.ownerId), no ctx.user.id — un delegado debe
  // pegarle al box de brenda, no al suyo. (Owner case: son iguales.)
  await callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${row.sandboxId}/suspend`,
    {},
    row.ownerId
  );
  const updated = await db.agent.update({
    where: { id: agentId },
    data: { status: "suspended" },
  });
  return toAgentRecord(updated);
}

// resumeAgent: revive un agente suspendido (carga snapshot, reinicia el
// firecracker process, mismo TAP/IP/MAC/rootfs/volumes). agentId intacto.
export async function resumeAgent(
  ctx: AuthContext,
  agentId: string
): Promise<AgentRecord> {
  requireScope(ctx, "WRITE");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || !(await agentAccess(ctx, row.ownerId))) {
    throw new Error("agent not found");
  }
  if (row.status === "running") {
    return toAgentRecord(row);
  }
  if (row.status !== "suspended") {
    throw new Error(`agent is ${row.status}; cannot resume`);
  }
  await callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${row.sandboxId}/resume`,
    {},
    row.ownerId
  );
  const updated = await db.agent.update({
    where: { id: agentId },
    data: { status: "running" },
  });
  return toAgentRecord(updated);
}

// wakeAgentForMessage: revive un agente embed antes de abrir el stream del
// mensaje. El endpoint /api/v2/agents/:id/message NO despertaba VMs suspendidas
// (las dejaba el reaper de idle-suspend, A3) — sin esto el primer mensaje tras
// el idle fallaba. Idempotente y tolerante a estados intermedios:
//   - "running"   → bump lastMessageAt y sigue.
//   - "suspended" → check de cap del plan + resume del host + status="running".
//   - "building"/"starting" → espera a que la VM termine de bootear.
//   - otro (lost/error) → throw claro (para agentes denik usamos suspend-only,
//     así que este caso no debería ocurrir).
// A diferencia de resumeAgent NO exige ownership por ctx (el embed ya autenticó
// vía embedToken); opera por la fila del Agent. El resume del host se rutea con
// el ownerId (callHost resuelve el box desde Agent.host del dueño).
export async function wakeAgentForMessage(agentId: string): Promise<void> {
  let row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row) throw new Error("agent not found");

  // Espera de boot si la VM aún está levantando (cold create reciente).
  if (row.status === "building" || row.status === "starting") {
    for (let i = 0; i < 30 && (row.status === "building" || row.status === "starting"); i++) {
      await new Promise((r) => setTimeout(r, 1000));
      row = await db.agent.findUnique({ where: { id: agentId } });
      if (!row) throw new Error("agent not found");
    }
  }

  if (row.status === "running") {
    await db.agent
      .update({ where: { id: agentId }, data: { lastMessageAt: new Date() } })
      .catch(() => {});
    return;
  }

  // Caja desaparecida (o bring-up fallido): un agente ACP se vuelve a levantar sobre la
  // misma fila. Para el resto sigue siendo terminal.
  if ((row.status === "lost" || row.status === "error") && row.protocol === "acp") {
    await ensureAgentBox(agentId);
    return;
  }

  if (row.status !== "suspended") {
    throw new Error(
      `agent is ${row.status}${row.status === "error" && row.lastError ? ` (${row.lastError})` : ""}; cannot wake for message`
    );
  }

  // Cap del plan ANTES de resumir: el resume del host NO pasa por createSandbox,
  // así que sin este check una avalancha de primeros-mensajes podría sobre-suscribir
  // la RAM del box. Mismo denominador que createSandbox/spawnVm (plan + add-ons).
  // fail-open: si no podemos resolver el conteo, dejamos pasar el resume.
  const owner = await db.user.findUnique({ where: { id: row.ownerId } });
  if (owner) {
    try {
      const plan = PLANS[getUserPlan(owner)];
      const ctx: AuthContext = { user: owner, scopes: ["WRITE"] };
      const list = await listSandboxes(ctx).catch(() => [] as SandboxRecord[]);
      const active = (Array.isArray(list) ? list : []).filter(countsAsAgentBox).length;
      const { getReservedCapacity } = await import("./sandboxReservations");
      const reserved = await getReservedCapacity(owner.id).catch(() => ({ machines: 0, agents: 0 }));
      const budget = plan.concurrentSandboxes + reserved.machines;
      if (active >= budget) {
        throw new Response(
          JSON.stringify({
            error: "SandboxLimitReached",
            message: `Límite de ${budget} agentes activos alcanzado; intenta de nuevo en un momento.`,
            active,
            max: budget,
          }),
          { status: 503, headers: { "content-type": "application/json", "Retry-After": "10" } }
        );
      }
    } catch (e) {
      if (e instanceof Response) throw e; // cap hit → propaga
      // cualquier otro fallo del check = fail-open
    }
  }

  await callHost<{ ok: true }>(
    "POST",
    `/v1/sandbox/${row.sandboxId}/resume`,
    {},
    row.ownerId
  );
  await db.agent.update({
    where: { id: agentId },
    data: { status: "running", lastMessageAt: new Date() },
  });
}

// ensureAgentBox: la caja de un agente ACP desapareció del host (janitor, rebake,
// restart) y hay que levantarla otra vez SOBRE LA MISMA FILA: mismo agentId, mismo
// embedToken, mismo dominio `acp-<id>`. Se pierde /data (memoria de goose); se acepta.
//
// Idempotente y serializado por agentId: dos turnos concurrentes contra un agente
// muerto deben esperar a la MISMA recreación, no crear dos cajas. Si la caja existe
// (running/suspended/building) no toca nada: dormida la despierta el proxy del host.
// Lo llama `POST /api/v2/agents/:id/revive` (Ghosty Teams ante «caja no existe») y
// `wakeAgentForMessage` (el widget/embed de EasyBits, mismo trato).
const reviveInFlight = new Map<string, Promise<AgentRecord>>();

export async function ensureAgentBox(agentId: string): Promise<AgentRecord> {
  const pending = reviveInFlight.get(agentId);
  if (pending) return pending;
  const run = reviveAgentBox(agentId).finally(() => reviveInFlight.delete(agentId));
  reviveInFlight.set(agentId, run);
  return run;
}

async function reviveAgentBox(agentId: string): Promise<AgentRecord> {
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row) throw new Error("agent not found");
  const owner = await db.user.findUnique({ where: { id: row.ownerId } });
  if (!owner) throw new Error("agent owner not found");
  // READ también: resolveTemplate (listTemplates) y getSandbox lo exigen. Con sólo WRITE el
  // revive lanzaba un 403 (Response, no Error) en cuanto la caché de templates caducaba.
  const ctx: AuthContext = { user: owner, scopes: ["READ", "WRITE"] };

  // ¿De verdad no existe? El status cacheado puede mentir en las dos direcciones.
  // Excepción: caja viva con el último arranque fallido (lastError) → se reintenta el
  // arranque SOBRE ESA caja más abajo, en vez de declararla running por responder.
  let retryOnBox = false;
  if (row.status !== "lost") {
    const real = await probeRealStatus(ctx, row).catch(() => null);
    if (real !== "lost") {
      retryOnBox = row.status === "error" && !!row.lastError && real === "running";
      if (!retryOnBox) {
        const next = reconcileAgentStatus(row, real);
        if (next) {
          await db.agent.update({ where: { id: agentId }, data: { status: next } }).catch(() => {});
          return toAgentRecord({ ...row, status: next });
        }
        return toAgentRecord(row);
      }
    }
  }
  if ((row.protocol ?? "sse") !== "acp") {
    throw new Error("only ACP agents can be revived; recreate this agent");
  }
  if (!row.spawnEnv) {
    throw new Error("this agent predates revive support (no spawn env recorded); recreate it");
  }
  const env = JSON.parse(decryptSecret(row.spawnEnv)) as Record<string, string>;
  // Sin esto, una caja recreada volvía SIN los MCP del dueño: responde igual, sólo que
  // sin tools — el fallo más caro de diagnosticar que tiene la flota.
  const mcpServers = row.acpMcpServers
    ? (JSON.parse(decryptSecret(row.acpMcpServers)) as AcpMcpServer[])
    : undefined;
  const template = row.template as SandboxTemplate;
  const tpl = await resolveTemplate(ctx, template);
  const port = row.port ?? tpl.agent?.port ?? 3000;
  const messagePath = row.messagePath ?? tpl.agent?.message_path ?? "/acp";

  if (retryOnBox) {
    console.log(`[agent-revive] ${agentId}: box ${row.sandboxId} alive but its last start failed, retrying start`);
    try {
      const up = await bringUpAgentRuntime(ctx, {
        agentId,
        sandboxId: row.sandboxId,
        template,
        tpl,
        env,
        embedToken: row.embedToken,
        protocol: "acp",
        port,
        messagePath,
        mcpServers,
      });
      const updated = await db.agent.update({
        where: { id: agentId },
        data: { status: "running", lastError: null, lastMessageAt: new Date(), ...up },
      });
      return toAgentRecord(updated);
    } catch (e) {
      const reason = await markAgentStartFailed(agentId, e);
      throw new Error(`agent failed to start: ${reason}`);
    }
  }

  console.log(`[agent-revive] ${agentId}: box ${row.sandboxId} is gone, recreating`);
  const sb = await createSandbox(ctx, {
    template,
    timeoutSeconds: ACP_IDLE_SECONDS,
    name: row.name ?? undefined,
    suspendOnIdle: true,
    persistent: true,
    hardTtlSeconds: ACP_HARD_TTL_SECONDS,
    kind: "embed",
    budgetReplacing: row.sandboxId,
    // La caja nace ya sabiendo su bootstrap. Sin esto, un agente al que se le
    // perdió la caja volvería sin la parte que lo mantenía al día — y el fallo
    // sería invisible: responde, sólo que con el mundo de hace días.
    ...(row.bootstrap ? { metadata: { eb_boot: row.bootstrap } } : {}),
  });
  await db.agent.update({
    where: { id: agentId },
    data: {
      sandboxId: sb.sandboxId,
      status: "building",
      acpSessionId: null,
      acpTransportSessionId: null,
      expiresAt: sb.expiresAt ? new Date(sb.expiresAt) : null,
    },
  });
  try {
    const up = await bringUpAgentRuntime(ctx, {
      agentId,
      sandboxId: sb.sandboxId,
      template,
      tpl,
      env,
      embedToken: row.embedToken,
      protocol: "acp",
      port,
      messagePath,
      mcpServers,
    });
    const updated = await db.agent.update({
      where: { id: agentId },
      data: { status: "running", lastError: null, lastMessageAt: new Date(), ...up },
    });
    console.log(`[agent-revive] ${agentId}: up on ${sb.sandboxId} at ${up.agentUrl}`);
    return toAgentRecord(updated);
  } catch (e) {
    const reason = await markAgentStartFailed(agentId, e);
    throw new Error(`agent failed to start: ${reason}`);
  }
}

// markAgentLost: caller (UI loader) ya detectó que el sandbox subyacente
// no responde (probe HTTP falló). Persiste el estado en Mongo así otros
// consumidores no ven datos engañosos. Truncate expiresAt a now() para
// que los countdowns de UI no mientan.
export async function markAgentLost(
  ctx: AuthContext,
  agentId: string
): Promise<{ ok: true }> {
  requireScope(ctx, "WRITE");
  const row = await db.agent.findUnique({ where: { id: agentId } });
  if (!row || row.ownerId !== ctx.user.id) {
    throw new Error("agent not found");
  }
  await db.agent.update({
    where: { id: agentId },
    data: { status: "lost", expiresAt: new Date() },
  });
  return { ok: true };
}

// resolveAgentByEmbedToken: read-only path for embed auth in apiAuth helper.
// Returns the agent if the token matches; null otherwise. Does NOT enforce
// scope — caller decides what the embed token is allowed to do.
export async function findAgentByEmbedToken(token: string): Promise<AgentRecord | null> {
  if (!token.startsWith("agt_")) return null;
  const row = await db.agent.findUnique({ where: { embedToken: token } });
  return row ? toAgentRecord(row) : null;
}

// openAgentChunkStream: high-level. Resuelve el agent record, dispatcha
// por protocol y devuelve un ReadableStream UNIFORME con eventos
// {type:"chunk"|"done"|"error"} sin importar si el upstream es chat-runtime
// SSE o Goose ACP. El embed widget consume esto sin saber qué protocolo
// está atrás.
//
// Used by /api/v2/agents/:id/message (route público) y por messageAgent
// (sync MCP tool).
export async function openAgentChunkStream(
  agent: Pick<
    AgentRecord,
    | "agentId"
    | "ownerId"
    | "sandboxId"
    | "protocol"
    | "port"
    | "messagePath"
    | "acpSessionId"
    | "acpTransportSessionId"
    | "embedToken"
    | "template"
  >,
  body: {
    content: string;
    sessionId?: string;
    denikApiKey?: string;
    engineApiKey?: string;
    appendSystemPrompt?: string;
    mcpServers?: Record<string, unknown>;
    disabledBuiltins?: string[];
    toolGroup?: string;
    turnEnv?: Record<string, string>;
  }
): Promise<ReadableStream<Uint8Array>> {
  const protocol = agent.protocol ?? "sse";
  if (protocol === "sse") {
    // Pass-through: chat-runtime ya emite {type:"token"|"done"} format.
    // Translate "token" → "chunk" so downstream consumers ven el mismo
    // shape unificado.
    const upstream = await openAgentMessageStream(agent.sandboxId, agent.ownerId, {
      content: body.content,
      sessionId: body.sessionId,
      // Per-message denik org key (fleetAgent/Nik): scope del MCP denik por turno.
      denikApiKey: body.denikApiKey,
      // Per-message credencial del motor del tenant (BYOK).
      engineApiKey: body.engineApiKey,
      // Per-message personalización por-org (capa 3, append).
      appendSystemPrompt: body.appendSystemPrompt,
      // Per-message MCP custom servers (resueltos por grupo en fleetAgentOperations).
      mcpServers: body.mcpServers,
      // Per-message builtins apagados por grupo (ej. ["easybits"]).
      disabledBuiltins: body.disabledBuiltins,
      // Per-message tool group (capacidades per-número).
      toolGroup: body.toolGroup,
      // Per-turn env for code-mode capabilities (e.g. ELEVENLABS_API_KEY).
      turnEnv: body.turnEnv,
      port: agent.port ?? undefined,
      path: agent.messagePath ?? undefined,
    });
    return mapSSETokenToChunk(upstream.stream);
  }
  if (protocol === "acp") {
    if (!agent.acpSessionId) {
      throw new Error("ACP agent missing sessionId — handshake not completed");
    }
    if (!agent.acpTransportSessionId) {
      throw new Error("ACP agent missing transport session id");
    }
    const promptId = Date.now() & 0x7fffffff;
    const acpToken = await acpTokenForAgent(agent);
    const upstream = await openAgentMessageStream(agent.sandboxId, agent.ownerId, {
      port: agent.port ?? 3284,
      path: agent.messagePath ?? "/acp",
      headers: {
        ...ACP_HEADERS,
        ...acpAuthHeaders(acpToken),
        "Acp-Session-Id": agent.acpTransportSessionId,
      },
      rawBody: {
        jsonrpc: "2.0",
        id: promptId,
        method: "session/prompt",
        params: {
          sessionId: agent.acpSessionId,
          prompt: [{ type: "text", text: body.content }],
        },
      },
    });
    return transformAcpStream(upstream.stream, promptId);
  }
  if (protocol === "http") {
    // Ghostyclaw expone /chat con shape simple {content, sessionId} y emite
    // SSE en formato unificado {type:"chunk"|"done"|"error"} directamente —
    // NO necesita el mapper de OpenAI deltas. Path separado del openclaw
    // gateway que sí es OpenAI-compatible.
    if (agent.template === "ghostyclaw") {
      const upstream = await openAgentMessageStream(agent.sandboxId, agent.ownerId, {
        port: agent.port ?? 8787,
        path: agent.messagePath ?? "/chat",
        method: "POST",
        headers: {
          Authorization: `Bearer ${agent.embedToken}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        rawBody: {
          content: body.content,
          sessionId: body.sessionId,
        },
      });
      // Passing the raw fetch ReadableStream straight to the Response body
      // doesn't keep the upstream open through Fly's proxy — the response
      // closes with 0 bytes received. Wrap in an explicit ReadableStream
      // with a getReader pump (same pattern as mapSSETokenToChunk /
      // mapOpenAIDeltaToChunk / transformAcpStream below) so each chunk is
      // enqueued + flushed individually. Pass-through 1:1, no event mapping
      // needed because /chat already emits {type:"chunk"|"done"|"error"}.
      return passThroughSSEStream(upstream.stream);
    }
    // OpenClaw gateway expone /v1/chat/completions compatible con OpenAI.
    // POST con stream:true → SSE con OpenAI delta chunks. Bearer token =
    // embedToken (createAgent lo inyecta como OPENCLAW_GATEWAY_TOKEN).
    const upstream = await openAgentMessageStream(agent.sandboxId, agent.ownerId, {
      port: agent.port ?? 18789,
      path: agent.messagePath ?? "/v1/chat/completions",
      method: "POST",
      headers: {
        Authorization: `Bearer ${agent.embedToken}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      rawBody: {
        // OpenClaw accepts `openclaw` (default agent) or `openclaw/<agentId>`
        // — the literal `<template>/default` form returns 400 "Invalid model"
        // in current upstream (v2026.5.7). Use the bare template name to
        // route to the configured default agent.
        model: agent.template,
        messages: [{ role: "user", content: body.content }],
        stream: true,
        user: body.sessionId ?? "default",
      },
    });
    return mapOpenAIDeltaToChunk(upstream.stream);
  }
  throw new Error(`Unsupported agent protocol: ${protocol}`);
}

// Translate OpenAI-compatible SSE chunks (`data: {choices:[{delta:{content}}]}`)
// to unified {type:"chunk",value} stream. Stops on `data: [DONE]` → emits
// {type:"done"}. Network errors → {type:"error",message}.
function mapOpenAIDeltaToChunk(
  upstream: ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader();
      const emit = (evt: unknown) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(evt)}\n\n`));
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n\n")) !== -1) {
            const event = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 2);
            for (const line of event.split("\n")) {
              if (!line.startsWith("data: ")) continue;
              const payload = line.slice(6);
              if (payload === "[DONE]") {
                emit({ type: "done" });
                continue;
              }
              try {
                const parsed = JSON.parse(payload) as {
                  choices?: Array<{ delta?: { content?: string } }>;
                };
                const text = parsed.choices?.[0]?.delta?.content ?? "";
                if (text) emit({ type: "chunk", value: text });
              } catch {
                // ignore malformed payloads
              }
            }
          }
        }
      } catch (e) {
        emit({ type: "error", message: e instanceof Error ? e.message : String(e) });
      } finally {
        controller.close();
      }
    },
  });
}

// Translate chat-runtime SSE events {type:"token",value} → unified {type:"chunk",value}.
// Pass-through {type:"done"} and {type:"error"} verbatim.
// Byte-level pass-through wrap of an upstream fetch body. Required for
// ghostyclaw /chat because returning the raw upstream.stream straight to
// a Response() doesn't survive Fly's proxy — the connection closes with
// no bytes flushed. Same pattern as the other transformers below, just
// without event transformation.
function passThroughSSEStream(
  upstream: ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
      } catch (err) {
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: "error", message: err instanceof Error ? err.message : String(err) })}\n\n`
          )
        );
      } finally {
        controller.close();
      }
    },
  });
}

export function mapSSETokenToChunk(
  upstream: ReadableStream<Uint8Array>
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  return new ReadableStream({
    async start(controller) {
      const reader = upstream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n\n")) !== -1) {
            const event = buffer.slice(0, nl);
            buffer = buffer.slice(nl + 2);
            for (const evt of parseSSEDataLines(event) as Array<{
              type?: string;
              value?: string;
              message?: string;
            }>) {
              if (evt.type === "token" && typeof evt.value === "string") {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "chunk", value: evt.value })}\n\n`
                  )
                );
              } else if (evt.type === "tool" && typeof (evt as { name?: string }).name === "string") {
                // Tool del agente → checklist en vivo. Pasa TAL CUAL (id, phase, ok, detail…): el
                // cierre llega con `name: ""` y `phase: "end"`; sin `phase` se leía como OTRA tool que
                // empieza sin nombre («tool ×N» en el piloto) y ninguna se cerraba.
                const t = evt as { name: string; id?: string; phase?: string; ok?: boolean; detail?: string; command?: string; todos?: unknown; result?: unknown };
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "tool", name: t.name, id: t.id, phase: t.phase, ok: t.ok, detail: t.detail, command: t.command, todos: t.todos, result: t.result })}\n\n`
                  )
                );
              } else if (evt.type === "done") {
                controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
              } else if (evt.type === "error") {
                controller.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ type: "error", message: evt.message ?? "unknown" })}\n\n`
                  )
                );
              }
            }
          }
        }
      } finally {
        controller.close();
      }
    },
  });
}

// messageAgent: sync wrapper sobre openAgentChunkStream. Para MCP callers
// (non-streaming). Real-time streaming va por /api/v2/agents/:id/message.
export async function messageAgent(
  ctx: AuthContext,
  params: { agentId: string; content: string; sessionId?: string }
): Promise<{ content: string; tokens: number; usage?: AgentTurnUsage }> {
  requireScope(ctx, "WRITE");
  const row = await db.agent.findUnique({ where: { id: params.agentId } });
  if (!row || !(await agentAccess(ctx, row.ownerId))) {
    throw new Error("agent not found");
  }
  const stream = await openAgentChunkStream(toAgentRecord(row), {
    content: params.content,
    sessionId: params.sessionId,
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let assembled = "";
  let chunks = 0;
  let usage: AgentTurnUsage | undefined;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf("\n\n")) !== -1) {
      const event = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 2);
      for (const evt of parseSSEDataLines(event) as Array<
        {
          type?: string;
          value?: string;
          message?: string;
        } & Partial<AgentTurnUsage>
      >) {
        if (evt.type === "chunk" && typeof evt.value === "string") {
          assembled += evt.value;
          chunks++;
        } else if (evt.type === "usage" && typeof evt.totalTokens === "number") {
          usage = {
            inputTokens: evt.inputTokens ?? 0,
            outputTokens: evt.outputTokens ?? 0,
            totalTokens: evt.totalTokens,
            ...(evt.cachedReadTokens ? { cachedReadTokens: evt.cachedReadTokens } : {}),
            ...(evt.cachedWriteTokens ? { cachedWriteTokens: evt.cachedWriteTokens } : {}),
          };
        } else if (evt.type === "error") {
          throw new Error(`agent stream error: ${evt.message}`);
        }
      }
    }
  }
  // `tokens` era el CONTEO DE CHUNKS SSE con nombre de tokens, y hay callers que ya lo
  // leen: se conserva el campo, pero si el agente reportó consumo real, ése manda.
  return { content: assembled, tokens: usage?.totalTokens ?? chunks, usage };
}
