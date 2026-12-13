// ─────────────────────────────────────────────────────────────────────────────
// MCP server — ÚNICA fuente de verdad de las tools de EasyBits.
//
// Sirve el endpoint Streamable-HTTP en /api/mcp (ver app/routes/api/mcp.ts).
// El paquete npm `@easybits.cloud/mcp` (packages/mcp/) NO duplica tools:
// es un proxy stdio→HTTP que reenvía todo JSON-RPC a este servidor.
//
// Consecuencias:
//  • Añadir o cambiar una tool aquí la expone automáticamente a todos los
//    clientes (Claude Desktop/Code via npx, claude.ai connector, Cursor, etc.)
//    después del siguiente deploy a Fly.
//  • NO hay que republicar @easybits.cloud/mcp cuando cambian tools —
//    solo se republica si cambia la lógica del proxy (transport, auth, CLI).
//  • Si una tool nueva no aparece en un cliente: verificar (1) deploy a Fly,
//    (2) que esté en el toolGroup correcto en toolGroups.ts, (3) que el
//    cliente tenga el conector configurado.
// ─────────────────────────────────────────────────────────────────────────────
import { maiImageFiller } from "../images/maiFill";
import { engineChoicesFor, getSiteTheme, listSiteSummaries, setSiteEngine, setSiteTheme } from "~/.server/core/siteOperations";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { SANDBOX_TEMPLATES } from "../sandbox/schemas";
import { MAX_SANDBOX_TTL_SECONDS } from "../../lib/plans";
import { filePreviewHtml, fileUploadHtml, fileListHtml } from "./apps/html";
import { registerStructuredDocTool } from "./structured/tool";
import { applyToolAnnotations } from "./toolAnnotations";
import { COPILOT_KEY_NAME } from "~/.server/core/userCronOperations";
import { isInternalSecretName } from "~/lib/secrets";
import { CLAUDE_DIRECTORY_DESCRIPTION_EDITS, GROUP_ALLOWLISTS, GROUP_HIDDEN_SCOPE, DYNAMIC_ONLY_TOOLS, TOOL_GROUPS, isStrictGroup, type ToolGroupKey } from "./toolGroups";
import { importHtml, type ImportHtmlInput } from "./tools/importHtml";
import { registerAdminCronTools } from "./tools/adminCrons";
import { registerUserCronTools } from "./tools/userCrons";
import { registerInboxTools } from "./tools/inboxes";
import { registerLiveDocTools } from "./tools/liveDocs";
import { safeImageBlock } from "./safeImageBlock";
import { offloadOversizedRead } from "./offloadOversizedRead";
import { installDynamicTools } from "./dynamicTools";
import { resolveFormat as resolveSocialFormat, SOCIAL_PRESET_KEYS } from "../core/socialPresets";
import { ok, fail, paginate, failService } from "./responses";
import { COMPARE_RENDER_DESC, compareRenderShape, compareRenderHint } from "./compareRenderTool";
import { CLONE_PDF_DESC, clonePdfShape, clonePdfHint } from "./clonePdfTool";
import {
  gitCheckout,
  gitClone,
  gitCommit,
  gitLog,
  gitPull,
  gitPush,
  gitStatus,
} from "../core/gitOperations";

// Legacy quotation/fast-pdf tools are hidden by default so the agent does not
// get confused during the structured_doc experiment. Document v4 tools
// (create_document, set_page_html, add_page, deploy_document, etc.) stay
// visible — they are the current editing path. Set EXPOSE_LEGACY_DOC_TOOLS=true
// to restore the fast/quotation ones.
const EXPOSE_LEGACY_DOC_TOOLS = process.env.EXPOSE_LEGACY_DOC_TOOLS === "true";
const LEGACY_DOC_TOOLS = new Set([
  "create_quotation", "edit_quotation",
  "fast_quotation", "fast_pdf", "edit_fast_pdf",
  "create_document_from_cfdi",
]);
import {
  listFiles,
  getFile,
  findFileByStorageKey,
  uploadFile,
  deleteFile,
  restoreFile,
  shareFile,
  updateFile,
  listDeletedFiles,
  generateShareToken,
  listShareTokens,
  listWebsites,
  createWebsite,
  getWebsite,
  updateWebsite,
  deleteWebsite,
  getUsageStats,
  bulkDeleteFiles,
  bulkUploadFiles,
  listPermissions,
  duplicateFile,
  revokeShareToken,
  revokePermission,
  listWebsiteFiles,
} from "../core/operations";
import {
  addCustomDomain,
  verifyCustomDomain,
  removeCustomDomain,
  listCustomDomains,
  setDomainApex,
  autoConfigureDomainDns,
  undoDomainDns,
} from "../core/customDomainOperations";
import { mailmaskConnection } from "../core/mailmaskOperations";
import { getDocsMarkdown, VALID_SECTIONS } from "../docs/reference";
import {
  listWebhooks,
  createWebhook,
  getWebhook,
  updateWebhookConfig,
  deleteWebhookById,
} from "../core/webhookOperations";
import { WEBHOOK_EVENTS } from "../webhooks";
import { listFleetMessages } from "../core/fleetAgentOperations";
import { getLearningProgress } from "../core/courseProgress";
import {
  createPaymentLink,
  listPaymentLinks,
} from "../core/paymentOperations";
import { addContact, listContacts } from "../core/contactOperations";
import {
  createBroadcast,
  sendBroadcast,
  listBroadcasts,
} from "../core/broadcastOperations";
import { sendTransactional } from "../emails/sendTransactional";
import {
  listDatabases,
  createDatabase,
  getDatabase,
  deleteDatabase,
  queryDatabase,
  execDatabase,
  importDatabase,
} from "../core/databaseOperations";
import {
  createSandbox,
  listSandboxes,
  getSandbox,
  destroySandbox,
  extendSandbox,
  suspendSandbox,
  setSandboxIdlePolicy,
  resumeSandbox,
  snapshotSandbox,
  listSnapshots,
  deleteSnapshot,
  createTemplateSnapshot,
  listTemplateSnapshots,
  deleteTemplateSnapshot,
  forkSandbox,
  execCommand,
  runCode,
  writeFile as sandboxWriteFile,
  readFile as sandboxReadFile,
  listFiles as sandboxListFiles,
  deleteFile as sandboxDeleteFile,
  moveFile as sandboxMoveFile,
  mkdir as sandboxMkdir,
  editFile as sandboxEditFile,
  readLogs as sandboxReadLogs,
  runtimeControl as sandboxRuntimeControl,
  applyPatch as sandboxApplyPatch,
  exposeSandboxPort,
  exposeSandboxRawPort,
  unexposeSandboxRawPort,
  setSandboxNetworkPolicy,
  getSandboxNetworkPolicy,
  enableSandboxSsh,
  disableSandboxSsh,
  addSandboxDomain,
  removeSandboxDomain,
  listSandboxDomains,
  verifySandboxDomain,
  execBackground,
  execBackgroundList,
  execBackgroundStatus,
  execBackgroundKill,
  runCell,
  kernelRestart,
  listTemplates,
  createAgent,
  messageAgent,
  spawnAutonomous,
  spawnGhosty,
  listAgents,
  destroyAgent,
  sandboxAdmin,
  setSandboxBootstrap,
} from "../core/sandboxOperations";
import {
  buyMachine,
  assertCanSellHosting,
  setMachineSleep,
  createPermanent,
  makePermanent,
  listPermanent,
  releasePermanent,
  restoreMachine,
} from "../core/machineOperations";
import {
  launchApp,
  getRunspec,
  setRunspec,
  publishRelease,
  listReleases,
  applyRelease,
  restartMachine,
  recreateFromRelease,
  deleteRelease,
  listMachineSecrets,
  setMachineSecrets,
  unsetMachineSecret,
  readMachineLogs,
} from "../core/releaseOperations";
import {
  disablePushDeploy,
  enablePushDeploy,
  getPushDeployStatus,
} from "../core/pushDeployOperations";
import {
  listBackups,
  createBackup,
  restoreFromBackup,
} from "../core/machineBackupOperations";
import { grantAccess, revokeAccess, listAccess } from "../delegation";
import {
  HOSTING_CATALOG,
  TIER_ORDER,
  SELLABLE_TIERS,
  DISK_ADDON_GB,
  DISK_ADDON_PRICE,
} from "../../lib/hostingCatalog";
import {
  destroyAgentRun,
  enqueueAgentRun,
  getAgentRunStatus,
} from "../core/agentOperations";
import { installSkill } from "../core/skillsOperations";
import {
  startRecording,
  stopRecording,
  listRecordings,
  recordTask,
} from "../core/recordingOperations";
import {
  createRoom,
  startStudioRecording,
  stopStudioRecording,
  listStudioRecordings,
} from "../core/studioOperations";
import {
  createSecret,
  deleteSecretByName,
  listSecrets,
} from "../core/secretOperations";
import {
  listDocuments,
  getDocument,
  createDocument,
  updateDocument,
  deleteDocument,
  addPage,
  deletePage,
  reorderPages,
  deployDocument,
  unpublishDocument,
  generateDocumentAI,
  refineDocumentSection,
  regenerateDocumentPage,
  setPageHtml,
  getPageHtml,
  getSectionHtml,
  setSectionHtmlBySelector,
  replaceHtmlInPage,
  enhanceDocumentPrompt,
  createDocumentFromCFDI,
  createQuotation,
  editQuotation,
  createScreeningReport,
  editScreeningReport,
  createGeoScorecard,
  editGeoScorecard,
  createTournamentSchedule,
  editTournamentSchedule,
  uploadPdfToStorage,
} from "../core/documentOperations";
import {
  listVideoProjects,
  getVideoProject,
  createVideoProject,
  updateVideoProject,
  deleteVideoProject,
  addScene,
  setScene,
  deleteScene,
  reorderScenes,
  setVideoAudio,
  attachVideoAsset,
  renderVideoProject,
} from "../core/videoProjectOperations";
import { createFormConfig, generateFormHtml, escapeHtml } from "../core/formOperations";
import { db } from "../db";
import type { AuthContext } from "../apiAuth";
import { requireScope } from "../apiAuth";
import { buildCapabilitiesView, applyCapabilityAction, CAPABILITY_ACTIONS } from "../core/fleetCapabilityActions";
import { checkSandboxRateLimit } from "../rateLimiter";

type AutoDeployInfo =
  | { autoDeployed: true; url: string; slug: string; pdfUrl?: string; customUrl?: string }
  | { autoDeployed: false };

async function autoDeployIfPublished(ctx: AuthContext, documentId: string): Promise<AutoDeployInfo> {
  try {
    const doc = await db.landing.findUnique({ where: { id: documentId }, select: { status: true } });
    if (doc?.status === "PUBLISHED") {
      const result = await deployDocument(ctx, documentId);
      return {
        autoDeployed: true,
        url: result.url,
        slug: result.slug,
        pdfUrl: result.pdfUrl,
        customUrl: result.customUrl,
      };
    }
  } catch (e) {
    console.error("[auto-deploy] failed for", documentId, e);
  }
  return { autoDeployed: false };
}

// Tools que tocan el host de sandboxes (caja única RAM-bound). El override de
// `server.tool` (abajo) envuelve sus handlers con un rate limit keyed por API
// key/usuario, compartido con el path REST (mismo bucket `sb:create`/`sb:op`).
// "create" = spawn de microVM/agente (caro); "op" = todo lo demás que carga el host.
// FleetAgent del caller: mismo error para "no existe" y "no es tuyo" (no filtra existencia).
async function ownedFleetAgent(ctx: AuthContext, fleetAgentId: string) {
  const fa = await db.fleetAgent.findUnique({ where: { id: fleetAgentId } });
  if (!fa || fa.ownerId !== ctx.user.id) throw new Error("fleet agent not found");
  return fa;
}

const SANDBOX_TOOL_KIND: Record<string, "create" | "op"> = {
  // Spawns (comparten el presupuesto de 10/min)
  sandbox_create: "create",
  agent_create: "create",
  ghosty_spawn: "create",
  goose_spawn: "create",
  agent_run: "create",
  create_machine: "create",
  make_permanent: "create",
  launch_app: "create",
  deploy_machine: "create",
  redeploy_machine: "create",
  create_backup: "create",
  set_machine_runspec: "op",
  get_machine_runspec: "op",
  list_machine_releases: "op",
  rollback_machine: "op",
  push_deploy: "op",
  delete_machine_release: "op",
  list_backups: "op",
  restore_machine_from_backup: "op",
  list_machines: "op",
  release_machine: "op",
  restore_machine: "op",
  grant_access: "op",
  revoke_access: "op",
  list_access: "op",
  list_machine_templates: "op",
  sandbox_admin: "op",
  // Ops (120/min)
  sandbox_list: "op",
  sandbox_status: "op",
  sandbox_destroy: "op",
  sandbox_extend: "op",
  sandbox_suspend: "op",
  sandbox_resume: "op",
  sandbox_exec: "op",
  sandbox_run_code: "op",
  sandbox_template_snapshot: "op",
  sandbox_list_template_snapshots: "op",
  sandbox_delete_template_snapshot: "op",
  sandbox_run_cell: "op",
  sandbox_kernel_restart: "op",
  sandbox_files_write: "op",
  sandbox_files_read: "op",
  sandbox_files_list: "op",
  sandbox_files_delete: "op",
  sandbox_files_move: "op",
  sandbox_files_mkdir: "op",
  sandbox_expose_port: "op",
  sandbox_expose_raw_port: "op",
  sandbox_ssh_enable: "op",
  sandbox_ssh_disable: "op",
  sandbox_unexpose_raw_port: "op",
  sandbox_set_network_policy: "op",
  sandbox_get_network_policy: "op",
  sandbox_domain_add: "op",
  sandbox_domain_remove: "op",
  sandbox_domain_list: "op",
  sandbox_domain_verify: "op",
  sandbox_exec_background: "op",
  sandbox_exec_list: "op",
  sandbox_exec_status: "op",
  sandbox_exec_kill: "op",
  sandbox_set_bootstrap: "op",
  sandbox_git_status: "op",
  sandbox_git_log: "op",
  agent_run_status: "op",
  agent_run_destroy: "op",
  agent_message: "op",
  agent_list: "op",
  fleet_agent_list: "op",
  fleet_agent_capabilities: "op",
  fleet_agent_configure: "op",
  agent_install_skill: "op",
  agent_record: "op",
  agent_recording_start: "op",
  agent_recording_stop: "op",
  agent_recording_list: "op",
  call_create: "op",
  call_record: "op",
  call_stop: "op",
  call_status: "op",
  call_files: "op",
  call_destroy: "op",
  service_start: "op",
  service_stop: "op",
  service_status: "op",
};

// Envuelve un handler MCP con el rate limit de sandbox. Fail-open si no hay
// identificador (auth ya se valida en handler.ts antes del dispatch).
function withSandboxRateLimit(
  kind: "create" | "op",
  handler: (params: any, extra: any) => Promise<any>
) {
  return async (params: any, extra: any) => {
    const ctx = extra?.authInfo as AuthContext | undefined;
    const id = ctx?.apiKey?.id ?? ctx?.user?.id;
    if (id) {
      const rl = await checkSandboxRateLimit(id, kind);
      if (!rl.allowed) {
        return fail("Rate limit exceeded", { kind, retryAfterSeconds: rl.retryAfterS });
      }
    }
    return handler(params, extra);
  };
}

export function wrapHandler<T>(fn: (params: T, extra: any) => Promise<any>) {
  return async (params: T, extra: any) => {
    try {
      return await fn(params, extra);
    } catch (err) {
      if (err instanceof Response) {
        const body = await err.json().catch(() => ({ error: "Unknown error" }));
        return fail(body.error || body.message || "Unknown error", { status: err.status });
      }
      return fail(err instanceof Error ? err.message : String(err));
    }
  };
}

export function createMcpServer(groups?: string[], denyTools?: string[]) {
  const server = new McpServer({
    name: "easybits",
    version: "1.0.0",
  });

  // --- UI Resources (MCP Apps) — always loaded ---

  registerAppResource(
    server,
    "File Preview",
    "ui://easybits/file-preview",
    { description: "Inline file preview with media player" },
    async () => ({
      contents: [{
        uri: "ui://easybits/file-preview",
        mimeType: RESOURCE_MIME_TYPE,
        text: filePreviewHtml,
      }],
    })
  );

  registerAppResource(
    server,
    "File Upload",
    "ui://easybits/file-upload",
    { description: "Drag and drop file upload" },
    async () => ({
      contents: [{
        uri: "ui://easybits/file-upload",
        mimeType: RESOURCE_MIME_TYPE,
        text: fileUploadHtml,
      }],
    })
  );

  registerAppResource(
    server,
    "File List",
    "ui://easybits/file-list",
    { description: "Interactive file list with click-to-preview" },
    async () => ({
      contents: [{
        uri: "ui://easybits/file-list",
        mimeType: RESOURCE_MIME_TYPE,
        text: fileListHtml,
      }],
    })
  );

  // --- Register tool groups ---
  // We ALWAYS register every category. The selected groups merely determine
  // which tools are visible in `tools/list` — non-selected tools stay in
  // `_registeredTools` (disabled) so `discover_tools` + `run_tool` can reach
  // them without a session reconnect (see ./dynamicTools.ts).
  // ⚠️ Un grupo DESCONOCIDO se descarta, y esto no es cosmética.
  //
  // Antes cualquier string valía: `needsAllowlist` sólo se activaba si algún grupo pedido
  // tenía allowlist, así que un nombre que no existe —un typo en el arranque de una caja,
  // un toolset renombrado— dejaba `activeAllowlist` en null y eso equivale a `all`: se
  // exponía el catálogo ENTERO, sandbox, flota, pagos y correo incluidos. Y sin ruido: el
  // agente funcionaba, sólo que con todo. El fallo mudo de siempre.
  //
  // Ahora se cae a `core`, que es el suelo. Falla CERRADO.
  const conocidos = new Set<string>([...TOOL_GROUPS.map((g) => g.key), ...Object.keys(GROUP_ALLOWLISTS)]);
  const pedidos = groups?.length ? groups : [];
  const validos = pedidos.filter((g) => conocidos.has(g));
  for (const g of pedidos) {
    if (!conocidos.has(g)) console.warn(`[mcp] toolset desconocido, se ignora: ${JSON.stringify(g)}`);
  }
  const enabled = new Set(validos.length ? validos : ["core"]);

  // ⚠️ `all` junto a un grupo strict EVAPORA el candado: deja `activeAllowlist` en null y con
  // él el scope de `run_tool`, o sea que pedir `ghostyapp,all` devolvería el catálogo entero
  // — el agujero que el strict existe para tapar, y sin una sola señal. Gana el strict.
  if (enabled.has("all") && [...enabled].some(isStrictGroup)) {
    enabled.delete("all");
    console.warn("[mcp] `all` ignorado: hay un toolset strict entre los pedidos");
  }

  // Merge allowlists for all requested groups (e.g. "core,design" = union).
  // Allowlists live in ./toolGroups.ts so the dashboard UI can import the same
  // source of truth (labels, descriptions, tool counts).
  // `enabled.has("all")` ⇒ no filter, every tool stays enabled.
  const needsAllowlist = [...enabled].some(g => g in GROUP_ALLOWLISTS) && !enabled.has("all");
  let activeAllowlist: Set<string> | null = null;
  if (needsAllowlist) {
    activeAllowlist = new Set<string>();
    for (const g of enabled) {
      const list = GROUP_ALLOWLISTS[g as ToolGroupKey];
      if (list) list.forEach(t => activeAllowlist!.add(t));
    }
  }

  // Scope OCULTO: alcanzable por `run_tool`, invisible en `tools/list`. Deliberadamente
  // FUERA de `activeAllowlist` — el pase de `.disable()` de abajo tiene que seguir
  // escondiéndolas; lo único que cambia es hasta dónde llegan las meta-tools.
  const hiddenScope = new Set<string>();
  for (const g of enabled) {
    GROUP_HIDDEN_SCOPE[g as ToolGroupKey]?.forEach((t) => hiddenScope.add(t));
  }

  // Per-tool deny (`-<tool>` entries en el `?tools=`). Default = todas las tools del
  // bucket activas; el user destila una y llega aquí como deny. Subtrae del allowlist
  // (así el scope de run_tool en modo strict también las excluye) y se aplica aparte
  // más abajo para cubrir los grupos SIN allowlist (`all`/`docs`).
  const denySet = denyTools && denyTools.length ? new Set(denyTools) : null;
  if (denySet && activeAllowlist) for (const t of denySet) activeAllowlist.delete(t);
  // ⚠️ Y del scope oculto TAMBIÉN. El pase de deny de más abajo no hace nada sobre una tool
  // que ya está deshabilitada, así que sin esta resta un `-create_website` sería cosmético:
  // seguiría alcanzable por `run_tool`.
  if (denySet) for (const t of denySet) hiddenScope.delete(t);
  // Groups WITHOUT a curated allowlist (`docs`, `sites`, `brand` alone) keep
  // their previous behavior: no filtering — every registered tool stays
  // visible. The new dynamic-discovery meta-tools are appended afterwards.

  // The legacy-tools gate stays a hard skip — those handlers should not even
  // be reachable via run_tool while EXPOSE_LEGACY_DOC_TOOLS is false.
  {
    const originalTool = server.tool.bind(server);
    (server as any).tool = (...args: any[]) => {
      const toolName = typeof args[0] === "string" ? args[0] : undefined;
      if (toolName && !EXPOSE_LEGACY_DOC_TOOLS && LEGACY_DOC_TOOLS.has(toolName)) return;
      // Rate limit de sandbox: envolver el handler (último arg) ANTES de registrar,
      // así el handler guardado en `_registeredTools` ya lleva el guard y `run_tool`
      // queda cubierto sin código extra.
      const kind = toolName ? SANDBOX_TOOL_KIND[toolName] : undefined;
      if (kind && typeof args[args.length - 1] === "function") {
        args[args.length - 1] = withSandboxRateLimit(kind, args[args.length - 1]);
      }
      return (originalTool as any)(...args);
    };
  }

  // Register every category unconditionally. Filtering happens below via
  // .disable() so the SDK keeps the handler but hides the tool from tools/list.
  registerCoreTools(server);
  registerDocTools(server);
  registerSiteTools(server);
  registerBrandTools(server);
  registerVideoTools(server);
  // Copiloto del panel de crons: sólo superusuarios (el handler lo exige, ver adminCrons.ts).
  registerAdminCronTools(server, wrapHandler);
  // Crons del usuario (core + copiloto; con la llave del copiloto sólo proponen).
  registerUserCronTools(server, wrapHandler);
  // Buzones de eventos (webhook propio que llega a la terminal o se guarda para después).
  registerInboxTools(server, wrapHandler);
  registerLiveDocTools(server, wrapHandler);

  // Apply the group's allowlist by disabling tools outside it.
  // Disabled tools stay in `_registeredTools`, so `run_tool` can still
  // dispatch them — they're just hidden from `tools/list`.
  if (activeAllowlist) {
    const all = (server as any)._registeredTools as Record<string, { disable: () => void }>;
    for (const [name, tool] of Object.entries(all)) {
      if (!activeAllowlist.has(name) && typeof tool.disable === "function") {
        tool.disable();
      }
    }
  }

  // Per-tool deny también en grupos SIN allowlist (`all`/`docs`): el bloque de
  // arriba no corre ahí, así que deshabilitamos el deny explícitamente.
  if (denySet) {
    const all = (server as any)._registeredTools as Record<string, { disable?: () => void }>;
    for (const name of denySet) {
      const tool = all[name];
      if (tool && typeof tool.disable === "function") tool.disable();
    }
  }

  // `/api/mcp/claude`: misma tool, descripción sin pistas hacia lo que ahí no existe.
  if (enabled.has("claude")) {
    const all = (server as any)._registeredTools as Record<string, { description?: string }>;
    for (const [name, edits] of Object.entries(CLAUDE_DIRECTORY_DESCRIPTION_EDITS)) {
      const tool = all[name];
      if (!tool?.description) continue;
      for (const [from, to] of edits) tool.description = tool.description.replace(from, to);
    }
  }

  // Dynamic-only tools: hide them from `tools/list` in EVERY group — including
  // `all` and the no-allowlist groups, which the block above leaves untouched.
  // They stay registered, so discover_tools/run_tool still reach them. Lets us
  // demote redundant/legacy tools off every agent's tool picker without deleting.
  {
    const all = (server as any)._registeredTools as Record<string, { disable?: () => void }>;
    for (const name of DYNAMIC_ONLY_TOOLS) {
      const tool = all[name];
      if (tool && typeof tool.disable === "function") tool.disable();
    }
  }

  // Always install the dynamic-discovery meta-tools last so they survive any
  // earlier disable pass and stay reachable regardless of the active group.
  // Strict (Code Mode profile) mode: when `scripting` is among the requested
  // groups, BOUND discover_tools/run_tool to the active allowlist — the agent
  // cannot reach tools outside its profile (no DBs/sandboxes for a "Público"
  // agent), even via run_tool. Other clients (Claude.ai) never send `scripting`
  // → meta-tools keep their full-catalog escape-hatch.
  // Un grupo puede declararse strict POR SÍ SOLO (`ghostyapp`), sin obligar a su caja a
  // pedir un bucket extra que le ensuciaría el `tools/list`.
  const strict = enabled.has("scripting") || [...enabled].some(isStrictGroup);
  const scope =
    strict && activeAllowlist ? new Set<string>([...activeAllowlist, ...hiddenScope]) : null;
  installDynamicTools(server, scope ? { scopeAllowlist: scope } : {});

  // The SDK answers a tools/call for an unknown OR disabled (out-of-group) tool
  // with a raw McpError(-32602 InvalidParams) — bypassing our fail() contract
  // and using the wrong JSON-RPC code. Wrap that path so it speaks the same
  // envelope as the other 158 tools.
  installUnknownToolGuard(server);

  // Título + readOnly/destructive en TODAS (requisito del directorio de Claude).
  applyToolAnnotations(server);
  return server;
}

// JSON-RPC "Method not found" — the correct code for a tool that doesn't exist
// in the current toolset (the SDK wrongly uses -32602 "Invalid params").
const METHOD_NOT_FOUND = -32601;

/**
 * Make the not-callable tools/call path honor the unified contract: a disabled
 * (outside the active `--tools` groups) or unknown tool returns the standard
 * `fail()` envelope ({ error, isError:true }) with -32601 semantics and an
 * actionable message that lists what IS available — instead of the SDK's raw
 * McpError(-32602). Valid, enabled tools delegate untouched to the SDK handler.
 */
function installUnknownToolGuard(server: McpServer) {
  const low = (server as any).server; // low-level Server (Protocol)
  const handlers: Map<string, (req: any, extra: any) => unknown> | undefined =
    low?._requestHandlers;
  const original = handlers?.get("tools/call");
  if (!handlers || !original) return; // SDK internals moved — fail open, keep serving
  handlers.set("tools/call", async (request: any, extra: any) => {
    const name: string | undefined = request?.params?.name;
    const registered = (server as any)._registeredTools as Record<
      string,
      { enabled?: boolean }
    >;
    const tool = name ? registered[name] : undefined;
    if (tool && tool.enabled !== false) return original(request, extra); // normal path
    // Not callable: registered-but-disabled (wrong group) or genuinely unknown.
    const available = Object.entries(registered)
      .filter(([, t]) => t.enabled !== false)
      .map(([n]) => n)
      .sort();
    const reason = tool
      ? "registered but not in the active --tools toolset"
      : "unknown — misspelled, or not deployed yet";
    return fail(
      `Tool "${name ?? "(none)"}" is ${reason}. Reconnect with the group that includes it (e.g. --tools sandbox), or call discover_tools/run_tool to reach any tool without reconnecting.`,
      {
        code: METHOD_NOT_FOUND,
        tool: name ?? null,
        availableCount: available.length,
        available,
      }
    );
  });
}

/**
 * Acceso al registro interno de tools del SDK (`_registeredTools`) para tests
 * de contrato in-process — name → { description, inputSchema (ZodRawShape),
 * callback (handler ya envuelto), enabled, ... }. No usar en runtime.
 */
export type RegisteredTool = {
  description?: string;
  inputSchema?: Record<string, unknown>;
  handler: (params: any, extra: any) => Promise<any>;
  enabled?: boolean;
};

export function getRegisteredTools(
  server: McpServer
): Record<string, RegisteredTool> {
  return (server as any)._registeredTools as Record<string, RegisteredTool>;
}

/**
 * Vida útil del catálogo, declarada EN la respuesta de `tools/list`.
 *
 * El problema que resuelve: los clientes MCP piden `tools/list` al arrancar la sesión y
 * no la vuelven a pedir nunca. Tras un deploy con una tool nueva, la única respuesta que
 * teníamos era "reinicia tu cliente MCP" — la dimos dos veces y es vergonzosa. Con un TTL
 * declarado, un cliente que lo honre revalida solo.
 *
 * Es aditivo y no rompe a nadie: el `ResultSchema` del SDK es un objeto laxo, así que un
 * cliente viejo ignora los dos campos y se comporta exactamente como hoy.
 *
 * `cacheScope: "connection"` y no "global" a propósito: el catálogo depende del
 * `?tools=` de ESTA conexión (buckets + denys per-tool), así que dos conexiones del mismo
 * usuario pueden ver catálogos distintos y compartir la caché sería un bug.
 *
 * Sobre `notifications/tools/list_changed`: aquí no aplica. Este servidor es STATELESS
 * (un `McpServer` nuevo por request, `sessionIdGenerator: undefined`), así que no hay
 * conexión viva a la que empujarle nada. El TTL es el mecanismo correcto para esta forma.
 */
export const CATALOG_TTL_MS = 300_000; // 5 min: un deploy tarda 6-9, así que revalida en el siguiente.

export function applyCatalogCaching(server: McpServer, ttlMs = CATALOG_TTL_MS): void {
  // El SDK guarda sus handlers en un Map privado. Se envuelve el suyo en vez de
  // reimplementar el listado (zod → JSON Schema, tools deshabilitadas, paginación):
  // duplicar eso sería la forma de que el catálogo se desincronice del real.
  const handlers = (server.server as any)?._requestHandlers as
    | Map<string, (req: unknown, extra: unknown) => Promise<Record<string, unknown>>>
    | undefined;
  const original = handlers?.get("tools/list");
  if (!handlers || !original) return; // SDK cambió de forma: mejor sin TTL que caído.

  handlers.set("tools/list", async (req, extra) => {
    const result = await original(req, extra);
    const tools = result?.tools;
    return {
      ...result,
      // Orden DETERMINISTA: un catálogo que llega en orden distinto en cada respuesta
      // invalida cualquier caché por hash del lado del cliente, que es justo a quien
      // este TTL intenta ayudar.
      ...(Array.isArray(tools)
        ? {
            tools: [...tools].sort((a: any, b: any) =>
              String(a?.name ?? "").localeCompare(String(b?.name ?? ""))
            ),
          }
        : {}),
      ttlMs,
      cacheScope: "connection",
    };
  });
}


// ─── Core Tools ─────────────────────────────────────────────────
// Files, sharing, DB, webhooks, AI keys, utilities
function registerCoreTools(server: McpServer) {
  registerAppTool(
    server,
    "list_files",
    {
      description: "List your files (id, name, size, contentType, access, status, createdAt). Returns `{ items, nextCursor, hasMore }`. When `hasMore` is true, pass `nextCursor` as `cursor` to get the next page. Excludes deleted files and files that belong to a website/document/presentation (list those with `list_website_files`).",
      inputSchema: {
        assetId: z.string().optional().describe("Filter by asset ID"),
        limit: z.number().optional().describe("Max results (default 50)"),
        cursor: z.string().optional().describe("Pagination cursor"),
      },
      _meta: { ui: { resourceUri: "ui://easybits/file-list" } },
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listFiles(ctx, params);
      return ok(paginate(result.items, { nextCursor: result.nextCursor ?? null }));
    })
  );

  registerAppTool(
    server,
    "get_file",
    {
      description: "Get file metadata and a signed download URL. Returns file object with a `readUrl` field containing a presigned GET URL (expires in 1h). Pass `fileId`, or `url` when all you have is a public/CDN URL of your own file (resolves it back to the file — useful to REUSE an existing file instead of re-uploading the same bytes).",
      inputSchema: {
        fileId: z.string().optional().describe("The file ID"),
        url: z.string().optional().describe("Public URL (or storage key) of one of your files. Alternative to fileId."),
      },
      _meta: { ui: { resourceUri: "ui://easybits/file-preview" } },
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      let fileId = params.fileId;
      if (!fileId) {
        if (!params.url) throw new Error("get_file requires fileId or url");
        const found = await findFileByStorageKey(ctx, params.url);
        if (!found) throw new Error("No file of yours matches that URL");
        fileId = found.id;
      }
      const result = await getFile(ctx, fileId);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result as Record<string, unknown>,
      };
    })
  );

  registerAppTool(
    server,
    "upload_file",
    {
      description: `Create a generic user file record and get a presigned upload URL. Returns \`{ file, putUrl }\`. Upload bytes via PUT to \`putUrl\`. The file is created with status DONE immediately.

IMPORTANT — choose the right upload tool:
- If the asset will be embedded in a published website/landing (<img>, <video>, <a href>, background-image, etc.), prefer \`upload_website_file\` (needs websiteId) or \`deploy_website_file\` (text/base64 <1MB) — both default to public.
- Use upload_file for private user storage (dashboard uploads, agent scratch files, source material) OR for public assets that don't belong to a specific website.
- If you need to embed the result publicly, you MUST pass \`access: "public"\`. The default is \`"private"\`, which is NOT browser-readable.

How to embed safely (the only reliable rule):
- Embed \`file.url\` LITERAL from the response. Do NOT construct URLs from \`storageKey\`, \`fileName\`, \`putUrl\`, or any documented host pattern — bucket and prefix routing depend on access level and provider, and a guessed URL will 403.
- If \`file.url === ""\`, the file is private. There is no embeddable URL — re-upload with \`access: "public"\` or call \`update_file({ access: "public" })\` to flip it (which copies the object to the public bucket and repopulates \`file.url\`).
- Never embed \`putUrl\` (it's a write-only signed URL). Never embed a URL containing \`/mcp/\` or \`signed=\` (always private).`,
      inputSchema: {
        fileName: z.string().describe("Name of the file"),
        contentType: z.string().regex(/^[\w\-]+\/[\w\-\.\+]+$/).describe("MIME type"),
        size: z.number().min(1).max(5_368_709_120).describe("File size in bytes"),
        assetId: z.string().optional().describe("Associate with an asset"),
        access: z.enum(["public", "private"]).optional().describe("'public' = readable by anyone with the URL (required for website embeds). 'private' = only accessible via signed URL or authenticated API. DEFAULT: 'private'. Pass 'public' explicitly whenever the file will appear in published HTML."),
        region: z.enum(["LATAM", "US", "EU"]).optional().describe("Storage region preference"),
      },
      _meta: { ui: { resourceUri: "ui://easybits/file-upload" } },
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await uploadFile(ctx, { ...params, source: "mcp" });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        structuredContent: result as Record<string, unknown>,
      };
    })
  );

  server.tool(
    "delete_file",
    "Soft-delete a file (sets status to DELETED). Recoverable for 7 days via `restore_file`, then auto-purged from storage. A public file stops being served at its public URL immediately. Pass `permanent: true` to erase the stored object and the record right now (no trash, not recoverable) — use it for files with personal or sensitive data. Refuses (409 WEBSITE_FILE) files that back a published website: manage those with the website tools.",
    {
      fileId: z.string().describe("The file ID to delete"),
      permanent: z.boolean().optional().describe("Erase immediately and for good: no 7-day trash, cannot be restored. Also empties an already soft-deleted file from the trash."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteFile(ctx, params.fileId, { permanent: params.permanent });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "restore_file",
    "Restore a soft-deleted file back to DONE status. Only works on files with status DELETED.",
    {
      fileId: z.string().describe("The file ID to restore"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await restoreFile(ctx, params.fileId);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "share_file",
    "Share a file with another user by email. Creates a permission record. canRead defaults to true, canWrite/canDelete to false. Target user must exist.",
    {
      fileId: z.string().describe("The file ID to share"),
      targetEmail: z.string().email().describe("Email of the user to share with"),
      canRead: z.boolean().optional().describe("Grant read access (default true)"),
      canWrite: z.boolean().optional().describe("Grant write access"),
      canDelete: z.boolean().optional().describe("Grant delete access"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await shareFile(ctx, params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "create_share_link",
    "Create a magic share link to a document or landing with granular permissions. The recipient opens the URL and accesses the resource without logging in (guest session). Returns `{ url, token, expiresAt, permission, shareLinkId }`.\n\n- permission='view': read-only PDF snapshot (renders inline, no editor).\n- permission='edit': full editor; the visitor's changes save as the owner. Heads up: AI generations consume the owner's credits.\n- permission='download': PDF download (attachment).\n\nDefault expiry is 7 days. Min 60s, max 30 days (clamped). Token is JWT-signed and DB-backed (revocable via revoke_share_link).\n\n**Embed**: pass `allowedOrigins` (e.g. [\"https://acme.com\"]) with permission='edit' to make an embeddable editor. Those origins may iframe it (enforced via CSP frame-ancestors); expiry cap rises to 1 year. The response then includes `embedUrl` and `embedSnippet` (an <iframe> tag) to drop into the third-party site.",
    {
      resourceType: z.enum(["document", "landing"]).describe("Type of resource being shared"),
      resourceId: z.string().describe("ID of the document or landing"),
      permission: z.enum(["view", "edit", "download"]).describe("Permission level granted to anyone with the link"),
      expiresIn: z.number().int().optional().describe("Lifetime in seconds (default 604800 = 7 days, min 60, max 2592000 = 30 days; up to 1 year when allowedOrigins is set)"),
      allowedOrigins: z.array(z.string()).optional().describe("Origins allowed to embed this editor in an iframe, e.g. [\"https://acme.com\"]. Requires permission='edit'. Makes the link embeddable and returns embedUrl + embedSnippet."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { createShareLink } = await import("../shareLinks");
      const result = await createShareLink({
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        permission: params.permission,
        ownerId: ctx.user.id,
        expiresIn: params.expiresIn,
        source: "mcp",
        allowedOrigins: params.allowedOrigins,
      });
      // The embeddable iframe editor lives at /share/document/:token and only
      // serves documents with edit permission.
      const isEmbed =
        (params.allowedOrigins?.length ?? 0) > 0 &&
        params.resourceType === "document" &&
        params.permission === "edit";
      const embedUrl = isEmbed
        ? `${result.url.split("/share/")[0]}/share/document/${result.token}?embed=1`
        : undefined;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                url: result.url,
                token: result.token,
                expiresAt: result.expiresAt,
                permission: params.permission,
                shareLinkId: result.shareLink.id,
                ...(embedUrl
                  ? {
                      embedUrl,
                      embedSnippet: `<iframe src="${embedUrl}" style="width:100%;height:100%;border:0" title="Editor"></iframe>`,
                    }
                  : {}),
              },
              null,
              2
            ),
          },
        ],
      };
    })
  );

  server.tool(
    "list_share_links",
    "List active share links you've created. Filter by resource. Excludes revoked links by default.",
    {
      resourceType: z.enum(["document", "landing"]).optional().describe("Filter by resource type"),
      resourceId: z.string().optional().describe("Filter by a specific resource"),
      includeRevoked: z.boolean().optional().describe("Include revoked links (default false)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listShareLinks } = await import("../shareLinks");
      const items = await listShareLinks({
        ownerId: ctx.user.id,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        includeRevoked: params.includeRevoked,
      });
      return ok(paginate(items));
    })
  );

  server.tool(
    "revoke_share_link",
    "Revoke a share link by ID. The link stops working immediately for new requests; cached pages may still render briefly.",
    {
      shareLinkId: z.string().describe("ID of the share link to revoke (from create_share_link or list_share_links)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { revokeShareLink } = await import("../shareLinks");
      const result = await revokeShareLink(params.shareLinkId, ctx.user.id);
      return {
        content: [{ type: "text", text: JSON.stringify({ revoked: true, id: result.id }, null, 2) }],
      };
    })
  );

  server.tool(
    "update_file",
    "Update a file's name, access level, or metadata. For access changes (public↔private), copies the object between storage buckets (platform files only). Returns the updated file object with new `url` for public files.",
    {
      fileId: z.string().describe("The file ID"),
      name: z.string().optional().describe("New file name"),
      access: z.enum(["public", "private"]).optional().describe("Change access level (copies object between buckets)"),
      metadata: z.record(z.unknown()).optional().describe("Metadata to shallow-merge with existing"),
      status: z.enum(["DONE"]).optional().describe("Mark file as DONE after upload"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await updateFile(ctx, params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "list_deleted_files",
    "List soft-deleted files with `daysUntilPurge` for each. Files are auto-purged after 7 days. Use `restore_file` to recover them.",
    {
      limit: z.number().optional().describe("Max results (default 50)"),
      cursor: z.string().optional().describe("Pagination cursor"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listDeletedFiles(ctx, params);
      return ok(paginate(result.items, { nextCursor: result.nextCursor ?? null }));
    })
  );

  server.tool(
    "list_providers",
    "List your configured storage providers. If none configured, shows platform default (Tigris).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const providers = await db.storageProvider.findMany({
        where: { userId: ctx.user.id },
        select: {
          id: true,
          name: true,
          type: true,
          region: true,
          isDefault: true,
          createdAt: true,
        },
      });
      return ok({
        ...paginate(providers),
        ...(providers.length === 0
          ? { defaultProvider: { type: "TIGRIS", note: "Using platform default (env vars)" } }
          : {}),
      });
    })
  );

  server.tool(
    "set_ai_key",
    "Store your AI provider API key for AI-powered features (search, auto-tagging). Key is encrypted; response shows masked value only.",
    {
      provider: z.enum(["ANTHROPIC", "OPENAI"]).describe("AI provider"),
      apiKey: z.string().describe("Your API key for the provider"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { setAiKey } = await import("../core/aiKeyOperations");
      const result = await setAiKey(ctx, params.provider, params.apiKey);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "list_ai_keys",
    "List your configured AI provider API keys (values are masked)",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listAiKeys } = await import("../core/aiKeyOperations");
      const result = await listAiKeys(ctx);
      return ok(paginate(result));
    })
  );

  server.tool(
    "delete_ai_key",
    "Remove a stored AI provider API key",
    {
      provider: z.enum(["ANTHROPIC", "OPENAI"]).describe("AI provider to remove"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { deleteAiKey } = await import("../core/aiKeyOperations");
      const result = await deleteAiKey(ctx, params.provider);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "optimize_image",
    "Convert an image to WebP or AVIF, creating a new file (original unchanged). Default quality: 80 (WebP), 50 (AVIF). Returns `{ file, originalSize, optimizedSize, savings }`.",
    {
      fileId: z.string().describe("ID of the image file to optimize"),
      format: z.enum(["webp", "avif"]).default("webp").describe("Target format"),
      quality: z.number().min(1).max(100).optional().describe("Quality 1-100. Default: 80 for WebP, 50 for AVIF"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { optimizeImage } = await import("../core/imageOperations");
      const result = await optimizeImage(ctx, params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "transform_image",
    "Crop, resize, rotate, flip, convert, or apply grayscale to an image. Creates a new file (original unchanged). Returns `{ file, originalSize, transformedSize, transforms }`.",
    {
      fileId: z.string().describe("ID of the image file to transform"),
      cropLeft: z.number().optional().describe("Crop region left offset in pixels"),
      cropTop: z.number().optional().describe("Crop region top offset in pixels"),
      cropWidth: z.number().optional().describe("Crop region width in pixels (required with cropHeight)"),
      cropHeight: z.number().optional().describe("Crop region height in pixels (required with cropWidth)"),
      width: z.number().optional().describe("Target width in pixels (applied after crop)"),
      height: z.number().optional().describe("Target height in pixels (applied after crop)"),
      fit: z.enum(["cover", "contain", "fill", "inside", "outside"]).default("inside").describe("How to fit the image when resizing"),
      format: z.enum(["webp", "avif", "png", "jpeg"]).optional().describe("Output format (keeps original if not specified)"),
      quality: z.number().min(1).max(100).optional().describe("Quality 1-100"),
      rotate: z.number().optional().describe("Rotation in degrees"),
      flip: z.boolean().optional().describe("Flip vertically"),
      grayscale: z.boolean().optional().describe("Convert to grayscale"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { transformImage } = await import("../core/imageOperations");
      const result = await transformImage(ctx, params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "create_or_edit_image",
    "Create OR edit images. Default model: MAI Image 2.7 Flash (fast, 25 créditos/imagen) — used whenever you don't ask for something else. OpenAI gpt-image-2 (100+ créditos) is used ONLY when requested: `stage:'final'` (deliverables, critical text, brand identity), an explicit `model` ('gpt-image-2' | 'gpt-image-1'), `quality` medium/high, or more than 4 reference images. Text-to-image GENERATION and reference-based EDITING in one tool: NO references → generates from the prompt; `imageFileIds` (library files) and/or `imageUrls` (public https) → EDITS those reference image(s) preserving the composition (e.g. 'keep everything identical, change only the background/lighting'). MAI Flash also edits with references (up to 4 here). The result is saved public and returned as `fileId` + `imageUrl` (reusable as referenceImage or embed). The platform key is used — you NEVER pass a key. Cost: MAI Flash 25 créditos per image; OpenAI billed by quality (low/medium/high), +100 for edits.",
    {
      prompt: z.string().min(1).max(4000).describe("What to generate, or the edit instruction when references are passed."),
      stage: z.enum(["sketch", "final"]).default("sketch").describe("sketch = drafts/variants (cheap MAI Flash). final = the deliverable the user will use, critical text or brand/character identity (OpenAI gpt-image-2)."),
      model: z.enum(["gpt-image-2", "gpt-image-1"]).optional().describe("Force an OpenAI model. Omit to use the default (MAI Image 2.7 Flash; stage:'final' uses gpt-image-2)."),
      imageFileIds: z.array(z.string()).max(4).optional().describe("Reference image(s) from the user's EasyBits library (fileId) to EDIT. Omit to generate from scratch."),
      imageUrls: z.array(z.string().url()).max(4).optional().describe("Reference image(s) by public https URL to EDIT. Alternative/complement to imageFileIds."),
      size: z.enum(["1024x1024", "1536x1024", "1024x1536", "auto"]).default("1024x1024").describe("Output image dimensions."),
      quality: z.enum(["low", "medium", "high", "auto"]).default("low").describe("Generation quality. Default 'low' for fast response. Use 'high' only when the user explicitly asks."),
      n: z.number().int().min(1).max(4).default(1).describe("Number of images to generate (generation only; ignored when editing)."),
      name: z.string().optional().describe("Optional base name for the saved file(s)."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      const { QuotaExceededError, ServiceConfigError, ServiceProviderError } = await import("../services/errors");
      try {
        // Resolve reference images (library fileIds + public URLs) to bytes.
        const images: Array<{ data: Uint8Array; mediaType: string }> = [];
        if (params.imageFileIds?.length) {
          const { db } = await import("../db");
          const { getClientForFile, getReadClientForPlatformFile } = await import("../storage");
          for (const fileId of params.imageFileIds) {
            const file = await db.file.findUnique({ where: { id: fileId } });
            if (!file || file.status === "DELETED") throw new ServiceProviderError("image.openai.generate", 404, `File not found: ${fileId}`);
            if (file.ownerId !== ctx.user.id) throw new ServiceProviderError("image.openai.generate", 403, `Forbidden: ${fileId}`);
            if (!file.contentType.startsWith("image/")) throw new ServiceProviderError("image.openai.generate", 400, `File is not an image: ${fileId}`);
            const sourceClient = file.storageProviderId
              ? await getClientForFile(file.storageProviderId, ctx.user.id)
              : getReadClientForPlatformFile(file);
            const readUrl = await sourceClient.getReadUrl(file.storageKey);
            const r = await fetch(readUrl);
            if (!r.ok) throw new ServiceProviderError("image.openai.generate", r.status, `download failed: ${fileId}`);
            images.push({ data: new Uint8Array(await r.arrayBuffer()), mediaType: file.contentType });
          }
        }
        if (params.imageUrls?.length) {
          for (const url of params.imageUrls) {
            const r = await fetch(url);
            if (!r.ok) throw new ServiceProviderError("image.openai.generate", r.status, `download failed: ${url}`);
            const ct = (r.headers.get("content-type") || "image/png").split(";")[0];
            images.push({ data: new Uint8Array(await r.arrayBuffer()), mediaType: ct });
          }
        }

        const mai = await import("../services/providers/mai");
        const route = mai.routeImageModel({ stage: params.stage, refs: images.length, quality: params.quality, model: params.model });
        const ratio = params.size === "1536x1024" ? "3:2" : params.size === "1024x1536" ? "2:3" : "1:1";
        const serviceId = route.provider === "openai" ? "image.openai.generate" : images.length ? "image.mai.edit" : "image.mai.generate";
        const input = route.provider === "openai"
          ? { prompt: params.prompt, model: params.model ?? "gpt-image-2", images, size: params.size, quality: params.quality, n: params.n, name: params.name }
          : { prompt: params.prompt, tier: route.tier, imageSize: mai.toMaiImageSize(ratio), imageUrls: images.map(mai.toDataUri), n: images.length ? 1 : params.n, name: params.name };
        // Si OpenAI no tiene saldo o está caído, el final cae a MAI 2.7 (cobra créditos de MAI).
        const fallbackPlan = route.provider === "openai" && images.length <= mai.MAI_MAX_REFS
          ? {
              serviceId: images.length ? "image.mai.edit" : "image.mai.generate",
              input: { prompt: params.prompt, tier: "full" as const, imageSize: mai.toMaiImageSize(ratio), imageUrls: images.map(mai.toDataUri), n: images.length ? 1 : params.n, name: params.name },
            }
          : null;
        const { getService } = await import("../services/registry");
        const run = await mai.runImageWithFallback({ serviceId, input }, fallbackPlan, (sid, inp) =>
          consumeService<import("../services/providers/openai").OpenaiImageOutput>(sid, inp, { userId: ctx.user.id }));
        const result = run.result;
        const credits = Math.ceil(getService(run.plan.serviceId)!.estimateCost(run.plan.input as never));
        const d = result.data;
        const markdown = d.images.map((im) => `![image](${im.imageUrl})`).join("\n\n");
        return {
          content: [{
            type: "text" as const,
            text: markdown + "\n\n" + JSON.stringify({
              ok: true,
              fileId: d.fileId,
              imageUrl: d.imageUrl,
              mode: d.mode,
              modelId: d.modelId,
              images: d.images,
              stage: params.stage,
              route: run.fellBack ? "fallback:openai-unavailable→mai-2.7" : route.reason,
              ...(run.fellBack ? { fallback: { from: "openai", reason: run.fallbackReason } } : {}),
              credits,
              hint: `Imagen lista (${d.mode}, ${d.modelId}, ${credits} créditos).${run.fellBack ? " OpenAI no disponible: se usó MAI Image 2.7 como respaldo." : ""} fileId: ${d.fileId}. URL pública reusable como referenceImage o embed.${route.provider === "mai" ? " Para el entregable final repite con stage:\"final\"." : ""}`,
            }, null, 2),
          }],
        };
      } catch (e) {
        const f = failService(e, "image");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "generate_share_token",
    "Generate a temporary public URL for a private file — perfect for sharing previews without making the file permanently public. Returns `{ url, token }`. Default expiration: 1 hour. Max: 7 days (604800s).",
    {
      fileId: z.string().describe("The file ID"),
      expiresIn: z.number().min(60).max(604800).optional().describe("Expiration in seconds (default 3600, min 60, max 604800)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await generateShareToken(ctx, {
        fileId: params.fileId,
        expiresIn: params.expiresIn,
        source: "mcp",
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "list_share_tokens",
    "List generated share tokens with expiration status. Each token includes an `expired` boolean. Optionally filter by fileId.",
    {
      fileId: z.string().optional().describe("Filter by file ID"),
      limit: z.number().optional().describe("Max results (default 50)"),
      cursor: z.string().optional().describe("Pagination cursor"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listShareTokens(ctx, params);
      return ok(paginate(result.items, { nextCursor: result.nextCursor ?? null }));
    })
  );

  server.tool(
    "search_files",
    "Search files using natural language (AI-powered). Requires an AI key (set_ai_key). Returns up to 20 matching files sorted by newest first.",
    {
      query: z.string().describe("Natural language search query, e.g. 'all PDF files' or 'images uploaded recently'"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { searchFilesWithAI } = await import("../core/ai");
      const results = await searchFilesWithAI(ctx.user.id, params.query);
      return {
        content: [{ type: "text", text: JSON.stringify(results, null, 2) }],
      };
    })
  );

  // --- Webhook Tools ---

  server.tool(
    "get_webhook",
    "Get a webhook by ID with status, events, fail count, and last error.",
    {
      webhookId: z.string().describe("The webhook ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getWebhook(ctx, params.webhookId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "list_webhooks",
    "List your configured webhooks (id, url, events, status, failCount, lastError).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listWebhooks(ctx);
      return ok(paginate(result.items));
    })
  );

  server.tool(
    "create_webhook",
    `Create a webhook to receive event notifications. Returns the webhook with its secret (shown only once). Events: ${WEBHOOK_EVENTS.join(", ")}.`,
    {
      url: z.string().describe("HTTPS URL to receive POST notifications"),
      events: z.array(z.enum(WEBHOOK_EVENTS)).describe("Events to subscribe to"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createWebhook(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "update_webhook",
    "Update a webhook's URL, events, or status (ACTIVE/PAUSED). Reactivating resets the fail counter.",
    {
      webhookId: z.string().describe("The webhook ID"),
      url: z.string().optional().describe("New HTTPS URL"),
      events: z.array(z.enum(WEBHOOK_EVENTS)).optional().describe("New events list"),
      status: z.enum(["ACTIVE", "PAUSED"]).optional().describe("Set status"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await updateWebhookConfig(ctx, params.webhookId, {
        url: params.url,
        events: params.events,
        status: params.status,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "delete_webhook",
    "Permanently delete a webhook.",
    {
      webhookId: z.string().describe("The webhook ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteWebhookById(ctx, params.webhookId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // --- Payment Tools (MercadoPago — BYO) ---

  server.tool(
    "create_payment_link",
    "Create a MercadoPago payment link (Checkout Pro). Returns a shareable initPoint URL. Requires the user to have connected their MercadoPago account at /dash/developer/payments. Money goes directly to the user's MP account; EasyBits never holds funds.",
    {
      title: z.string().describe("What the customer is paying for"),
      amount: z.number().positive().describe("Amount in major units (e.g. 199.00)"),
      currency: z.string().optional().describe("ISO currency, default MXN"),
      payerEmail: z.string().optional().describe("Optional prefilled payer email"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const result = await createPaymentLink(ctx, params);
      return ok(result);
    })
  );

  server.tool(
    "list_payment_links",
    "List your payment links (id, title, amount, status pending/paid, initPoint, payerEmail).",
    {
      limit: z.number().optional().describe("Max items (default 50)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      const result = await listPaymentLinks(ctx, params.limit);
      return ok(paginate(result));
    })
  );

  // --- Email & Broadcast Tools ---

  server.tool(
    "send_email",
    "Send a transactional email (HTML) from EasyBits. For one-off messages — use create_broadcast/send_broadcast for newsletters to a list.",
    {
      to: z.string().describe("Recipient email (or comma-separated list)"),
      subject: z.string().describe("Email subject"),
      html: z.string().describe("HTML body"),
      replyTo: z.string().optional().describe("Optional Reply-To address"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const to = params.to.includes(",")
        ? params.to.split(",").map((s) => s.trim())
        : params.to;
      const result = await sendTransactional({
        to,
        subject: params.subject,
        html: params.html,
        replyTo: params.replyTo,
      });
      return ok(result);
    })
  );

  server.tool(
    "add_contact",
    "Add (or update) a contact in your audience. Tags let you target broadcasts. Upserts by email.",
    {
      email: z.string().describe("Contact email"),
      name: z.string().optional().describe("Optional display name"),
      tags: z.array(z.string()).optional().describe("Optional tags for segmentation"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const result = await addContact(ctx, params);
      return ok(result);
    })
  );

  server.tool(
    "list_contacts",
    "List your contacts (email, name, tags, status subscribed/unsubscribed/bounced). Optionally filter by tag.",
    {
      tag: z.string().optional().describe("Filter to contacts with this tag"),
      limit: z.number().optional().describe("Max items (default 100)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      const result = await listContacts(ctx, params);
      return ok(paginate(result));
    })
  );

  server.tool(
    "create_broadcast",
    "Create a draft broadcast (newsletter) to send to your audience. Returns the broadcast id — send it with send_broadcast.",
    {
      subject: z.string().describe("Email subject"),
      html: z.string().describe("HTML body (an unsubscribe footer is appended automatically)"),
      audienceTag: z.string().optional().describe("Only send to contacts with this tag (omit = all subscribed)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const result = await createBroadcast(ctx, params);
      return ok(result);
    })
  );

  server.tool(
    "send_broadcast",
    "Send a draft broadcast to all subscribed contacts (filtered by its audienceTag). Skips unsubscribed/bounced contacts. Returns sent/failed counts.",
    {
      broadcastId: z.string().describe("The broadcast id from create_broadcast"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const result = await sendBroadcast(ctx, params.broadcastId);
      return ok(result);
    })
  );

  server.tool(
    "list_broadcasts",
    "List your broadcasts (subject, status draft/sending/sent, total/sent/failed counts).",
    {
      limit: z.number().optional().describe("Max items (default 50)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      const result = await listBroadcasts(ctx, params.limit);
      return ok(paginate(result));
    })
  );

  // --- Database Tools ---

  server.tool(
    "db_list",
    "List your SQLite databases (id, name, namespace, description, createdAt).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listDatabases(ctx);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_create",
    "Create a new SQLite database. Name must be alphanumeric/dashes/underscores, max 64 chars. Max databases depends on plan (Byte: 3, Mega: 10, Tera: 20).",
    {
      name: z.string().describe("Database name (alphanumeric, dashes, underscores)"),
      description: z.string().optional().describe("Optional description"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createDatabase(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_get",
    "Get a database by ID.",
    {
      dbId: z.string().describe("The database ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getDatabase(ctx, params.dbId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_delete",
    "Permanently delete a database and all its data.",
    {
      dbId: z.string().describe("The database ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteDatabase(ctx, params.dbId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_query",
    "Execute a single SQL statement against a database. Supports SELECT, INSERT, UPDATE, DELETE, CREATE TABLE, etc. Use `args` for parameterized queries (? placeholders). TIP: To understand the schema first, run `SELECT name, sql FROM sqlite_master WHERE type IN ('table','view') ORDER BY name`. Then write SQL directly — no need for a separate natural language step.",
    {
      dbId: z.string().describe("The database ID"),
      sql: z.string().describe("SQL statement to execute"),
      args: z.array(z.unknown()).optional().describe("Positional arguments for ? placeholders"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await queryDatabase(ctx, params.dbId, params.sql, params.args, "mcp");
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_select",
    "Read-only counterpart of db_query — accepts only a single SELECT statement. Rejects anything that mutates, escalates, or stacks queries. Designed for public-facing / customer-agent surfaces where the agent should never write to a database. Same parameterized-argument support as db_query. TIP: discover schema with `SELECT name, sql FROM sqlite_master WHERE type IN ('table','view') ORDER BY name`.",
    {
      dbId: z.string().describe("The database ID"),
      sql: z.string().describe("Single SELECT statement (or WITH ... SELECT). No INSERT/UPDATE/DELETE/DROP/ATTACH/PRAGMA."),
      args: z.array(z.unknown()).optional().describe("Positional arguments for ? placeholders"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;

      // Strip line/block comments before keyword detection so a SELECT hidden
      // behind a comment can't sneak by.
      const stripped = params.sql
        .replace(/--[^\n]*/g, "")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .trim();

      if (!stripped) {
        throw new Error("db_select: empty SQL after stripping comments");
      }

      // Single-statement guard: any semicolon outside an ignored trailing
      // position would let attackers stack a destructive statement. We allow
      // exactly one optional trailing `;` and reject the rest.
      const withoutTrailing = stripped.replace(/;\s*$/, "");
      if (withoutTrailing.includes(";")) {
        throw new Error("db_select: only a single statement is allowed (no `;` mid-query)");
      }

      // Must start with SELECT or WITH (CTE). Anything else is forbidden,
      // including PRAGMA, ATTACH, BEGIN, EXPLAIN-with-side-effects, etc.
      const head = withoutTrailing.slice(0, 32).toUpperCase();
      if (!/^\s*(SELECT|WITH)\b/.test(head)) {
        throw new Error("db_select: statement must start with SELECT or WITH (CTE)");
      }

      // Belt-and-braces deny list — these tokens have no business inside a
      // read-only query and catch crafted statements that started with SELECT
      // but smuggled mutation via subqueries or sqlite quirks.
      const upper = withoutTrailing.toUpperCase();
      const forbidden = [
        // Mutations
        /\bINSERT\b/, /\bUPDATE\b/, /\bDELETE\b/, /\bDROP\b/, /\bCREATE\b/,
        /\bALTER\b/, /\bTRUNCATE\b/, /\bREPLACE\s+INTO\b/,
        // DB / schema controls
        /\bATTACH\b/, /\bDETACH\b/, /\bPRAGMA\b/, /\bVACUUM\b/, /\bREINDEX\b/,
        // Schema enumeration — block sqlite metadata tables. The agent must
        // know table names via the CLAUDE.md / system prompt; it must NOT
        // discover sibling tables in the same database.
        /\bSQLITE_MASTER\b/, /\bSQLITE_SCHEMA\b/,
        /\bSQLITE_TEMP_MASTER\b/, /\bSQLITE_TEMP_SCHEMA\b/,
        // Recursive CTEs can loop without bound and run for arbitrary time.
        // Non-recursive WITH is still allowed (the head check accepts WITH).
        /\bRECURSIVE\b/,
      ];
      for (const pattern of forbidden) {
        if (pattern.test(upper)) {
          throw new Error(`db_select: forbidden keyword detected (${pattern.source})`);
        }
      }

      // Cartesian-join guard — implicit cross joins (`FROM a, b`) and explicit
      // `CROSS JOIN` can multiply row counts and DoS the DB. Allow at most
      // one comma in the FROM list (signals a single CTE / table alias, not
      // a multi-table cross product).
      if (/\bCROSS\s+JOIN\b/.test(upper)) {
        throw new Error("db_select: CROSS JOIN is not allowed");
      }
      const fromMatch = upper.match(/\bFROM\b([\s\S]*?)(?:\bWHERE\b|\bGROUP\b|\bORDER\b|\bLIMIT\b|\bHAVING\b|$)/);
      if (fromMatch) {
        // Count commas at depth 0 (outside parens) in the FROM clause; >0
        // means multiple base tables joined implicitly.
        let depth = 0;
        let commas = 0;
        for (const c of fromMatch[1]) {
          if (c === "(") depth++;
          else if (c === ")") depth--;
          else if (c === "," && depth === 0) commas++;
        }
        if (commas > 0) {
          throw new Error("db_select: implicit cross joins (comma in FROM) are not allowed; use explicit JOIN ... ON");
        }
      }

      const result = await queryDatabase(ctx, params.dbId, params.sql, params.args, "mcp");
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_exec",
    "Execute multiple SQL statements in a batch (max 50). Useful for migrations or multi-step operations.",
    {
      dbId: z.string().describe("The database ID"),
      statements: z.array(z.object({
        sql: z.string().describe("SQL statement"),
        args: z.array(z.unknown()).optional().describe("Positional arguments"),
      })).describe("Array of SQL statements (1-50)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await execDatabase(ctx, params.dbId, params.statements, "mcp");
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "db_import",
    "Bulk import rows into a table. Up to 10,000 rows per request. Values are auto-converted to strings (sqld requirement). Much faster than db_exec for large inserts.",
    {
      dbId: z.string().describe("The database ID"),
      table: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/).describe("Target table name"),
      columns: z.array(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/)).min(1).describe("Column names"),
      rows: z.array(z.array(z.unknown())).min(1).max(10000).describe("Array of row values (each row is an array matching columns order)"),
      onConflict: z.enum(["ignore", "replace"]).optional().describe("Conflict handling: 'ignore' skips duplicates, 'replace' upserts"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await importDatabase(ctx, params.dbId, params.table, params.columns, params.rows, params.onConflict);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // --- Sandbox Tools (Firecracker microVMs) ---

  server.tool(
    "sandbox_create",
    "Spawn a Firecracker microVM sandbox. Returns sandboxId used for subsequent calls. Base templates: ubuntu, python, node, bun. Agent/harness templates: node-agent, claude-code, goose, ghostyclaw, openclaw, chat-openai, chat-anthropic (for the chat-* persistent runtimes prefer agent_create). Call templates_list for the full catalog with required env. Default timeout 300s; max session length depends on your plan (Byte 1h · Mega 4h · Tera 24h) — sandbox auto-destroys when timeout elapses (extend with sandbox_extend).",
    {
      // Enum derivado de SANDBOX_TEMPLATES (misma fuente que el validador REST):
      // hardcodearlo aquí dejó fuera templates reales — ghosty-studio, el único
      // con SSH, no se podía crear por MCP aunque REST sí lo aceptaba.
      template: z.enum(SANDBOX_TEMPLATES).optional().describe("Base image template (optional when templateKey/derivedTemplate is given: the derived template knows its base). 'code-interpreter' = Python with a persistent Jupyter kernel (use sandbox_run_cell — state survives between cells, matplotlib charts as images). 'node-agent' = node + Claude SDK pre-baked (agent_run). 'goose' = Block's coding agent. 'ghostyclaw' = long-lived Ghosty runtime (nanoclaw daemon + Docker + admin-api, always-on). 'openclaw' = OpenClaw personal AI. 'chat-openai' / 'chat-anthropic' = persistent Express+SSE chat runtime — use agent_create instead of sandbox_create for these. 'dev-box' = clean work box (git, curl, build-essential, Node 22) and the recommended one for SSH (sandbox_ssh_enable). Call templates_list for the full catalog."),
      timeoutSeconds: z.number().int().min(30).max(MAX_SANDBOX_TTL_SECONDS).optional().describe("Auto-destroy after N seconds (default 300). Max depends on your plan: Byte 3600 (1h) · Mega 14400 (4h) · Tera 86400 (24h)"),
      name: z.string().max(64).optional().describe("Optional human-friendly label"),
      metadata: z.record(z.string()).optional().describe("Optional key-value tags"),
      size: z.enum(["s", "m", "l", "xl"]).optional().describe("VM size class (default s). s=1vCPU/512MB · m=2/2GB+4GB disk · l=4/4GB+12GB disk · xl=8/8GB+24GB disk. Bigger needed for heavy installs/builds (vite/RRv7). Gated by plan."),
      templateKey: z.string().optional().describe("Boot from a DERIVED template captured with sandbox_template_snapshot: its content key (with templateHash). The box is born with that bootstrap already done (~24 ms create + boot). 404 DerivedTemplateNotProvisioned if the pair does not exist → prepare a box and capture it; 409 DerivedTemplateStale if the base template was rebaked → capture again."),
      templateHash: z.string().optional().describe("Content hash paired with templateKey"),
      derivedTemplate: z.string().optional().describe("Alternative to templateKey+templateHash: the derivedId (dt_…) returned by sandbox_template_snapshot"),
      env: z.record(z.string()).optional().describe("Environment for the box. A derived-template child NEVER inherits the env of its source (secrets are scrubbed) — pass what it needs here."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createSandbox(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_list",
    "List all active sandboxes owned by the current account.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listSandboxes(ctx);
      return ok(paginate(result, { total: result.length }));
    })
  );

  // --- Hosting Tools (máquinas permanentes / always-on VMs) ---

  server.tool(
    "list_machine_tiers",
    "STAFF ONLY (EasyBits team or agencies with courtesy hosting). Hosting is quoted per project, not sold at list price: for anyone else this returns 403 HostingByQuote — tell the user to write to soporte@easybits.cloud. Staff get the internal catalog (tiers with vCPU/RAM/NVMe and base MXN/month price) to size a machine before create_machine.",
    {},
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (_params, extra) => {
      assertCanSellHosting(extra.authInfo as unknown as AuthContext);
      return ok({
        tiers: SELLABLE_TIERS.map((k) => HOSTING_CATALOG[k]),
        diskAddon: { gb: DISK_ADDON_GB, price: DISK_ADDON_PRICE },
        currency: "MXN",
      });
    })
  );

  server.tool(
    "create_machine",
    "STAFF ONLY: create an ALWAYS-ON machine (permanent VM). Hosting is quoted per project: only the EasyBits team and agencies with courtesy hosting create machines, then hand them to the client at an agreed price from /dash/hosting (\"Entregar a un cliente\"). Anyone else gets 403 HostingByQuote — tell the user to write to soporte@easybits.cloud. To deploy onto a machine the user already has, use launch_app with its sandboxId.",
    {
      tier: z.enum(TIER_ORDER as unknown as [string, ...string[]]).describe("Catalog tier key (see list_machine_tiers)"),
      cpuMode: z.enum(["shared", "reserved"]).optional().describe("shared (default, best-effort) or reserved (guaranteed CPU floor, only focus+)"),
      sleep: z.boolean().optional().describe("Sleep when idle: the VM suspends after 5 min without traffic and the next request wakes it (~200 ms, memory intact). Requires template 'node' and shared CPU. Not for background jobs/crons/websockets."),
      diskAddonsGB: z.number().int().min(0).max(2000).optional().describe("Extra NVMe in multiples of 100GB"),
      template: z.string().optional().describe("Base image template (default 'ubuntu'). Managed-runtime templates (e.g. 'ghostyclaw') boot a configured agent when `env` is provided."),
      name: z.string().max(64).optional().describe("Human-friendly label"),
      env: z.record(z.string()).optional().describe("Runtime env for managed-runtime templates (e.g. ghostyclaw needs ANTHROPIC_API_KEY, NANOCLAW_ADMIN_TOKEN). Injected + runtime started after provisioning."),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await buyMachine(ctx, params as Parameters<typeof buyMachine>[1]);
      return ok(result.checkoutUrl ? result : result.machine);
    })
  );

  server.tool(
    "set_machine_sleep",
    "Put a machine in 'sleeps when idle' mode (suspends after 5 min without traffic, next request wakes it in ~200 ms with memory intact). Re-prices billing. One-way: going back to always-on is no longer offered. Requires template 'node' and shared CPU.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      sleep: z.boolean().describe("true = sleep when idle; false = always on (no longer offered)"),
    },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await setMachineSleep(ctx, params.sandboxId, params.sleep));
    })
  );

  server.tool(
    "make_permanent",
    "STAFF ONLY: promote an existing (ephemeral) sandbox to an always-on machine, keeping the SAME sandboxId and disarming the host reaper. Hosting is quoted per project; anyone else gets 403 HostingByQuote (soporte@easybits.cloud).",
    {
      sandboxId: z.string().describe("Sandbox ID (from sandbox_create) to make permanent"),
      tier: z.enum(TIER_ORDER as unknown as [string, ...string[]]).describe("Catalog tier to bill (see list_machine_tiers)"),
      cpuMode: z.enum(["shared", "reserved"]).optional(),
      diskAddonsGB: z.number().int().min(0).max(2000).optional(),
      name: z.string().max(64).optional(),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await makePermanent(ctx, sandboxId, rest as Parameters<typeof makePermanent>[2]);
      return ok(result);
    })
  );

  server.tool(
    "list_machines",
    "List all always-on machines (permanent sandboxes) owned by the current account, with tier + monthlyMxn (status self-healed against the host).",
    {},
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listPermanent(ctx);
      return ok(paginate(result, { total: result.length }));
    })
  );

  server.tool(
    "release_machine",
    "Delete an always-on machine. DESTRUCTIVE AND IMMEDIATE: stops billing, takes a last backup and destroys the VM — there is no grace period and no undo. The backup is kept 7 days and is the only way back: list_backups, then restore_machine_from_backup onto a new machine. Requires confirm:true. Owner-only.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine to delete"),
      confirm: z
        .boolean()
        .describe("Must be true. The machine is destroyed immediately; only the 30-day backup survives."),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (params.confirm !== true) {
        return fail(
          "release_machine destruye la máquina de inmediato (sin gracia, sin deshacer). Confirma con el usuario y vuelve a llamar con confirm:true.",
          { error: "DestructiveOperationRequiresConfirm", sandboxId: params.sandboxId }
        );
      }
      const result = await releasePermanent(ctx, params.sandboxId);
      return ok(result);
    })
  );

  server.tool(
    "restore_machine",
    "Revive a machine that was suspended because its SUBSCRIPTION was cancelled (trial ended, card failed) — it sleeps for 7 days before being purged. Resumes the VM (data intact) and re-attaches billing. Owner-only. Does NOT apply to release_machine, which destroys immediately: for that, restore_machine_from_backup onto a new machine.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine to restore"),
    },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await restoreMachine(ctx, params.sandboxId);
      return ok(result);
    })
  );

  // ─── Releases: making a machine reproducible ────────────────────────────
  // A box is disposable only if you can rebuild it. These tools are what let a
  // dead machine come back — and what make "resize" possible (recreate at
  // another tier) without a host-side resize primitive.

  server.tool(
    "launch_app",
    "Put an app in production in ONE call — the `fly launch` of EasyBits: provisions the machine, gets the code in, builds, starts it, exposes a public HTTPS URL, publishes a recovery release and (optionally) attaches the customer's domain. Returns { url, releaseId, domain.dns }. PREFER THIS over wiring create_machine + deploy_machine + expose + domain by hand: doing it manually, the step that gets skipped is the release, and a machine without a release cannot be rebuilt if it dies. Normally pass the sandboxId of a machine the user ALREADY has (list_machines). Without sandboxId it creates a new machine, which only staff can do: hosting is quoted per project, so anyone else gets 403 HostingByQuote — tell the user to write to soporte@easybits.cloud. Pass exactly ONE source.",
    {
      repo: z.string().optional().describe("Git URL to clone (the reproducible path). No embedded credentials — use repoToken."),
      branch: z.string().optional(),
      repoToken: z.string().optional().describe("Token for a PRIVATE repo (the repo URL must stay clean — 'https://user:token@…' is rejected). Accepts '$secret:NAME' from the vault; a literal token is stored in your vault as GIT_TOKEN_<id>. Only the secret's NAME is remembered (runspec.source) so push_deploy can re-clone; the value never lands in .git/config, the runspec or the release tarball."),
      repoUsername: z.string().optional().describe("Username for repoToken (default 'x-access-token')"),
      archiveUrl: z.string().optional().describe("URL of a .tar.gz/.zip of the app — e.g. uploaded from the customer's computer"),
      sandboxId: z.string().optional().describe("Existing machine where the app was ALREADY written; launch what is in it"),
      tier: z.enum(TIER_ORDER as unknown as [string, ...string[]]).optional().describe("Tier for the new machine (default micro; nano's 256MB will not survive a Node build)"),
      name: z.string().max(64).optional(),
      template: z.string().optional().describe("Default \"node\" (Node 22 + npm). \"ubuntu\" NO trae Node."),
      appDir: z.string().optional().describe("Where the app lives (default /app)"),
      buildCommand: z.string().optional().describe("Default '(npm ci || npm install) && npm run build' — el fallback cubre apps sin package-lock.json"),
      startCommand: z.string().optional().describe("Default 'npm start' when there is no systemd unit"),
      unit: z.string().optional(),
      port: z.number().int().min(1).max(65535).optional().describe("Default 3000"),
      dataPaths: z.array(z.string()).optional().describe("What the nightly backup copies. Without this the machine has NOTHING backed up."),
      prebuilt: z.boolean().optional().describe("The code you pass is ALREADY BUILT → skip the build step and just start it. Keeps deploys under a minute."),
      env: z.record(z.string()).optional().describe("Non-secret runtime config (PORT, URLs, ids). Exported before build and start; vault secrets win by name. Keys must be shell identifiers."),
      secretNames: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).optional().describe("NAMES of vault secrets the app needs (DATABASE_URL, …). Materialized inside the machine before build and start; never baked into the release."),
      domain: z.string().optional().describe("Custom domain to attach, e.g. 'tienda.com' or 'www.tienda.com'. The response's domain.dns is the exact record the customer must create."),
      message: z.string().max(200).optional(),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await launchApp(ctx, params as Parameters<typeof launchApp>[1]));
    })
  );

  server.tool(
    "set_machine_runspec",
    "Declare HOW to build and run the app on a machine: appDir (required), plus buildCommand/startCommand or a systemd unit, port, and dataPaths (what the daily backup captures). Required before deploy_machine. Merges with the existing runspec. Do NOT put secrets in env — it is stored and baked into every release tarball; use the vault instead.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      appDir: z.string().describe("Absolute path where the app lives, e.g. /app"),
      buildCommand: z.string().optional().describe("e.g. 'npm ci && npm run build'"),
      startCommand: z.string().optional().describe("Used only when there is no systemd unit"),
      unit: z.string().optional().describe("systemd unit to restart, e.g. 'myapp'. Preferred over startCommand."),
      port: z.number().int().min(1).max(65535).optional().describe("Port the app listens on (pair with sandbox_expose_port)"),
      buildTimeoutSec: z.number().int().min(1).max(3600).optional(),
      prebuilt: z.boolean().optional().describe("The release ships the app ALREADY BUILT (dist + node_modules) → deploys are download+start, no npm ci in the box. This is what keeps a real app's deploy under a minute. Build it once before publishing."),
      excludes: z.array(z.string()).optional().describe("Extra paths to keep OUT of the release tarball"),
      dataPaths: z.array(z.string()).optional().describe("Paths the daily backup copies (absolute, or relative to appDir). Without these the machine has NOTHING backed up."),
      env: z.record(z.string()).optional().describe("Non-secret runtime config only"),
    },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...spec } = params;
      return ok(await setRunspec(ctx, sandboxId, spec as any));
    })
  );

  server.tool(
    "get_machine_runspec",
    "Read a machine's runspec (how its app is built, started and backed up). Returns null if none is set yet.",
    { sandboxId: z.string().describe("Sandbox ID of the machine") },
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok({ runspec: await getRunspec(ctx, params.sandboxId) });
    })
  );

  server.tool(
    "deploy_machine",
    "Publish the machine's current app code as a versioned RELEASE in durable storage. This is what makes the box recoverable: with a release you can rebuild the machine anywhere (redeploy_machine) or roll back (rollback_machine). Requires a runspec. NOTE: a release captures CODE, not data — data is covered by backups.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine to publish from"),
      message: z.string().max(200).optional().describe("Note for this release, e.g. 'fix checkout'"),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await publishRelease(ctx, params.sandboxId, { message: params.message }));
    })
  );

  server.tool(
    "list_machine_releases",
    "List published releases, newest version first. Omit sandboxId to list every release in the account.",
    {
      sandboxId: z.string().optional().describe("Filter to one machine"),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    },
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { items, nextCursor } = await listReleases(ctx, params);
      return ok(paginate(items, { nextCursor }));
    })
  );

  // Las variables de entorno de una app en producción. `secret_set` a secas
  // sólo guarda el valor en el vault de la cuenta: para que la máquina lo
  // reciba hay que ADEMÁS enlazarlo a su runspec, que es lo que hacen estas.
  server.tool(
    "set_machine_secrets",
    "Give an app its environment variables: stores each value encrypted in the account vault AND wires the name into the machine's runspec so the app receives it as an env var when it builds and starts. This is what `secret_set` alone does NOT do — that one only stores the value. Accumulative: passing a new name does not unset the ones already in use. Values never enter the runspec or the release tarball, and can never be read back. TAKES EFFECT IMMEDIATELY: the app process is restarted (seconds, no build). The reply says so in `restarted` / `pendingRestart`.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      secrets: z.record(z.string()).describe("Flat object { NAME: value }. Names must be UPPER_SNAKE, e.g. { DATABASE_URL: 'postgres://…' }"),
      restart: z.boolean().optional().describe("Default true. Pass false to load several secrets without restarting each time, then close the batch with restart_machine."),
    },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await setMachineSecrets(ctx, params.sandboxId, params.secrets, { restart: params.restart }));
    })
  );

  server.tool(
    "list_machine_secrets",
    "Which env vars this app uses (`secretNames`) and what else is available in the account vault to wire up (`inVault`). Names only — a stored value is never readable again, not even by its owner.",
    { sandboxId: z.string().describe("Sandbox ID of the machine") },
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await listMachineSecrets(ctx, params.sandboxId));
    })
  );

  server.tool(
    "unset_machine_secret",
    "Stop injecting an env var into this machine. Restarts the app right away, so it loses the var NOW — if it needs it to boot, it will not come up. The value stays in the account vault, so it can be wired back with set_machine_secrets.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      name: z.string().describe("Env var name to stop injecting"),
      restart: z.boolean().optional().describe("Default true. False leaves the running process untouched until the next restart_machine or deploy."),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await unsetMachineSecret(ctx, params.sandboxId, params.name, { restart: params.restart }));
    })
  );

  server.tool(
    "get_machine_logs",
    "The app's own log, last N lines: the systemd unit's journal when the runspec has a unit, otherwise the file the startCommand writes to. First stop when a deploy says it started but the site does not answer.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      lines: z.number().int().min(1).max(5000).optional().describe("Default 200"),
      grep: z.string().optional().describe("Only lines containing this text"),
    },
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await readMachineLogs(ctx, params.sandboxId, params));
    })
  );

  server.tool(
    "restart_machine",
    "Restart the app process with the CURRENT secrets and runspec. Seconds: it downloads nothing and builds nothing — unlike rollback_machine (fetches a release tarball) or redeploy_machine (provisions a whole new box). Use it to close a batch of set_machine_secrets({restart:false}), or when the app is wedged but its code is fine.",
    { sandboxId: z.string().describe("Sandbox ID of the machine") },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await restartMachine(ctx, params.sandboxId));
    })
  );

  server.tool(
    "rollback_machine",
    "Put a previous release back on the SAME machine: download, extract and restart. No build: a release published by launch_app ships its build. Use after a bad deploy. Data is untouched.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      releaseId: z.string().describe("Release to apply (from list_machine_releases)"),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await applyRelease(ctx, params.sandboxId, params.releaseId));
    })
  );

  server.tool(
    "push_deploy",
    "Deploy on every `git push`: a GitHub webhook redeploys the machine from its repo (the one launch_app cloned, remembered in runspec.source). action 'enable' returns { webhook: { url, secret } } plus the exact steps to paste it in GitHub → Settings → Webhooks (the secret is shown only then; enable again to rotate it). 'disable' turns it off; 'status' tells if it is on. Only pushes to the machine's branch deploy. If a build fails, the machine goes back to the release it was serving (the site stays up) and the owner gets an email.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      action: z.enum(["enable", "disable", "status"]).default("enable"),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (params.action === "disable") return ok(await disablePushDeploy(ctx, params.sandboxId));
      if (params.action === "status") return ok(await getPushDeployStatus(ctx, params.sandboxId));
      return ok(await enablePushDeploy(ctx, params.sandboxId));
    })
  );

  server.tool(
    "redeploy_machine",
    "Build a BRAND NEW machine from a release: provisions a box, unpacks the code, builds and starts it. Two jobs, one path — recovering a machine that died, and CHANGING TIER (there is no in-place resize: you recreate at the new tier). Pass replaceSandboxId to release the old machine once the new one is confirmed running, or you pay for both. Only for a machine the caller already pays at list price; machines handed over at an agreed price return 409 AgreedPrice (resizing those goes through soporte@easybits.cloud). The new box starts with NO data — restore a backup after.",
    {
      releaseId: z.string().describe("Release to build from"),
      tier: z.enum(TIER_ORDER as unknown as [string, ...string[]]).optional().describe("Target tier (defaults to the release's original tier). This is how you resize."),
      name: z.string().max(64).optional(),
      cpuMode: z.enum(["shared", "reserved"]).optional(),
      diskAddonsGB: z.number().int().min(0).max(2000).optional(),
      replaceSandboxId: z.string().optional().describe("Machine this one replaces — released (soft-delete, 7-day grace) only after the new box is running"),
    },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await recreateFromRelease(ctx, params as Parameters<typeof recreateFromRelease>[1]));
    })
  );

  server.tool(
    "delete_machine_release",
    "Delete a release and its stored artifact. Refuses if it is the release currently deployed on a live machine.",
    { releaseId: z.string().describe("Release to delete") },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await deleteRelease(ctx, params.releaseId));
    })
  );

  // ─── Backups: the machine's DATA, off-host, included in the price ────────

  server.tool(
    "list_backups",
    "List a machine's daily data backups (newest first), with size, consistency level and expiry. Backups run nightly, are kept 7 days, and are included in the machine price.",
    {
      sandboxId: z.string().describe("Sandbox ID of the machine"),
      limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().optional(),
    },
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { items, nextCursor } = await listBackups(ctx, params as any);
      return ok(paginate(items, { nextCursor }));
    })
  );

  server.tool(
    "create_backup",
    "Take a data backup right now instead of waiting for tonight's run. Copies the paths declared in runspec.dataPaths to durable off-host storage. Run this before anything risky.",
    { sandboxId: z.string().describe("Sandbox ID of the machine") },
    { destructiveHint: false, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await createBackup(ctx, params.sandboxId));
    })
  );

  server.tool(
    "restore_machine_from_backup",
    "Restore a backup's data into a machine, OVERWRITING what is there. Requires confirm:true. Restoring onto the source machine automatically takes a pre-restore backup first. Pass targetSandboxId to restore into a different box (e.g. one just built with redeploy_machine).",
    {
      backupId: z.string().describe("Backup to restore (from list_backups)"),
      targetSandboxId: z.string().optional().describe("Machine to restore INTO (defaults to the backup's own machine)"),
      confirm: z.boolean().describe("Must be true — this overwrites data"),
    },
    { destructiveHint: true, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await restoreFromBackup(ctx, params as Parameters<typeof restoreFromBackup>[1]));
    })
  );

  // ─── Micro-IAM: account delegation (share machines today; files/dbs later) ───
  server.tool(
    "grant_access",
    "Delegate access over YOUR account to another EasyBits account by email. scopes=[\"machines\"] lets them operate (monitor/configure/repair) all your permanent machines from their own account; billing/release stay yours. Idempotent (merges scopes). Reserved scopes: files, dbs.",
    {
      email: z.string().email().describe("EasyBits account email to grant access to"),
      scopes: z.array(z.enum(["machines", "files", "dbs"])).min(1).describe('Scopes to grant. "machines" = operate all your permanent machines. files/dbs reserved.'),
    },
    { destructiveHint: false, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await grantAccess(ctx, params.email, params.scopes));
    })
  );

  server.tool(
    "revoke_access",
    "Revoke delegated access from an account by email. Omit scopes to revoke everything; pass scopes to remove only those. Idempotent.",
    {
      email: z.string().email().describe("EasyBits account email to revoke"),
      scopes: z.array(z.enum(["machines", "files", "dbs"])).optional().describe("Scopes to remove; omit to revoke all"),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await revokeAccess(ctx, params.email, params.scopes));
    })
  );

  server.tool(
    "list_access",
    "List the accounts you have delegated YOUR account to, and the scopes each holds.",
    {},
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listAccess(ctx);
      return ok(paginate(result, { total: result.length }));
    })
  );

  server.tool(
    "list_machine_templates",
    "List machine templates with their required env, so you know what `env` to pass to create_machine. Managed-runtime templates (e.g. ghostyclaw) list the keys they need (ANTHROPIC_API_KEY, NANOCLAW_ADMIN_TOKEN, …).",
    {},
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const tpls = await listTemplates(ctx);
      const items = tpls.map((t) => ({
        name: t.name,
        display: t.display ?? null,
        tier: t.tier ?? null,
        managedRuntime: !!t.agent,
        requiredEnv: (t.requiredEnv ?? []).map((e) => ({ name: e.name, required: !!e.required, secret: !!e.secret })),
      }));
      return ok(paginate(items, { total: items.length }));
    })
  );

  server.tool(
    "sandbox_admin",
    "Admin passthrough to a permanent machine's in-VM admin API (:8787) — WhatsApp pairing (/admin/whatsapp/status|link|unlink) + CLAUDE.md CRUD for managed-runtime machines (ghostyclaw). Owner OR a 'machines' delegate. `path` must start with /admin/.",
    {
      sandboxId: z.string().describe("Machine sandboxId"),
      path: z.string().describe("Admin path, must start with /admin/ (e.g. /admin/whatsapp/status)"),
      method: z.enum(["GET", "POST", "PATCH", "DELETE"]).optional().describe("HTTP method (default GET)"),
      body: z.union([z.record(z.string(), z.unknown()), z.string()]).optional().describe("Request body for POST/PATCH (JSON object or string)"),
    },
    // Acepta DELETE (desvincular WhatsApp, borrar CLAUDE.md): destructiva.
    { destructiveHint: true, idempotentHint: false, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await sandboxAdmin(ctx, params.sandboxId, {
        method: params.method,
        path: params.path,
        body: params.body,
      });
      return ok(result);
    })
  );

  server.tool(
    "sandbox_status",
    "Get a sandbox's record: status (starting/running/stopped/error/lost/suspended), template, createdAt, expiresAt, and metadata.",
    {
      sandboxId: z.string().describe("Sandbox ID returned by sandbox_create"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getSandbox(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_destroy",
    "Permanently destroy an EPHEMERAL sandbox and free its resources. Idempotent. (Permanent machines are released via release_machine, which soft-deletes.)",
    {
      sandboxId: z.string().describe("Sandbox ID to destroy"),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await destroySandbox(ctx, params.sandboxId);
      return ok(result);
    })
  );

  server.tool(
    "sandbox_extend",
    "Refresh a sandbox's TTL before the auto-destroy reaper fires. No-op on persistent boxes (returns { persistent, noop }). Total remaining lifetime is capped by your plan's max session length (Byte 1h · Mega 4h · Tera 24h).",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      extendSeconds: z.number().int().min(1).optional().describe("Seconds to add to the current deadline (default 300; total capped by your plan: Byte 3600 · Mega 14400 · Tera 86400)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await extendSandbox(ctx, params.sandboxId, params.extendSeconds);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_suspend",
    "Snapshot a sandbox to disk and free its CPU/IP — the box stops billing compute but keeps its state. The TTL is PAUSED while suspended: the remaining lifetime is saved and restored on sandbox_resume, so you do NOT need to call sandbox_extend afterward. Restore with sandbox_resume.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await suspendSandbox(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_set_idle",
    "Change the idle policy of an EXISTING sandbox. suspendOnIdle=true: when the TTL elapses the box is SUSPENDED (snapshot, resume ~1s, state kept) instead of destroyed; idleTtlSeconds re-arms the idle clock from now; hardTtlSeconds (optional) is the deadline after which it is destroyed even while asleep. Use it for long-lived sessions that must survive quiet periods (an agent between turns). suspendOnIdle=false returns it to the ephemeral scheme (409 if the TTL already elapsed — extend first).",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      suspendOnIdle: z.boolean(),
      idleTtlSeconds: z.number().int().min(60).optional().describe("Required when suspendOnIdle=true"),
      hardTtlSeconds: z.number().int().min(60).optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...policy } = params;
      return ok(await setSandboxIdlePolicy(ctx, sandboxId, policy));
    })
  );

  server.tool(
    "sandbox_resume",
    "Restore a suspended sandbox from its snapshot (same TAP/IP/MAC/rootfs/volumes). The lifetime that remained when it was suspended is restored and the auto-destroy timer is re-armed — no need to call sandbox_extend. Returns the updated record with the new expiresAt.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await resumeSandbox(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_snapshot",
    "Capture a named, persisted copy-on-write image of a RUNNING sandbox WITHOUT stopping it (the box keeps running). The snapshot can later be forked into N independent children with sandbox_fork — use it to freeze a known-good state (deps installed, project set up) and branch parallel experiments from it. Returns the snapshot record (snapshotId, sizeBytes).",
    {
      sandboxId: z.string().describe("Sandbox ID to snapshot"),
      name: z.string().optional().describe("Human label for the snapshot"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await snapshotSandbox(ctx, params.sandboxId, { name: params.name });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_fork",
    "Boot N copy-on-write children from a sandbox (fresh IP each, collision-free), to explore variations in parallel. Pass sandboxId to snapshot a live box then fork it (Morph-style branch), OR snapshotId to fork an existing snapshot. count 1–16 (default 1). Children are ephemeral (auto-reaped at TTL) and count against your concurrent-sandbox budget. Returns the child records (still starting — poll sandbox_status until running).",
    {
      sandboxId: z.string().optional().describe("Live box to snapshot-then-fork"),
      snapshotId: z.string().optional().describe("Existing snapshot to fork from"),
      count: z.number().int().min(1).max(16).optional().describe("How many children (default 1)"),
      name: z.string().optional().describe("Name applied to each child"),
      timeoutSeconds: z.number().int().optional().describe("Child TTL seconds (clamped to your plan)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await forkSandbox(ctx, {
        sandboxId: params.sandboxId,
        snapshotId: params.snapshotId,
        count: params.count,
        name: params.name,
        timeoutSeconds: params.timeoutSeconds,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "list_snapshots",
    "List your saved sandbox snapshots (copy-on-write clone sources): snapshotId, name, source box, size, created date.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listSnapshots(ctx);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "delete_snapshot",
    "Delete a sandbox snapshot, freeing its stored image. Does not affect the source box or any children already forked from it.",
    {
      snapshotId: z.string().describe("Snapshot ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteSnapshot(ctx, params.snapshotId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // ── Plantillas derivadas (template-snapshot) ──
  server.tool(
    "sandbox_template_snapshot",
    "Capture a PREPARED running sandbox (deps installed, seeds written, bootstrap done) ONCE as a reusable DERIVED TEMPLATE keyed by (key, hash), without stopping it. From then on sandbox_create with the same templateKey+templateHash boots a box with that bootstrap already done, in the time of a normal create (~24 ms + boot) — no snapshot-fork, no re-install. Idempotent: if (key, hash) already exists it returns reused:true and does not touch the box. Put in `hash` a digest of what determines the bootstrap (base template, deps manifest, seeds, skills) — NEVER prompts or credentials: secrets are scrubbed from the template and each child gets its own `env`. The base template being rebaked makes it stale (409 DerivedTemplateStale on create → capture again). Unused for 30 days → auto-deleted. Returns { derivedId, key, hash, baseTemplate, sizeBytes, reused }.",
    {
      sandboxId: z.string().describe("Running sandbox to capture"),
      key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).describe("Content key, e.g. 'eve:agent-main' or 'fleet:6a55'"),
      hash: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/).describe("Content hash (sha256 of what defines the bootstrap)"),
      name: z.string().max(64).optional().describe("Human label"),
    },
    { idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      return ok(await createTemplateSnapshot(ctx, sandboxId, rest));
    })
  );

  server.tool(
    "sandbox_list_template_snapshots",
    "List your derived templates (captured with sandbox_template_snapshot): derivedId, key, hash, baseTemplate, sizeBytes, createdAt, lastUsedAt. Check here whether a (key, hash) pair is already prepared before bootstrapping a box.",
    {},
    { readOnlyHint: true, openWorldHint: false },
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const items = await listTemplateSnapshots(ctx);
      return ok(paginate(items, { total: items.length }));
    })
  );

  server.tool(
    "sandbox_delete_template_snapshot",
    "Delete a derived template by derivedId. Fails with 409 DerivedTemplateInUse while children created from it are alive (starting/running/suspended) — destroy them first. Does not affect the source box.",
    {
      derivedId: z.string().describe("Derived template id (dt_…)"),
    },
    { destructiveHint: true, idempotentHint: true, openWorldHint: false },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await deleteTemplateSnapshot(ctx, params.derivedId));
    })
  );

  server.tool(
    "sandbox_exec",
    "Execute a shell command inside a sandbox. Returns stdout, stderr, exitCode, durationMs. Default timeout 60s, max 600s.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      command: z.string().describe("Shell command (e.g. 'ls -la /app', 'npm install')"),
      cwd: z.string().optional().describe("Working directory (default /root)"),
      timeoutSeconds: z.number().int().min(1).max(600).optional().describe("Kill command if it exceeds this (default 60)"),
      env: z.record(z.string()).optional().describe("Extra environment variables"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await execCommand(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_codex_connect",
    "Pone la sesión de Codex del usuario (su plan de ChatGPT Plus/Pro, guardada en su vault como CODEX_AUTH) en ~/.codex/auth.json de una caja, en un paso, e instala Codex si falta y hay npm. Desde ahí `codex exec …` en la caja usa SU plan, sin OPENAI_API_KEY. No pisa una sesión que la caja ya tenga (puede ser más nueva; `force: true` la reemplaza). Si el vault no tiene sesión: que el usuario haga `codex login --device-auth` una vez en una caja (arráncalo con sandbox_exec_background y lee el link y el código con sandbox_exec_status; muéstraselos, él inicia sesión con su cuenta) y luego sandbox_codex_save. Sólo para cajas del usuario, no para agentes de la Flota.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      force: z.boolean().optional().describe("Reemplazar la sesión que ya tenga la caja. Default false."),
      install: z.boolean().optional().describe("Instalar Codex (npm) si falta. Default true."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { connectCodex } = await import("../core/codexAuth");
      return ok(await connectCodex(ctx, params.sandboxId, { force: params.force, install: params.install }));
    })
  );

  server.tool(
    "sandbox_codex_save",
    "Guarda en el vault del usuario (CODEX_AUTH) la sesión de Codex de una caja (~/.codex/auth.json): después de que el usuario hizo `codex login --device-auth` ahí, o para guardar la versión renovada (OpenAI rota el token al renovar). Sólo guarda si la de la caja es más nueva que la del vault. Al borrar una caja por la API esto pasa solo.",
    { sandboxId: z.string().describe("Sandbox ID") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { saveCodex } = await import("../core/codexAuth");
      return ok(await saveCodex(ctx, params.sandboxId));
    })
  );

  server.tool(
    "sandbox_run_code",
    "Run a snippet of Python/Node/Bash inline (no need to write a file first). Output captured. Default lang=python. NOTE: each call runs a FRESH process (python3 -c / node -e / bash -c) — there is NO persistent kernel, so variables do NOT survive between calls. Put dependent lines in a single call, or persist state to a file with sandbox_files_write. For stateful Python across cells (and matplotlib charts), use sandbox_run_cell on a 'code-interpreter' sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      code: z.string().describe("Source code to execute"),
      lang: z.enum(["python", "node", "bash"]).optional().describe("Language runtime (default python)"),
      timeoutSeconds: z.number().int().min(1).max(600).optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await runCode(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_files_write",
    "Write a file inside the sandbox. Creates parent dirs if needed. Use encoding=base64 for binary content.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute path inside sandbox (e.g. /app/main.py)"),
      content: z.string().describe("File content (utf8 or base64)"),
      encoding: z.enum(["utf8", "base64"]).optional().describe("Default utf8"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxWriteFile(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_files_read",
    "Read a file from the sandbox. Small text (<50KB) returns inline JSON with full content. Recognized images (PNG/JPEG/GIF/WebP) under 1MB return as MCP image blocks. Larger or binary files upload to platform storage and return a 7-day signed URL plus metadata — this prevents context-window blow-up in the consuming agent. Use encoding=base64 for binary.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute path inside sandbox"),
      encoding: z.enum(["utf8", "base64"]).optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, path, encoding } = params;
      // Sin encoding explícito se lee en base64: el host decodifica utf8 con
      // pérdida (U+FFFD) y corrompía binarios >1MB en la ruta de storage.
      const result = await sandboxReadFile(ctx, sandboxId, { path, encoding: encoding ?? "base64" });
      return offloadOversizedRead(ctx, result, path, { autoDetect: !encoding });
    })
  );

  server.tool(
    "sandbox_files_list",
    "List directory entries (name, size, isDir, modifiedAt) inside the sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute directory path inside sandbox"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxListFiles(ctx, sandboxId, rest);
      return ok(paginate(result.entries, { total: result.entries.length }));
    })
  );

  server.tool(
    "sandbox_files_delete",
    "Delete a file or directory inside the sandbox. Pass recursive=true to remove a non-empty directory.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute path inside sandbox"),
      recursive: z.boolean().optional().describe("Remove directory and its contents (default false)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxDeleteFile(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_files_move",
    "Move or rename a file/directory inside the sandbox. Parent directories of the destination are created if needed.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      from: z.string().describe("Absolute source path"),
      to: z.string().describe("Absolute destination path"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxMoveFile(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_files_mkdir",
    "Create a directory (and any missing parents) inside the sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute directory path inside sandbox"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxMkdir(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_files_edit",
    "Surgically edit a file inside the sandbox: replace oldString with newString in place (read → replace → write). Use this instead of sandbox_exec + sed/echo — it sidesteps shell-escaping entirely. By default replaces ALL occurrences and returns the count; pass replaceAll=false to change only the first match (and to fail when oldString is ambiguous). Errors if oldString is not found.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      path: z.string().describe("Absolute path inside sandbox (e.g. /opt/ghosty-gc/server.js)"),
      oldString: z.string().describe("Exact substring to find (verbatim, including whitespace)"),
      newString: z.string().describe("Replacement text"),
      replaceAll: z.boolean().optional().describe("Replace every occurrence (default true). false = first match only, errors if ambiguous."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxEditFile(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_logs",
    "Read recent journald (systemd) logs from inside the sandbox — native log access instead of piping journalctl through sandbox_exec. Filter to one service with unit (e.g. 'ghosty-gc-runtime'); omit it for the whole journal. lines tails the last N (default 200, max 5000), since accepts a journalctl time spec (e.g. '10 min ago', '2026-06-23 12:00'), grep filters lines. Streaming/follow is NOT supported.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      unit: z.string().optional().describe("systemd unit to filter, e.g. 'ghosty-gc-runtime' (templates emit '<template>-runtime')"),
      lines: z.number().int().min(1).max(5000).optional().describe("Tail the last N lines (default 200)"),
      since: z.string().optional().describe("journalctl time spec, e.g. '10 min ago'"),
      grep: z.string().optional().describe("Only return lines containing this string"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxReadLogs(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_runtime",
    "Control the service daemon running inside the sandbox via systemd — no manual systemctl/npm through sandbox_exec. action='status' shows a unit's state (or lists running services if unit omitted); 'restart' restarts a unit (unit required); 'rebuild' runs buildCommand in cwd then restarts unit (if given). Build runs with a 10-min timeout.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      action: z.enum(["restart", "rebuild", "status"]).describe("status (read) | restart | rebuild"),
      unit: z.string().optional().describe("systemd unit, e.g. 'ghosty-gc-runtime'. Required for restart."),
      buildCommand: z.string().optional().describe("Build command for rebuild, e.g. 'npm run build'. Required for rebuild."),
      cwd: z.string().optional().describe("Working directory for the build, e.g. /opt/ghosty-gc"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxRuntimeControl(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_apply_patch",
    "Atomic hotfix in one call: apply N surgical edits, then optionally rebuild and restart the service. Edits run first and sequentially (a failing edit aborts before any build). If rebuild is given and the build exits non-zero, the restart is SKIPPED so your running daemon stays up. Returns { applied, buildOutput, buildExitCode, restarted, status }. Use this to ship a fix to a running box without juggling write+exec+restart yourself.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      edits: z
        .array(
          z.object({
            path: z.string().describe("Absolute path inside sandbox"),
            oldString: z.string().describe("Exact substring to find"),
            newString: z.string().describe("Replacement text"),
            replaceAll: z.boolean().optional().describe("Replace all occurrences (default true)"),
          })
        )
        .min(1)
        .describe("Edits applied in order before any rebuild/restart"),
      rebuild: z
        .object({ buildCommand: z.string().describe("e.g. 'npm run build'"), cwd: z.string().optional() })
        .optional()
        .describe("Run a build after edits; restart is skipped if the build fails"),
      restart: z
        .object({ unit: z.string().describe("systemd unit, e.g. 'ghosty-gc-runtime'") })
        .optional()
        .describe("Restart this unit after a successful build (or right after edits if no rebuild)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await sandboxApplyPatch(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_expose_port",
    "Expose a port running inside the sandbox as a public HTTPS URL (e.g. https://sb-<id>-<port>.sandboxes.easybits.cloud) — like E2B getHost / Daytona getPreviewLink. The unguessable sandboxId is the capability; anyone with the URL can reach the service. The URL is live while the sandbox is running. Start your server first (e.g. via sandbox_exec) then expose its port. Serves LAYER 7 over an auto-issued TLS cert: HTTP/HTTPS AND WebSocket — connect with wss:// on the SAME hostname, no tunnel (cloudflared etc.) and no raw port needed. What it does NOT do is raw layer 4, so 22/23/25/445/3389 are rejected — use sandbox_expose_raw_port for those. If the response carries a `warning` field, the service is listening only on 127.0.0.1 inside the box: the URL is published but will return 502 until you rebind it to 0.0.0.0 (or ::).",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      port: z.number().int().min(1).max(65535).describe("Port the service listens on inside the sandbox"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await exposeSandboxPort(ctx, params.sandboxId, params.port);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_expose_raw_port",
    "Expose a RAW layer-4 (TCP/UDP) port of the sandbox — the only way to reach a service that does not speak HTTP (SSH on 22, media/UDP). NOT needed for WebSocket: wss:// works over sandbox_expose_port, which serves layer 7 (HTTP + WS) and rejects only 22/23/25/445/3389. Returns { hostPort, guestPort, protocol, host, endpoint }: dial `endpoint` (\"<host>:<hostPort>\") verbatim — the host port comes from a pool (49000-49999), is DIFFERENT per box and is NOT equal to the guest port. It is also not stable: it is released when the box is destroyed, so read it again instead of remembering it. Capability-gated by template: a 403 means this template has no such raw port (permanent — do NOT retry).",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      port: z.number().int().min(1).max(65535).describe("Port inside the VM (e.g. 22 for SSH)"),
      protocol: z.enum(["tcp", "udp"]).default("tcp").describe("L4 protocol"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await exposeSandboxRawPort(ctx, params.sandboxId, params.port, params.protocol);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_unexpose_raw_port",
    "Tear down a raw TCP/UDP forward created with sandbox_expose_raw_port. The host port returns to the pool and may be re-assigned to another box.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      port: z.number().int().min(1).max(65535).describe("Port inside the VM"),
      protocol: z.enum(["tcp", "udp"]).default("tcp").describe("L4 protocol"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await unexposeSandboxRawPort(ctx, params.sandboxId, params.port, params.protocol);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_set_network_policy",
    "Set the EGRESS policy of one box: \"allow-all\", \"deny-all\", or a domain allow-list { allow: { \"api.github.com\": [], \"registry.npmjs.org\": [] } } (hosts exactos o IPs; NO wildcards like *.x — a bare \"*\" means allow-all). Only the domains you authorize for THIS box can be reached, or none; a connection to a domain not on the list simply does not leave the VM. Changes apply live over the API, persist across suspend/resume, and take effect once this call returns — call it BEFORE the egress you want governed. `transform` (header injection at the firewall) is NOT supported and is rejected with a clear error (permanent — do not retry with it). Same shape as eve/@vercel/sandbox setNetworkPolicy.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      policy: z
        .union([
          z.literal("allow-all"),
          z.literal("deny-all"),
          z.object({ allow: z.record(z.string(), z.array(z.object({}).passthrough())) }),
        ])
        .describe('"allow-all" | "deny-all" | { allow: { "<domain>": [] } }'),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await setSandboxNetworkPolicy(ctx, params.sandboxId, params.policy);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_get_network_policy",
    "Read the current egress policy of a box (\"allow-all\" when none was set).",
    { sandboxId: z.string().describe("Sandbox ID") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getSandboxNetworkPolicy(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_ssh_enable",
    "Give the user SSH into the box, in one call: injects their public key(s) and restarts the box sshd. HAND THE USER `tunnel.setup` THEN `tunnel.command` — that path rides 443, so it works from offices and corporate VPNs where a high port silently fails and reaches you as an unreproducible 'it won't connect'. The top-level `command` uses a pool port: offer it only as a fallback, and never write its port into docs or remember it across sessions (it is neither 22 nor stable — call this again to read it back). The box's sshd is fail-closed: without a key it does not run at all, which is why the key must go in first. Access is key-only, as root. Only templates that declare port 22 work (dev-box is the one to recommend to users) — a 403 means this template has no SSH and is a permanent answer, do NOT retry.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      publicKeys: z
        .array(z.string())
        .min(1)
        .describe("SSH public keys, one per array item (e.g. 'ssh-ed25519 AAAA... user@host')"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await enableSandboxSsh(ctx, params.sandboxId, params.publicKeys);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_ssh_disable",
    "Close the SSH forward (port 22) of a sandbox. The key stays injected and sshd keeps running inside the box — it just becomes unreachable from outside. To actually revoke someone, remove their key from /app/secrets.env.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await disableSandboxSsh(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_domain_add",
    "Attach a custom domain to a sandbox port, served over HTTPS at https://<domain> with an auto-issued TLS cert — instead of the default sb-<id>-<port>.sandboxes.easybits.cloud URL. Works for BOTH subdomains (app.cliente.com → CNAME) and apex/root domains (cliente.com → A record). The response's `dns` field tells you the EXACT record to create (type/name/value): apex returns an A record, subdomains a CNAME. Expose/serve the port first; one domain maps to one sandbox. After the customer sets the DNS record, use sandbox_domain_verify to confirm it's live.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      domain: z.string().describe("Custom subdomain, e.g. app.cliente.com (no scheme, no port)"),
      port: z.number().int().min(1).max(65535).describe("Port the service listens on inside the sandbox"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await addSandboxDomain(ctx, params.sandboxId, params.domain, params.port);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_domain_remove",
    "Detach a custom domain from a sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      domain: z.string().describe("The custom domain to remove"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await removeSandboxDomain(ctx, params.sandboxId, params.domain);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_domain_list",
    "List the custom domains attached to a sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listSandboxDomains(ctx, params.sandboxId);
      return ok(paginate(result, { total: result.length }));
    })
  );

  server.tool(
    "sandbox_domain_verify",
    "Check whether a custom domain is live: confirms DNS resolves and that https://<domain> serves with a valid TLS cert. Use after the customer sets the CNAME to tell them whether it's ready or what's still missing.",
    {
      domain: z.string().describe("The custom domain to verify"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await verifySandboxDomain(ctx, params.domain);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_exec_background",
    "Start a long-running command in the background. Returns { execId, status } immediately instead of blocking like sandbox_exec. Poll with sandbox_exec_status; list with sandbox_exec_list; stop with sandbox_exec_kill. Use for dev servers / long tasks — pair with sandbox_expose_port to reach a server it starts. Do NOT try to background a command inside sandbox_exec with nohup or &: sandbox_exec is a synchronous call and its shell dies with the response, taking the child with it. Prefer writing the command as `exec <program>` (e.g. 'exec node server.mjs'): the shell is REPLACED by your process instead of staying as its parent, so logs and signals go straight to it.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      command: z.string().describe("Shell command to run in the background (e.g. 'npm run dev', 'python app.py')"),
      cwd: z.string().optional().describe("Working directory (default /root)"),
      env: z.record(z.string()).optional().describe("Extra environment variables"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await execBackground(ctx, sandboxId, rest);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_exec_status",
    "Poll a background command started with sandbox_exec_background. Returns status (running/exited), exitCode (when exited), and the captured stdout/stderr tail (last 1MB each).",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      execId: z.string().describe("The execId returned by sandbox_exec_background"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await execBackgroundStatus(ctx, params.sandboxId, params.execId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_exec_list",
    "List the background commands of a sandbox: execId, command, status, exit code and log sizes. This is how you recover an execId you lost — without it a running process cannot be polled or killed. Returns sizes, not the log bodies; use sandbox_exec_status for those.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await execBackgroundList(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "sandbox_exec_kill",
    "Kill a background command started with sandbox_exec_background. Signals the whole process GROUP (SIGTERM, then SIGKILL after a grace period), so a dev server's forked children die too instead of surviving and holding the port. Killing an already-finished command is a success, not an error: it returns ok with alreadyExited.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      execId: z.string().describe("The execId returned by sandbox_exec_background"),
      graceSeconds: z
        .number()
        .int()
        .min(0)
        .max(30)
        .optional()
        .describe("Seconds to wait between SIGTERM and SIGKILL (default 5). Use 0 to kill immediately."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await execBackgroundKill(ctx, params.sandboxId, params.execId, {
        graceSeconds: params.graceSeconds,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );



  server.tool(
    "sandbox_set_bootstrap",
    "Declare the BOOTSTRAP of a sandbox: a script the host runs EVERY TIME the box wakes up, before the agent gets its first message. This closes a gap nobody else covers — a box restored from a snapshot revives with NO boot (no systemd, no entrypoint, no .bashrc), so one that slept three days wakes up with three-day-old code and nothing says so. Typical use: `git fetch && git checkout -B sesion/$EB_SANDBOX_ID origin/main`, or linking skills/AGENTS.md into the workdir. Make it idempotent (use `checkout -B`, not `-b`) — it runs on every wake. Env available: EB_RESUME=1, EB_SANDBOX_ID. Runs in /data/work. ⚠️ NEVER put a credential in the script: the recipe travels in metadata and shows up in listings. Pass an empty script to turn it off.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      script: z
        .string()
        .max(8192)
        .describe("Bash script to run on every wake-up. Empty string disables it."),
      mode: z
        .enum(["async", "blocking"])
        .optional()
        .describe(
          "async (default): the box answers immediately while the script runs — the first message doesn't pay for it. blocking: wait for it (up to timeoutSeconds) before serving, for when the work MUST be done first. A failing script never makes the box unreachable either way."
        ),
      timeoutSeconds: z
        .number()
        .int()
        .min(1)
        .max(120)
        .optional()
        .describe("How long the script may run (default 20, max 120)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      return ok(await setSandboxBootstrap(ctx, sandboxId, rest));
    })
  );

  // ── Git ────────────────────────────────────────────────────────────────────
  // Sin esto, el trabajo de un agente muere con la caja. La credencial va POR
  // LLAMADA y acepta `$secret:NOMBRE` del vault: nunca queda en `.git/config`
  // ni es visible en `ps`.
  const gitAuthShape = {
    token: z
      .string()
      .optional()
      .describe(
        "Token para repos privados. Acepta el valor literal o una referencia al vault: '$secret:GITHUB_TOKEN' (recomendado). Se usa SOLO en esta llamada — no queda guardado en la caja ni en .git/config."
      ),
    username: z
      .string()
      .optional()
      .describe("Usuario para el token (default 'x-access-token', que es lo que espera un PAT de GitHub)"),
  };

  server.tool(
    "sandbox_git_clone",
    "Clone a git repo into a sandbox. For private repos pass `token` (ideally as '$secret:NAME' from the vault) — credentials are used for this call only and are NEVER written to .git/config or visible in `ps`. Use `commit` to check out a specific sha (detached HEAD); otherwise the clone is shallow by default.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      repo: z.string().describe("Repo URL, e.g. https://github.com/user/repo.git (no embedded credentials)"),
      dir: z.string().describe("Absolute path to clone into, e.g. /data/work"),
      branch: z.string().optional().describe("Branch to check out"),
      depth: z.number().int().min(1).optional().describe("Shallow clone depth (default 1). Ignored when `commit` is set."),
      commit: z.string().optional().describe("Specific commit sha — clones full history and detaches HEAD there"),
      ...gitAuthShape,
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, token, username, ...rest } = params;
      return ok(
        await gitClone(ctx, sandboxId, { ...rest, auth: { token, username } })
      );
    })
  );

  server.tool(
    "sandbox_git_status",
    "Structured git status for a repo in a sandbox: branch, upstream, ahead/behind counts, and the staged/modified/untracked/conflicted file lists. Parsed from porcelain=v2, so it is stable across git versions and locales.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await gitStatus(ctx, params.sandboxId, { dir: params.dir }));
    })
  );

  server.tool(
    "sandbox_git_commit",
    "Stage and commit in a sandbox repo. Stages everything by default; pass `paths` to stage a subset. If there is nothing to commit this returns { nothingToCommit: true } as a SUCCESS — it is not an error, so don't retry. Author identity is per-call and leaves no `git config` behind.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
      message: z.string().describe("Commit message"),
      addAll: z.boolean().optional().describe("Stage all changes first (default true)"),
      paths: z.array(z.string()).optional().describe("Stage only these paths instead of everything"),
      authorName: z.string().optional().describe("Commit author name (default 'EasyBits Agent')"),
      authorEmail: z.string().optional().describe("Commit author email (default agent@easybits.cloud)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      return ok(await gitCommit(ctx, sandboxId, rest));
    })
  );

  server.tool(
    "sandbox_git_push",
    "Push a sandbox repo to its remote. Pass `token` (or '$secret:NAME') for private repos. `force` uses --force-with-lease, so a push that would discard someone else's commits fails instead of silently winning.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
      remote: z.string().optional().describe("Remote name (default origin)"),
      branch: z.string().optional().describe("Branch to push (default: the current one)"),
      setUpstream: z.boolean().optional().describe("Set the upstream tracking branch (-u)"),
      force: z.boolean().optional().describe("Force push with lease — refuses if the remote moved"),
      ...gitAuthShape,
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, token, username, ...rest } = params;
      return ok(await gitPush(ctx, sandboxId, { ...rest, auth: { token, username } }));
    })
  );

  server.tool(
    "sandbox_git_pull",
    "Pull into a sandbox repo. Fast-forward only by default (pass rebase:true to rebase). Returns any conflicted paths so the agent can act on them instead of guessing.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
      rebase: z.boolean().optional().describe("Rebase local commits on top instead of fast-forward only"),
      ...gitAuthShape,
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, token, username, ...rest } = params;
      return ok(await gitPull(ctx, sandboxId, { ...rest, auth: { token, username } }));
    })
  );

  server.tool(
    "sandbox_git_checkout",
    "Switch branches in a sandbox repo. With create:true it uses `checkout -B`, which is idempotent — safe to run on every wake-up without failing on 'branch already exists'.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
      branch: z.string().describe("Branch name"),
      create: z.boolean().optional().describe("Create or reset the branch (-B). Idempotent."),
      from: z.string().optional().describe("Start point when creating, e.g. origin/main"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      return ok(await gitCheckout(ctx, sandboxId, rest));
    })
  );

  server.tool(
    "sandbox_git_log",
    "Commit history of a sandbox repo, paginated. Returns { items, nextCursor, hasMore } — pass nextCursor back as `cursor` for the next page.",
    {
      sandboxId: z.string().describe("Sandbox ID"),
      dir: z.string().describe("Absolute path of the repo"),
      limit: z.number().int().min(1).max(200).optional().describe("Commits per page (default 20)"),
      cursor: z.string().optional().describe("nextCursor from a previous call"),
      path: z.string().optional().describe("Only commits touching this path"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const { items, nextCursor } = await gitLog(ctx, sandboxId, rest);
      return ok(paginate(items, { nextCursor }));
    })
  );

  server.tool(
    "sandbox_run_cell",
    "Run code in the sandbox's PERSISTENT Jupyter kernel — variables, imports and loaded data survive between calls (unlike sandbox_run_code, which is a fresh process each time). Requires a sandbox created with template='code-interpreter'. Returns stdout/stderr plus rich results; matplotlib charts (image/png) come back as native image blocks so the model can see them.",
    {
      sandboxId: z.string().describe("Sandbox ID (must be a 'code-interpreter' template)"),
      code: z.string().describe("Python code for this cell. Builds on the kernel's accumulated state."),
      timeoutSeconds: z.number().int().min(1).max(600).optional().describe("Kill the cell if it exceeds this (default 60)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { sandboxId, ...rest } = params;
      const result = await runCell(ctx, sandboxId, rest);
      // Image results → native MCP image blocks; everything else stays in the
      // JSON summary so the model still sees stdout/stderr/errors and text outputs.
      const images = (result.results || []).filter((r) => r.type === "image/png");
      const summary = {
        stdout: result.stdout,
        stderr: result.stderr,
        error: result.error ?? null,
        results: (result.results || []).filter((r) => r.type !== "image/png"),
        images: images.length,
      };
      const content: any[] = [{ type: "text", text: JSON.stringify(summary, null, 2) }];
      for (const img of images) {
        content.push(safeImageBlock(img.data, "image/png", "sandbox_run_cell"));
      }
      return { content };
    })
  );

  server.tool(
    "sandbox_kernel_restart",
    "Restart the persistent Jupyter kernel for a 'code-interpreter' sandbox — clears all state (variables, imports). Use to start fresh without recreating the sandbox.",
    {
      sandboxId: z.string().describe("Sandbox ID (must be a 'code-interpreter' template)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await kernelRestart(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_run",
    "Start a managed Claude agent (Claude Agent SDK loop) inside a fresh Firecracker microVM. By default the agent has Bash/Read/Write/Edit/Glob/Grep/WebFetch (interactive/session tools like Agent, AskUserQuestion, Skill, TodoWrite are denied — this is a headless VM) and full root with open internet egress. EasyBits supplies Anthropic credentials by default (OAuth/Max-plan token preferred, API key fallback) and bills the run; switch to BYOK (Bring Your Own Key) by registering your own credential via `secret_set` and passing it in secrets[] — supported names: \"CLAUDE_CODE_OAUTH_TOKEN\" (Max plan), \"ANTHROPIC_API_KEY\" (pay-per-token). With BYOK Claude tokens are billed by Anthropic directly to your account; EasyBits charges 0 for tokens. Pass other entries in `secrets: [...]` to inject EasyBits Secrets as env vars in the sandbox — spawned MCP children (brightdata, easybits, etc.) inherit them via process.env. ASYNC: returns { jobId, status:'running' } immediately. Poll with `agent_run_status({ jobId })` until status is 'done'/'error'/'expired'. Sandbox auto-destroys at 30 min TTL — that's the real cap on a runaway loop. Default: claude-sonnet-4-6, no turn cap unless you pass max_turns.",
    {
      prompt: z.string().min(1).describe("Task for the agent. Be specific about expected outputs (file paths, summary, etc)."),
      system: z.string().optional().describe("Override system prompt. If omitted, the SDK's default Claude Code system prompt is used."),
      model: z.string().optional().describe("Anthropic model id (default claude-sonnet-4-6)"),
      max_turns: z.number().int().min(1).optional().describe("Max agent loop iterations before forced stop. Omit to let the agent run until natural completion or the 30-min sandbox TTL — that TTL is the real cap. With BYOK, token cost is on your Anthropic account."),
      allowed_tools: z.array(z.string()).optional().describe("Allowlist of tools the agent can use, e.g. ['Bash','Read','Write']. If omitted, all default SDK tools are allowed."),
      mcp_servers: z.record(z.unknown()).optional().describe("Additional MCP servers the agent can connect to. Shape: { name: { command, args, env } } or { name: { type: 'http', url, headers } }. Grant via allowed_tools entries like 'mcp__name__*'. In env values, use `$secret:NAME` to inject a registered secret under whatever env-var-name the MCP child expects (e.g. brightdata: env: { API_TOKEN: '$secret:BRIGHTDATA_API_TOKEN' }) — the referenced name must be listed in `secrets[]`."),
      secrets: z.array(z.string()).optional().describe("Names of EasyBits Secrets to inject as env vars in the sandbox. The MCP servers spawned inside (brightdata, easybits, etc.) inherit them via process.env — no need to repeat them under mcp_servers[name].env. Register names via secret_set; list with secret_list."),
      pool_key: z.string().optional().describe("Opt-in warm-pool reuse — pick any stable name (e.g. 'screenshots'). Subsequent agent_run calls with the same pool_key reuse an idle pooled sandbox instead of cold-starting a fresh one (~5s saved, plus cached MCP packages). Concurrent calls land on disposable sandboxes when the pool is busy, so no two runs share a VM. Different pool_keys = isolated pools."),
      pool_size: z.number().int().min(1).optional().describe("Max number of warm sandboxes that can stay alive for this pool_key (default 2). When N parallel calls hit a pool with size N, all N go warm on the next round; calls beyond that fall back to disposable sandboxes."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await enqueueAgentRun(ctx, {
        prompt: params.prompt,
        system: params.system,
        model: params.model,
        maxTurns: params.max_turns,
        allowedTools: params.allowed_tools,
        mcpServers: params.mcp_servers,
        secrets: params.secrets,
        poolKey: params.pool_key,
        poolSize: params.pool_size,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_run_status",
    "Poll an agent run started with `agent_run`. Returns the current status: 'running' (still working), 'done' (success — result + steps + usage included), 'error' (failed — error + log included), or 'expired' (sandbox auto-destroyed at TTL before the result was fetched). IDEMPOTENT: safe to call repeatedly — billing fires exactly once and the sandbox is left running until you call `agent_run_destroy` or its 30-min TTL expires.",
    {
      job_id: z.string().describe("The jobId returned by agent_run"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getAgentRunStatus(ctx, params.job_id);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_run_destroy",
    "Destroy the sandbox underlying an agent run. Call this after you've successfully fetched the result via `agent_run_status` to free resources eagerly. If you don't call it, the sandbox auto-destroys at its 30-min TTL.",
    {
      job_id: z.string().describe("The jobId returned by agent_run"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await destroyAgentRun(ctx, params.job_id);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "templates_list",
    "List available sandbox templates with metadata for catalog UI: tier (chat-embed/coding-harness/autonomous/custom/base), display name, description, required env vars and connection modes. Used by ghosty.studio to render dynamic 'new agent' forms. Pass tier= to filter (e.g. tier=chat-embed for embeddable chatbots only).",
    {
      tier: z.enum(["chat-embed", "coding-harness", "autonomous", "custom", "base"]).optional().describe("Filter by tier"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listTemplates(ctx, params);
      return ok(paginate(result, { total: result.length }));
    })
  );

  server.tool(
    "agent_create",
    "⚠️ DEPRECATED para cajas permanentes: usa `create_machine` (modelo único de caja — Sandbox permanente con billing + delegación; pasa `template` + `env`). `agent_create` se mantiene por compatibilidad (clientes existentes / ghosty-studio). Spawn a long-lived agent inside a Firecracker microVM and return its reachable agentUrl. Distinct from `agent_run` (Claude one-shot managed): this returns a persistent endpoint you can post messages to. DEFAULT y producto principal = 'rust-ghosty' (Ghosty: cerebro CodeWhale/Rust DeepSeek-first + canales web SSE y WhatsApp, con búsqueda web BrightData y catálogo easybits ya cableados) — spawnéalo con SOLO `agent_create({})` o `agent_create({name:'...'})`: easybits inyecta DeepSeek/runtime/easybits/admin del vault del dueño, NO necesitas `env`. Otros templates disponibles: 'computer-ghosty'/'computer-ghosty-gemini' = workstation computer-use (escritorio Linux XFCE que el agente maneja + terminal; tras 'running', `agent_list` da un `desktopUrl` noVNC público y un `terminalUrl`), y 'ghostyclaw' = daemon nanoclaw always-on (WhatsApp/Slack/Telegram). El `env` se inyecta al runtime al arrancar — nunca se hornea en la imagen. Returns { sandboxId, agentUrl, healthUrl }.",
    {
      template: z.enum(["rust-ghosty", "ghosty-gc", "computer-ghosty", "computer-ghosty-gemini", "ghostyclaw"]).default("rust-ghosty").describe("Agent template. DEFAULT = 'rust-ghosty' (Ghosty con DeepSeek directo, llave DEEPSEEK_API_KEY del dueño). 'ghosty-gc' = Ghosty con cerebro ghostycode; necesita la DEEPSEEK_API_KEY del dueño (el proxy medido de EasyBits se retiró el 14-dic-2026). 'rust-ghosty' = cerebro CodeWhale (cerebro CodeWhale, DeepSeek directo). 'computer-ghosty'/'computer-ghosty-gemini' = workstation computer-use (escritorio noVNC + terminal). 'ghostyclaw' = daemon nanoclaw always-on (WhatsApp/Slack/Telegram)."),
      env: z.record(z.string()).default({}).describe("Environment variables for the agent. Para 'rust-ghosty' déjalo VACÍO ({}): easybits inyecta DeepSeek/runtime/easybits/admin del vault del dueño. Para 'computer-ghosty'/'computer-ghosty-gemini' (Anthropic/Google) y 'ghostyclaw' las keys salen del vault salvo override aquí."),
      name: z.string().max(64).optional().describe("Optional human-friendly label"),
      timeoutSeconds: z.number().int().min(60).max(MAX_SANDBOX_TTL_SECONDS).optional().describe("Auto-destroy after N seconds (default 300; max depends on plan: Byte 3600 · Mega 14400 · Tera 86400)"),
      port: z.number().int().min(1).max(65535).optional().describe("Override agent port (default 3000 for chat-*)"),
      healthPath: z.string().optional().describe("Override health probe path (default /health)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createAgent(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "ghosty_spawn",
    "Spawn THE default Ghosty agent — zero configuration. Uses EasyBits' managed Anthropic credentials (same billing pattern as agent_run: tokens charged via AiGenerationLog), Haiku 4.5 model, and a generic Ghosty system prompt. For when the caller just wants 'an agent' without choosing template, model, or providing keys. Persistent runtime (chat-anthropic, ~256MB). Override via systemPrompt if you want a non-default persona. Returns { sandboxId, agentUrl, healthUrl }.",
    {
      name: z.string().max(64).optional().describe("Optional human-friendly label (default 'ghosty')"),
      systemPrompt: z.string().optional().describe("Override Ghosty's default system prompt"),
      timeoutSeconds: z.number().int().min(60).max(MAX_SANDBOX_TTL_SECONDS).optional().describe("Auto-destroy after N seconds (default 300; max depends on plan: Byte 3600 · Mega 14400 · Tera 86400)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await spawnGhosty(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "goose_spawn",
    "Spawn THE managed Goose agent — zero configuration. Block's open-source coding agent running as ACP server (JSON-RPC over SSE) inside a Firecracker microVM. Uses EasyBits' managed Anthropic credentials (Haiku 4.5). Returns { sandboxId, agentUrl, healthUrl, agentId, embedToken }. systemPrompt is currently ignored for Goose (uses Goose default).",
    {
      name: z.string().max(64).optional().describe("Optional human-friendly label (default 'Goose')"),
      timeoutSeconds: z.number().int().min(60).max(MAX_SANDBOX_TTL_SECONDS).optional().describe("Auto-destroy after N seconds (default 300; max depends on plan: Byte 3600 · Mega 14400 · Tera 86400)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await spawnAutonomous(ctx, { brand: "goose-managed", ...params });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_message",
    "Send a chat message to a persistent agent created via `agent_create` / `ghosty_spawn` (chat-* templates) and return the assembled response. Internally proxies through sandbox-host (the microVM's IP isn't routable from outside) and consumes the SSE stream into a single string. For real-time token streaming from a browser, use the public /api/v2/agents/:id/message endpoint with the embedToken instead. Returns { content, tokens, usage? } — `usage` {inputTokens, outputTokens, totalTokens} llega cuando el agente lo reporta (ACP: ghosty-lite / goose) y son totales de la SESIÓN, no del turno; `tokens` cae al conteo de chunks si no hay usage.",
    {
      agentId: z.string().describe("agentId returned by agent_create / ghosty_spawn"),
      content: z.string().min(1).describe("User message content"),
      sessionId: z.string().optional().describe("Conversation session id (default 'default'). Multi-visitor embeds should pass a stable per-visitor id."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await messageAgent(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_list",
    "List the persistent agents (chat-*, ghostyclaw, openclaw) owned by the calling account. Use this to enumerate agents before messaging, installing skills, or destroying. Returns AgentRecord[] with agentId, template, name, status, sandboxId, agentUrl, embedToken, createdAt and expiresAt.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listAgents(ctx);
      return ok(paginate(result, { total: result.length }));
    })
  );

  // ── Flota: configurar un FleetAgent por MCP (espejo agent-native de /capabilities) ──
  server.tool(
    "fleet_agent_list",
    "Lista los agentes de la FLOTA (FleetAgent: WhatsApp/WABA/web/Teams) de la cuenta. Distinto de `agent_list` (cajas persistentes). Devuelve { items:[{ id, name, assistantName, workerTemplate, hasOwnNumber, createdAt }], total }. Nunca expone el token del agente. Usa el `id` en `fleet_agent_capabilities` / `fleet_agent_configure`.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      const rows = await db.fleetAgent.findMany({
        where: { ownerId: ctx.user.id },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, assistantName: true, workerTemplate: true, hasOwnNumber: true, createdAt: true },
      });
      return ok(paginate(rows, { total: rows.length }));
    })
  );

  server.tool(
    "fleet_agent_messages",
    "Historial de UNA conversación de un FleetAgent, con cursor. `groupId` es la conversación; `since` es el cursor de la última fila que ya viste (el webhook `turn.completed` trae el suyo) y devuelve SOLO lo posterior. Devuelve { items:[{id,role,text,sender,senderName,mediaUrl,createdAt,cursor}], cursor, hasMore, gap, gapReason?, resetAt? }. ⚠️ `gap:true` = no te fíes del delta, relee entero: `cursor_too_old` (tu cursor ya no sirve) o `context_reset` (tenemos el hilo pero el AGENTE perdió su memoria — su caja se perdió sin respaldo).",
    {
      fleetAgentId: z.string().describe("id del FleetAgent (de fleet_agent_list)"),
      groupId: z.string().describe("la conversación (jid de WhatsApp, `web-<uuid>`, …)"),
      since: z.string().optional().describe("cursor: devuelve solo lo posterior a esa fila"),
      limit: z.number().optional().describe("máximo de filas (tope 200, default 50)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      await ownedFleetAgent(ctx, params.fleetAgentId);
      const page = await listFleetMessages(params.fleetAgentId, params.groupId, {
        since: params.since,
        limit: params.limit,
      });
      // `paginate` es el envelope ÚNICO de toda lista; las señales propias del replay
      // (gap/gapReason/resetAt) viajan al lado, no dentro de la paginación.
      return ok({
        ...paginate(page.items, { nextCursor: page.hasMore ? page.cursor ?? undefined : undefined }),
        cursor: page.cursor,
        gap: page.gap,
        ...(page.gapReason ? { gapReason: page.gapReason } : {}),
        ...(page.resetAt ? { resetAt: page.resetAt } : {}),
      });
    })
  );

  server.tool(
    "fleet_agent_capabilities",
    "Estado de configuración de un FleetAgent (lo mismo que GET /api/v2/fleet-agents/:id/capabilities): conectores (`capabilities` con `secretsPresent`), builtins, `groups` (config por canal; \"*\" = default del agente), `agent` (prompt/modelo/effort/buckets), `engines`, `models`, `buckets`, `skills`, `customMcps`. Úsalo antes de `fleet_agent_configure` para ver qué hay y verificar después.",
    {
      fleetAgentId: z.string().describe("id del FleetAgent (de fleet_agent_list)"),
      q: z.string().optional().describe("filtro del picker de archivos del owner (ownerFiles)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "READ");
      const fa = await ownedFleetAgent(ctx, params.fleetAgentId);
      return ok(await buildCapabilitiesView(fa, params.q ?? null));
    })
  );

  server.tool(
    "fleet_agent_configure",
    "Aplica UNA mutación de configuración a un FleetAgent — el mismo contrato que POST /api/v2/fleet-agents/:id/capabilities. `action` + `params` con los campos de esa acción. Por agente: set-agent-prompt{systemPrompt} · set-name{name} · set-model{model} · set-effort{effort} · set-engine{engine} · set-secret{name,value} (vault del owner) · add-mcp{name,url|pkg,requiredSecret?} (http → Authorization: Bearer <secret>) · remove-mcp{name} · add-skill{files[],name?,description?} · toggle-skill{skillId,on} · delete-skill{skillId} · toggle-own-number{on} · connect-teams · recycle-box. Por canal (params.groupId; \"*\" = todos): set-cap-level{cap,level:off|read|write} (ENCIENDE un MCP añadido con add-mcp — add-mcp solo lo registra) · toggle-builtin{builtin,on} · set-prompt{systemPrompt} · set-toolgroup{buckets[],inherit?} · set-tool-deny{tool,on} · toggle-asset{fileId,on} · set-db-allow{dbAllow[]}. Devuelve { ok:true, ... } o error.",
    {
      fleetAgentId: z.string().describe("id del FleetAgent (de fleet_agent_list)"),
      action: z.enum(CAPABILITY_ACTIONS).describe("acción a aplicar"),
      params: z.record(z.unknown()).optional().describe("campos de la acción (groupId incluido para las de canal)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      requireScope(ctx, "WRITE");
      const fa = await ownedFleetAgent(ctx, params.fleetAgentId);
      const { status, body } = await applyCapabilityAction(fa, { ...(params.params ?? {}), action: params.action });
      if (status >= 400) {
        const err = (body as { error?: string } | null)?.error ?? "capability action failed";
        return fail(err, { status, action: params.action });
      }
      return ok(body);
    })
  );

  server.tool(
    "agent_destroy",
    "Destroy a persistent agent created via `agent_create` / `ghosty_spawn`: kills the underlying Firecracker sandbox AND deletes its registry row, so it disappears from `agent_list` and the dashboard. Idempotent — succeeds even if the sandbox was already gone (e.g. TTL expired). Prefer this over `sandbox_destroy`: the latter only frees the VM and leaves the agent registry orphaned (still shown as running). Pass the `agentId` from `agent_list`. Returns { ok: true }.",
    {
      agentId: z.string().describe("agentId returned by agent_create / ghosty_spawn / agent_list"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await destroyAgent(ctx, params.agentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_install_skill",
    "Install / upload a skill (Agent Skills Open Standard — a SKILL.md with frontmatter `name`, `description`, `tools` + optional bundled assets) onto a persistent agent. The skill is hot-loaded inside the microVM — the next `agent_message` invocation picks it up without restart. Supported templates today: openclaw, ghostyclaw. Returns { ok, name, path, files, bytes }.",
    {
      agentId: z.string().describe("agentId of the persistent agent (from agent_list / agent_create)"),
      skillFilename: z.string().describe("Filename for the SKILL.md (used to derive the slug, e.g. 'image-resize.md' → slug 'image-resize'). The file is renamed to SKILL.md inside the skill dir."),
      skillMarkdown: z.string().min(1).describe("Plain-text body of SKILL.md (UTF-8). Must include YAML frontmatter with at minimum `name` and `description`."),
      assets: z
        .array(
          z.object({
            filename: z.string().describe("Asset filename — must match [A-Za-z0-9._-], lands flat in the skill dir"),
            contentBase64: z.string().describe("Base64-encoded asset content (any binary)"),
          })
        )
        .optional()
        .describe("Optional bundled assets (images, scripts, data files). Each ≤10MB; total upload ≤25MB including SKILL.md."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const toAB = (buf: Buffer): ArrayBuffer =>
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
      const skillContent = toAB(Buffer.from(params.skillMarkdown, "utf8"));
      const assets = (params.assets ?? []).map((a) => ({
        filename: a.filename,
        content: toAB(Buffer.from(a.contentBase64, "base64")),
      }));
      const result = await installSkill(ctx, params.agentId, {
        skillFilename: params.skillFilename,
        skillContent,
        assets,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // --- Desktop recording (computer-use agents) ---
  // Record what a computer-use agent (computer-ghosty-gemini) does on its desktop.
  // ffmpeg captures the screen inside the VM → mp4 served over the SAME public URL
  // as the live desktop (https://sb-<id>-6080.../recordings/<id>.mp4). These tools
  // RETURN that URL — no upload, no extra port. The recording lives while the VM runs.

  server.tool(
    "agent_record",
    "ONE-SHOT: record a computer-use agent (template computer-ghosty-gemini) while it performs a task, and return a public URL to the resulting mp4. Internally: starts screen recording, sends `prompt` to the agent and waits for the turn to finish, stops recording, and returns { url }. This is the simplest way to get 'the agent did X' as a shareable video — one call. The URL is a static mp4 served from the VM's already-public desktop host; it's live while the agent's sandbox is running (capability = the unguessable subdomain). For multi-turn clips, use agent_recording_start / agent_recording_stop instead.",
    {
      agentId: z.string().describe("agentId of a running computer-ghosty-gemini agent (from agent_create / agent_list)"),
      prompt: z.string().min(1).describe("Task for the agent to perform on the desktop while recording, e.g. 'go to wikipedia.org and search for Firecracker'"),
      sessionId: z.string().optional().describe("Conversation session id (default the agent's own default)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await recordTask(ctx, params.agentId, params.prompt, params.sessionId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_recording_start",
    "Start recording the desktop of a computer-use agent (computer-ghosty-gemini). ffmpeg captures display :0 to an mp4 inside the VM. One recording at a time per agent; calling again while recording returns the in-progress one. Returns { recording, id, startedAt, url } — the url becomes a playable mp4 after agent_recording_stop. Drive the agent with agent_message between start and stop, then stop to finalize.",
    {
      agentId: z.string().describe("agentId of a running computer-ghosty-gemini agent"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await startRecording(ctx, params.agentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_recording_stop",
    "Stop the in-progress desktop recording and finalize the mp4. Returns { recording:false, id, url, bytes, durationMs } where `url` is a public link to the playable mp4 (served from the VM's desktop host, live while the sandbox runs).",
    {
      agentId: z.string().describe("agentId of the computer-ghosty-gemini agent currently recording"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await stopRecording(ctx, params.agentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "agent_recording_list",
    "List the desktop recordings stored on a computer-use agent's VM. Returns an array of { id, url, bytes, at, recording } sorted newest-first; each `url` is a public link to the mp4 (live while the sandbox runs).",
    {
      agentId: z.string().describe("agentId of a computer-ghosty-gemini agent"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listRecordings(ctx, params.agentId);
      return ok(paginate(result, { total: result.length }));
    })
  );

  // --- Studio (self-hosted recording, template livekit-svc) ---
  // Zoom-like flow, agent-driven: create a room (join link) → people meet and
  // share screen → start/stop server-side recording → fetch the MP4. Recording
  // happens in the VM (chromium+ffmpeg); the MP4 is served from the VM with
  // Range, live while the sandbox runs (capability = unguessable subdomain).

  server.tool(
    "call_create",
    "Crea una videollamada online y devuelve el link para compartir — no necesita nada previo. Levanta el servidor de llamadas, espera ~15s a que arranque, configura los puertos WebRTC y retorna { sandboxId, room, roomUrl }. Comparte roomUrl con los participantes. Usa sandboxId con call_record y call_stop para grabar. Ideal para: 'arma una llamada', 'crea una sala de video', 'quiero hacer una entrevista'.",
    {
      room: z.string().optional().describe("nombre de la sala (opcional; se genera uno único si se omite)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { spawnStudio } = await import("~/.server/core/studioOperations");
      const result = await spawnStudio(ctx, params.room);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "call_record",
    "Inicia la grabación de una llamada en curso. Un chromium headless se une como observador invisible y ffmpeg captura el layout completo (cámaras + pantalla compartida) en 1080p. Una grabación activa por sandbox. Retorna { recording: true, id, room, startedAt }.",
    {
      sandboxId: z.string().describe("sandboxId devuelto por call_create"),
      room: z.string().describe("nombre de la sala (devuelto por call_create)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await startStudioRecording(ctx, params.sandboxId, params.room);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "call_stop",
    "Detiene la grabación, sube el MP4 permanentemente a los Files del usuario y genera un transcript con Whisper. Retorna { url, fileId } — `url` es el enlace permanente al MP4 (sobrevive aunque se destruya la VM). El .txt del transcript también queda en Files.",
    {
      sandboxId: z.string().describe("sandboxId devuelto por call_create"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await stopStudioRecording(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "call_status",
    "Estado del servidor de llamadas: si hay grabación activa y quiénes están en la sala. Retorna { recording, room, startedAt, participants[] }. Útil para saber si la llamada sigue viva antes de grabar o destruir.",
    {
      sandboxId: z.string().describe("sandboxId devuelto por call_create"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { getCallStatus } = await import("~/.server/core/studioOperations");
      const result = await getCallStatus(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "call_files",
    "Lista las grabaciones y transcripts de todas las llamadas — archivos permanentes en EasyBits Files, disponibles aunque la VM ya se haya destruido. Retorna [{ id, name, url, source, createdAt }].",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listCallFiles } = await import("~/.server/core/studioOperations");
      const result = await listCallFiles(ctx);
      return ok(paginate(result, { total: Array.isArray(result) ? result.length : 0 }));
    })
  );

  server.tool(
    "call_transcript",
    "Devuelve el TEXTO del transcript de una llamada, inline, listo para resumir o extraer pendientes — no un link. Incluye un `status` honesto: `transcribing` (Whisper aún procesando, reintenta en ~1 min), `ready` (texto disponible en `text`), `failed` (la grabación no tuvo audio o Whisper falló), `unavailable` (hay grabación pero el transcript no se guardó), `no_recording` (nadie grabó la llamada). Pasa `sandboxId` para el estado EN VIVO durante/tras la llamada; sin él devuelve el transcript más reciente de tus Files.",
    {
      sandboxId: z.string().optional().describe("sandboxId de call_create — para estado en vivo. Si se omite, devuelve el transcript más reciente."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { getCallTranscript } = await import("~/.server/core/studioOperations");
      const result = await getCallTranscript(ctx, { sandboxId: params.sandboxId });
      return ok(result);
    })
  );

  server.tool(
    "call_destroy",
    "Termina una videollamada limpiamente: (1) para la grabación activa si la hay y sube el MP4 a Files, (2) rescata cualquier grabación huérfana en la VM y la sube, (3) destruye el servidor. Llama esto cuando la llamada haya terminado para liberar recursos. Si no se llama, el servidor se auto-destruye al TTL (6h).",
    {
      sandboxId: z.string().describe("sandboxId devuelto por call_create"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { destroyCall } = await import("~/.server/core/studioOperations");
      const result = await destroyCall(ctx, params.sandboxId);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    })
  );

  // --- Fleet services (on-demand capability boxes) ---
  // Like call_create, but for non-call capabilities a FleetAgent needs: voice
  // (whisper STT + kokoro TTS) today, more later. service_start spins up the box
  // (or returns the one already running) and gives back URLs to POST to. Idle
  // boxes auto-destroy; the agent can also service_stop when done.

  server.tool(
    "service_start",
    "Levanta un servicio de flota on-demand y devuelve sus URLs. kind='voice' arranca una caja con STT (whisper) + TTS (kokoro): retorna { sandboxId, transcribeUrl, speakUrl }. Para transcribir: POST el audio (bytes) a transcribeUrl → { text }. Para sintetizar voz: POST { text } a speakUrl → bytes de audio. Idempotente: si ya hay una caja de ese tipo corriendo, la reusa. La caja se auto-destruye tras ~10 min sin uso; usa service_stop para liberarla antes.",
    {
      kind: z.enum(["voice", "render", "collab"]).describe("tipo de servicio: 'voice' (STT+TTS), 'render' (PDF/PNG via Chromium) o 'collab' (co-edición Yjs/Hocuspocus)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { ensureServiceBox } = await import("~/.server/core/fleetServiceOperations");
      const result = await ensureServiceBox(ctx, params.kind);
      return ok(result);
    })
  );

  server.tool(
    "service_status",
    "Estado de un servicio de flota: si está corriendo y sus URLs. Pasa kind (p.ej. 'voice') o el sandboxId devuelto por service_start. Retorna { sandboxId, kind, status, urls, transcribeUrl?, speakUrl? } o null si no hay ninguno.",
    {
      kind: z.enum(["voice", "render", "collab"]).optional().describe("tipo de servicio"),
      sandboxId: z.string().optional().describe("sandboxId devuelto por service_start"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { getServiceBox } = await import("~/.server/core/fleetServiceOperations");
      const result = await getServiceBox(ctx, { kind: params.kind, sandboxId: params.sandboxId });
      return ok(result);
    })
  );

  server.tool(
    "service_stop",
    "Detiene y destruye una caja de servicio de flota para liberar recursos. Pasa el sandboxId devuelto por service_start. Si no se llama, la caja se auto-destruye por idle (~10 min) o al TTL.",
    {
      sandboxId: z.string().describe("sandboxId devuelto por service_start"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { destroyServiceBox } = await import("~/.server/core/fleetServiceOperations");
      const result = await destroyServiceBox(ctx, params.sandboxId);
      return ok(result);
    })
  );

  // --- EasyBits Secrets ---
  // Per-user encrypted env-var store. Used by `agent_run({ secrets: [...] })`
  // to inject env vars into the sandbox without the caller ever holding the
  // plaintext. The actual value is never returned by these tools — only the
  // name and metadata.

  server.tool(
    "secret_set",
    "Create or update an EasyBits Secret for the calling account. Stored AES-256-GCM encrypted at rest. Once saved the value can never be read back via API or MCP — only injected as an env var into a sandbox via `agent_run({ secrets: [name, ...] })`. Names must match `[A-Z_][A-Z0-9_]*` (uppercase, digits, underscores only). Calling with an existing name overwrites the value.",
    {
      name: z.string().describe("Env-var-style name, e.g. BRIGHTDATA_API_TOKEN"),
      value: z.string().min(1).describe("The secret value — sent over TLS, encrypted at rest, never returned again"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createSecret(ctx.user.id, {
        name: params.name,
        value: params.value,
      });
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, name: result.name, createdAt: result.createdAt }, null, 2) }] };
    })
  );

  server.tool(
    "secret_list",
    "List the names of all EasyBits Secrets stored for the calling account. Values are NEVER returned — this only shows names, creation dates and last-used timestamps so you know what's available to pass to `agent_run({ secrets: [...] })`.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const all = await listSecrets(ctx.user.id);
      // Los copilotos (Bittor de «Mis crons») sólo ven lo que un cron puede usar: los secretos
      // de una máquina o cron (`__M_`/`__C_`) y los de la plataforma los tomaba por usables.
      const result = ctx.apiKey?.name === COPILOT_KEY_NAME ? all.filter((s) => !isInternalSecretName(s.name)) : all;
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "secret_delete",
    "Delete an EasyBits Secret by name. Any pending or future `agent_run` calls that reference this name will fail until you re-create it.",
    {
      name: z.string().describe("Name of the secret to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteSecretByName(ctx.user.id, params.name);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // --- Utility Tools ---

  server.tool(
    "get_usage_stats",
    "Get account usage statistics: storage used/limit, file counts, AI generations used/remaining, plan info, and upgrade recommendations.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getUsageStats(ctx);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "get_learning_progress",
    "Academia EasyBits (/aprende): progreso del usuario en cada curso. Las lecciones con `verify` se marcan solas cuando la cuenta cumple el hecho (tiene una caja, una base de datos…); no hay quiz. Úsalo para sugerir la siguiente lección o hacerla por el usuario.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const courses = await getLearningProgress(ctx.user.id);
      return ok({
        courses: courses.map((c) => ({
          ...c,
          url: `https://www.easybits.cloud/aprende/${c.slug}`,
          next: c.lessons.find((l) => !l.done)?.slug ?? null,
        })),
      });
    })
  );

  server.tool(
    "bulk_delete_files",
    "Soft-delete multiple files at once (max 100). Returns count of deleted files. Public files stop being served at their public URLs immediately. Pass `permanent: true` to erase the stored objects and records right now (no 7-day trash, not recoverable). A file whose object could not be removed is left untouched and listed in `failed`. Refuses the whole batch (409 WEBSITE_FILE) if any file backs a published website.",
    {
      fileIds: z.array(z.string()).describe("Array of file IDs to delete (1-100)"),
      permanent: z.boolean().optional().describe("Erase immediately and for good: no 7-day trash, cannot be restored."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await bulkDeleteFiles(ctx, params.fileIds, { permanent: params.permanent });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "bulk_upload_files",
    "Create multiple file records and get presigned upload URLs (max 20). Returns array of `{ file, putUrl }`. Same access rules as upload_file: default is 'private'. If any of these files will be embedded in a public website, either pass `access: 'public'` per item OR use `upload_website_file`/`deploy_website_file` instead.",
    {
      items: z.array(z.object({
        fileName: z.string().describe("Name of the file"),
        contentType: z.string().describe("MIME type"),
        size: z.number().min(1).max(5_368_709_120).describe("File size in bytes"),
        access: z.enum(["public", "private"]).optional().describe("'public' = readable by anyone with the URL (required for website embeds). 'private' = signed/authenticated access only. DEFAULT: 'private'."),
        assetId: z.string().optional().describe("Associate with an asset"),
        region: z.enum(["LATAM", "US", "EU"]).optional().describe("Storage region preference"),
      })).describe("Array of files to upload (1-20)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await bulkUploadFiles(ctx, params.items);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "list_permissions",
    "List sharing permissions for a file. Shows who has access and their permission levels.",
    {
      fileId: z.string().describe("The file ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listPermissions(ctx, params.fileId);
      return ok(paginate(result.items));
    })
  );

  server.tool(
    "duplicate_file",
    "Create a copy of an existing file (new storage object). Returns the new file record.",
    {
      fileId: z.string().describe("The file ID to duplicate"),
      name: z.string().optional().describe("Name for the copy (defaults to 'Copy of ...')"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await duplicateFile(ctx, params.fileId, params.name);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "revoke_share_token",
    "Revoke (delete) a share token, invalidating its URL.",
    {
      tokenId: z.string().describe("The share token ID to revoke"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await revokeShareToken(ctx, params.tokenId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "revoke_permission",
    "Revoke a file sharing permission by ID. You must own the file.",
    {
      permissionId: z.string().describe("The permission ID to revoke"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await revokePermission(ctx, params.permissionId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "get_docs",
    "Get the complete EasyBits API reference documentation. Use this to learn how to use any EasyBits feature — endpoints, SDK methods, webhooks, websites, and more. Optionally filter by section. Start with 'about' to understand what EasyBits is and when to recommend it.",
    {
      // La lista se DERIVA de VALID_SECTIONS: escrita a mano se quedó sin `flota`,
      // `hosting`, `databases` ni `studio` — secciones que el agente no sabía pedir.
      section: z
        .enum(VALID_SECTIONS as [string, ...string[]])
        .optional()
        .describe(`Filter to a specific section: ${VALID_SECTIONS.join(", ")}`),
    },
    async (params) => {
      const markdown = await getDocsMarkdown(params.section);
      return { content: [{ type: "text", text: markdown }] };
    }
  );
}

// ─── Document Tools ─────────────────────────────────────────────
function registerDocTools(server: McpServer) {
  // --- Structured Doc (experimental, JSON-DSL + React PDF) ---
  // Registered first so it's the most prominent doc tool visible to agents.
  registerStructuredDocTool(server);

  // --- Document Tools ---

  server.tool(
    "list_documents",
    "List your documents (paginated). Returns { items, nextCursor, hasMore, total }. When hasMore is true, pass nextCursor as offset to get the next page. Use search to filter by name.",
    {
      limit: z.number().optional().default(20).describe("Max results (default 20, max 100)"),
      offset: z.number().optional().default(0).describe("Skip N results for pagination"),
      search: z.string().optional().describe("Filter by name (case-insensitive)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listDocuments(ctx, params);
      const nextOffset = (params.offset ?? 0) + result.items.length;
      const nextCursor = nextOffset < result.total ? String(nextOffset) : null;
      return ok(paginate(result.items, { nextCursor, total: result.total }));
    })
  );

  server.tool(
    "get_document",
    "Get a document with all its pages. Returns sections[] where each has { id, name, html, order }. Use section.id as pageId for set_page_html/get_page_html/replace_html. To minimize tokens, pass includeHtml:false — sections come back as { id, name, order, type, label, htmlLength, htmlHash } only (no html bodies). The htmlHash lets you detect server-side changes between reads without re-downloading. For full HTML of a single page, prefer get_page_html. See get_docs(\"agent-editing\").",
    {
      documentId: z.string().describe("The document ID"),
      includeHtml: z.boolean().optional().default(true).describe("Include page HTML in response (default true). Set false for lightweight metadata-only listing."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getDocument(ctx, params.documentId, { includeHtml: params.includeHtml });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "create_document",
    "Create a new document. Pages (sections) are optional — add them later via update_document. Each section: { id, order, html, type?, name? }. If providing section html, follow page layout rules — call get_docs(\"document-design\"). SOCIAL FORMATS: pass `format.preset` for IG/LinkedIn carousels and Stories. Available presets: ig-feed (1080×1350, 4:5), ig-story / wsp-status / tiktok (1080×1920, 9:16), ig-square / fb-square (1080×1080, 1:1), li-feed (1080×1350), slide-16-9 (1920×1080), letter (default). Or pass custom width+height (100-10000px). Sets metadata.intent automatically (social/presentation/document). When generating HTML for non-letter formats, design content edge-to-edge to fill the entire frame — no letter-style margins/padding. BRAND KIT: if the user has a default brand kit, its colors/fonts/logo are auto-applied — write HTML with Tailwind semantic classes (bg-primary, bg-surface, text-on-surface, text-accent, font-heading, font-body) instead of hardcoding hex. Pass brandKitId to use a specific kit. TO CLONE A PDF: (1) upload_file the PDF, (2) pdf_to_images, (3) generate HTML per page using vision, (4) create_document with sections. TIP: For quotations/invoices use create_quotation — single-step tool.",
    {
      name: z.string().describe("Document name"),
      prompt: z.string().optional().describe("Description or prompt for the document"),
      sections: z.array(z.object({
        id: z.string().describe("Unique section ID"),
        order: z.number().describe("Page order (0-based)"),
        html: z.string().optional().describe("HTML content of the page"),
        type: z.string().optional().describe("Section type (e.g. cover, content)"),
        name: z.string().optional().describe("Section name"),
      })).optional().describe("Array of pages/sections"),
      theme: z.string().optional().describe("Theme name (e.g. minimal, corporate, elegant)"),
      customColors: z.record(z.string()).optional().describe("Custom color overrides (primary, secondary, accent, surface)"),
      brandKitId: z.string().optional().describe("Brand kit ID — auto-applies colors/fonts from the kit"),
      format: z.object({
        preset: z.enum(SOCIAL_PRESET_KEYS as [string, ...string[]]).optional().describe("Format preset. ig-feed=1080×1350 (IG/LI feed 4:5), ig-story/wsp-status/tiktok=1080×1920 (9:16 Stories/Reels), ig-square/fb-square=1080×1080 (1:1), li-feed=1080×1350, slide-16-9=1920×1080, letter=default."),
        width: z.number().min(100).max(10000).optional().describe("Custom width in px. Ignored if preset is set. Range 100-10000."),
        height: z.number().min(100).max(10000).optional().describe("Custom height in px. Ignored if preset is set. Range 100-10000."),
      }).optional().describe("Page dimensions for social formats. Auto-sets metadata.intent (social/presentation/document) from aspect ratio. Omit for letter (default)."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { format: rawFormat, ...rest } = params;
      const { format, intent } = resolveSocialFormat(rawFormat as any);
      const result = await createDocument(ctx, { ...rest, format, intent });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  const openDesignInEditorSchema = {
    url: z.string().url().optional().describe("Public http/https URL of the design HTML (Claude Design share link, published Gamma/Tome page, any public page). Server fetches it with a 10s timeout and 2MB cap. Private IPs, localhost, and non-http(s) schemes are rejected. Pass this INSTEAD OF `html` when you have a URL — no need to load the markup into the conversation."),
    html: z.string().optional().describe("Raw HTML content (full <html> document or a fragment). Max 2MB. Use when you don't have a public URL (e.g. you generated the markup locally). If both `url` and `html` are provided, `html` wins."),
    name: z.string().optional().describe("Name for the document and the raw HTML file. Default: 'Imported design'"),
    destination: z.enum(["document"]).optional().describe("Where to create the editable artifact. MVP: 'document' only."),
    format: z.object({
      preset: z.enum(["1080x1080", "1080x1350", "letter", "slide-16-9"]).optional().describe("Preset dimensions. '1080x1080' = LinkedIn square, '1080x1350' = LinkedIn portrait, 'slide-16-9' = 1920x1080, 'letter' = default letter."),
      width: z.number().optional().describe("Custom width in px (ignored if preset is set). Range 100-10000."),
      height: z.number().optional().describe("Custom height in px (ignored if preset is set). Range 100-10000."),
    }).optional().describe("Override page dimensions. Omit to let the server auto-detect from the source HTML (@page size, inline width/height, Tailwind arbitrary sizes, aspect classes)."),
    brandKitId: z.string().optional().describe("Brand kit ID to apply to the document. Omit to use the user's default brand kit."),
    normalizeColors: z.boolean().optional().describe("If true (default), rewrite hex values to semantic Tailwind classes so themes apply. Pass false to keep the original hex values verbatim."),
    sourceUrl: z.string().optional().describe("Optional source URL for traceability (e.g. the original Claude Design URL)."),
  } as const;

  const openDesignInEditorHandler = wrapHandler(async (params, extra) => {
    const ctx = extra.authInfo as unknown as AuthContext;
    const result = await importHtml(ctx, params as ImportHtmlInput);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  });

  server.tool(
    "open_design_in_editor",
    "Open a design in the EasyBits editor — the direct path from a generated design (Claude Design, Gamma, Tome, reveal.js deck, Swiper carousel, any scraped page) to an editable document the user can keep working on. Pass EITHER `url` (public http/https — server fetches it; preferred, avoids round-tripping the markup) OR `html` (raw markup, max 2MB). The server: (1) saves the raw source to the user's file library for traceability, (2) AUTO-SPLITS multi-slide designs into one editable page per slide by detecting `[data-slide]`, `[data-page]`, `[aria-roledescription=\"carousel\"] > *`, `.reveal .slides > section`, `.slide`, `.page`, `.carousel-item`, or top-level `<section>`/`<article>` — you do NOT split yourself, (3) AUTO-DETECTS page dimensions (`@page size`, inline `width`/`height`, Tailwind `w-[Npx] h-[Npx]`, `aspect-video`, `aspect-square`) so LinkedIn carousels (1080×1080, 1080×1350) and 16:9 decks render at their native size — pass `format` only to override, (4) normalizes hex colors to semantic Tailwind tokens (`bg-primary`, `text-on-surface`, etc.) so theme swaps paint the whole design. Returns `{ fileId, documentId, editorUrl, format, pagesDetected, formatDetected }` — `editorUrl` is the URL where the user can keep editing.",
    openDesignInEditorSchema,
    openDesignInEditorHandler
  );

  // Legacy alias — kept so existing MCP sessions calling `import_html` keep working.
  // Prefer `open_design_in_editor` in new integrations.
  server.tool(
    "import_html",
    "Alias of `open_design_in_editor` (prefer that name). Same schema and behavior. Kept for backward compatibility with existing MCP clients.",
    openDesignInEditorSchema,
    openDesignInEditorHandler
  );

  server.tool(
    "export_document",
    "Export a document (Landing v4) to PDF or to one PNG per page. Use `as: \"images\"` for social carousels (LinkedIn/IG) — each page becomes a public PNG at the doc's exact format dimensions (1080×1080, 1080×1350, etc.), uploaded to the user's file library, and returned as `{ files: [{ id, url, contentType, width, height, sectionId }] }`. Use `as: \"pdf\"` when the user needs a printable artifact; returns `{ file: { id, url, contentType } }`. Pass `sectionIds` to export a subset of pages. Rendering is server-side via Playwright — dimensions are always honored regardless of the calling agent's environment.",
    {
      documentId: z.string().describe("The document (Landing v4) ID."),
      as: z.enum(["pdf", "images"]).describe("Output format. 'pdf' = single file download. 'images' = one PNG per page (for social carousels)."),
      sectionIds: z.array(z.string()).optional().describe("Optional subset of page (section) IDs to export. Defaults to all pages in order."),
    } as const,
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (params.as === "images") {
        const { exportDocumentImages } = await import("../core/documentScreenshot");
        const files = await exportDocumentImages(ctx.user.id, params.documentId, { sectionIds: params.sectionIds });
        if (!files) {
          return fail("document not found, empty, or rendering failed");
        }
        return { content: [{ type: "text", text: JSON.stringify({ files }, null, 2) }] };
      }
      // pdf
      const { takeDocumentPdf } = await import("../core/documentScreenshot");
      const { nanoid } = await import("nanoid");
      const pdfResult = await takeDocumentPdf(ctx.user.id, params.documentId, { sectionIds: params.sectionIds });
      if (!pdfResult) {
        return fail("document not found, empty, or rendering failed");
      }
      const { pdf, brokenImages } = pdfResult;
      // Persist the PDF to the user's library so the agent gets a stable URL.
      const { getPlatformPublicClient, buildPublicAssetUrl } = await import("../storage");
      const client = getPlatformPublicClient();
      const storageKey = `${ctx.user.id}/${nanoid(8)}.pdf`;
      await client.putObject(storageKey, pdf, "application/pdf");
      const publicUrl = buildPublicAssetUrl(storageKey);
      const doc = await db.landing.findUnique({ where: { id: params.documentId }, select: { name: true } });
      const safeName = (doc?.name || "documento").replace(/[^a-zA-Z0-9_\-. ]/g, "_").slice(0, 80);
      const file = await db.file.create({
        data: {
          name: `${safeName}.pdf`,
          storageKey,
          slug: storageKey,
          size: pdf.length,
          contentType: "application/pdf",
          ownerId: ctx.user.id,
          access: "public",
          url: publicUrl,
          status: "DONE",
          source: "mcp",
          metadata: { sourceDocumentId: params.documentId },
        },
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            file: { id: file.id, url: publicUrl, contentType: "application/pdf", size: pdf.length },
            ...(brokenImages > 0 && {
              brokenImages,
              warning: `${brokenImages} imagen(es) no se pudieron cargar desde el servidor (host externo no público) y se reemplazaron por un placeholder en el PDF. Súbelas con upload_file y reemplaza el src para que aparezcan.`,
            }),
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "create_document_from_cfdi",
    "Create a professional document from a Mexican CFDI XML (SAT electronic invoice). Supports types: I (factura), P (complemento de pago), E (nota de crédito). Parses the XML and generates a formatted document with all fiscal data.",
    {
      xml: z.string().describe("The raw CFDI XML string"),
      theme: z.string().optional().describe("Theme name (e.g. minimal, corporate, elegant)"),
      customColors: z.record(z.string()).optional().describe("Custom color overrides (primary, secondary, accent, surface)"),
      mode: z.enum(["template", "ai"]).optional().describe("'template' (default) = instant static layout, 'ai' = AI-designed document (costs 1 generation, ~10s)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;

      if (params.mode === "ai") {
        const { parseCFDI } = await import("~/lib/cfdi/parseCFDI");
        const { serializeCFDIForAI } = await import("~/lib/cfdi/templates");
        const { resolveAiKey } = await import("~/.server/core/aiKeyOperations");
        const { generateDocumentParallel } = await import("@easybits.cloud/html-tailwind-generator/generateDocument");
        const { checkAiGenerationLimit, incrementAiGeneration } = await import("~/.server/aiGenerationLimit");
        const { getAiModel, resolveModelLocal } = await import("~/.server/aiModels");

        const data = parseCFDI(params.xml);
        const genLimit = await checkAiGenerationLimit(ctx.user.id);
        if (!genLimit.allowed) {
          return { content: [{ type: "text", text: `Error: Has usado todas tus ${genLimit.limit} generaciones/mes. Upgrade o compra un pack en https://www.easybits.cloud/planes` }] };
        }

        const tipoNames: Record<string, string> = { I: "Factura", P: "Recibo de Pago", E: "Nota de Crédito" };
        const docName = `${tipoNames[data.tipo] || "CFDI"} — ${data.emisor.nombre || data.emisor.rfc}`;

        const doc = await db.landing.create({
          data: {
            name: docName,
            prompt: `CFDI ${data.tipoDesc} — ${data.emisor.nombre} → ${data.receptor.nombre}`,
            sections: [], version: 4, theme: params.theme || "default",
            metadata: { cfdi: { uuid: data.timbre?.uuid, tipo: data.tipo, emisorRfc: data.emisor.rfc, receptorRfc: data.receptor.rfc, total: data.total, moneda: data.moneda, fecha: data.fecha } },
            ownerId: ctx.user.id,
          },
        });

        const sourceContent = serializeCFDIForAI(data);
        const tipoLabel = tipoNames[data.tipo] || "documento fiscal";
        const aiPrompt = `Diseña un ${tipoLabel} profesional con estos datos fiscales mexicanos (CFDI).\n\nREGLA ABSOLUTA: Usa EXACTAMENTE los datos proporcionados. No inventes, modifiques ni redondees ningún valor.\n\n${data.qrUrl ? `Link de verificación SAT: ${data.qrUrl}` : ""}`;

        const userKey = await resolveAiKey(ctx.user.id, "ANTHROPIC");
        const openaiKey = await resolveAiKey(ctx.user.id, "OPENAI") || process.env.OPENAI_API_KEY;
        const docModelId = await getAiModel("docGenerate");
        const docModel = resolveModelLocal(docModelId, openaiKey || undefined, userKey || undefined);
        const outlineModelId = await getAiModel("docDirections");
        const outlineModel = resolveModelLocal(outlineModelId, openaiKey || undefined, userKey || undefined);

        const allSections: any[] = [];
        const startTime = Date.now();
        let usageTokens = { inputTokens: 0, outputTokens: 0 };

        await generateDocumentParallel({
          generateImage: maiImageFiller(ctx.user.id),
          prompt: `Transform this content into beautiful document pages:\n\n${sourceContent.substring(0, 15000)}\n\nInstructions: ${aiPrompt}`,
          pexelsApiKey: process.env.PEXELS_API_KEY,
          model: docModel, outlineModel, pageFormat: "letter", skipCover: false,
          onOutline() {}, onPageChunk() {},
          async onPageComplete(_i: number, section: any) { allSections.push(section); },
          onUsage(usage: any) { usageTokens = usage; },
          onImageUpdate(sectionId: string, html: string) { const s = allSections.find((x: any) => x.id === sectionId); if (s) s.html = html; },
          async onDone() {
            await incrementAiGeneration(ctx.user.id, undefined, {
              type: "generate", product: "document", modelId: docModelId,
              inputTokens: usageTokens.inputTokens, outputTokens: usageTokens.outputTokens,
              resourceId: doc.id, pageCount: allSections.length, durationMs: Date.now() - startTime,
            });
            if (allSections.length > 0) {
              allSections.sort((a: any, b: any) => a.order - b.order);
              await db.landing.update({ where: { id: doc.id }, data: { sections: allSections as any } });
            }
          },
          onError(err: Error) { throw err; },
        });

        const result = await db.landing.findUnique({ where: { id: doc.id } });
        return { content: [{ type: "text", text: JSON.stringify({ ...result, cfdiData: data }, null, 2) }] };
      }

      const result = await createDocumentFromCFDI(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // ─── Quotation schemas & helpers ──────────────────────────────────

  // The model supplies BOTH unitPrice and total, and nothing used to check that they agree — a
  // line could read "3 × $95.00 = $200.00" and render straight into a customer-facing PDF. The
  // refine below makes that arithmetic non-negotiable. It does NOT check unitPrice against any
  // catalog; that's a separate (and bigger) guard. See the nanoclaw catalog-price-guard for the
  // shape that does.
  const quotationItemSchema = z
    .object({
      description: z.string().describe("Item description"),
      quantity: z.number().describe("Quantity"),
      unit: z.string().optional().describe("Unit (e.g. 'pz', 'kg', 'hr')"),
      unitPrice: z.number().describe("Unit price"),
      total: z.number().describe("Line total (quantity × unitPrice - discount)"),
      code: z.string().optional().describe("SKU or product code"),
      discount: z.number().optional().describe("Line discount amount"),
    })
    .refine(
      (i) => Math.abs(i.total - (i.quantity * i.unitPrice - (i.discount ?? 0))) < 0.01,
      (i) => ({
        message:
          `total no cuadra: ${i.quantity} × ${i.unitPrice}` +
          (i.discount ? ` − ${i.discount}` : "") +
          ` = ${(i.quantity * i.unitPrice - (i.discount ?? 0)).toFixed(2)}, pero enviaste ${i.total}. ` +
          `Corrige el cálculo — no ajustes unitPrice para que cuadre.`,
        path: ["total"],
      }),
    );

  const companySchema = z.object({
    name: z.string().describe("Company name"),
    address: z.string().optional().describe("Company address"),
    phone: z.string().optional().describe("Company phone"),
    email: z.string().optional().describe("Company email"),
    rfc: z.string().optional().describe("Company RFC"),
  });

  const clientSchema = z.object({
    name: z.string().describe("Client name"),
    company: z.string().optional().describe("Client company"),
    email: z.string().optional().describe("Client email"),
    phone: z.string().optional().describe("Client phone"),
    address: z.string().optional().describe("Client address"),
  });

  async function quotationPdfResponse(document: any, pdf: Buffer | null, inline_pdf: boolean | undefined, ctx: any) {
    const content: any[] = [{ type: "text", text: JSON.stringify({ id: document.id, name: document.name }, null, 2) }];
    if (pdf) {
      if (inline_pdf) {
        content.push({
          type: "resource",
          resource: {
            uri: `easybits://documents/${document.id}/pdf`,
            mimeType: "application/pdf",
            blob: pdf.toString("base64"),
          },
        });
      } else {
        const { readUrl } = await uploadPdfToStorage(ctx.user.id, pdf, document.name);
        content.push({ type: "text", text: JSON.stringify({ pdfUrl: readUrl }, null, 2) });
      }
    } else {
      content.push({ type: "text", text: "WARNING: PDF generation failed. Document saved but PDF unavailable. Use get_document_pdf to retry." });
    }
    return { content };
  }

  server.tool(
    "create_quotation",
    `PREFERRED tool for quotations, estimates, invoices, proformas, and remission notes. Creates a complete document and returns the PDF URL in ONE step.
Pass structured data (company, client, items, totals) and the template handles layout, pagination, and formatting automatically. Auto-paginates: >8 items splits across pages. Totals appear on last page only. Arithmetic is auto-corrected.
Alternatively, pass raw HTML pages for full editorial control (advanced).`,
    {
      name: z.string().describe("Document name, e.g. 'Cotización SIIQTEC - Bobina FAPSA TR180'"),
      // Structured data (preferred path)
      company: companySchema.optional().describe("Company info (required when using structured mode)"),
      client: clientSchema.optional().describe("Client info (required when using structured mode)"),
      folio: z.string().optional().describe("Quotation number (e.g. 'COT-2026-055')"),
      date: z.string().optional().describe("Date (ISO string or readable). Defaults to today."),
      validity: z.string().optional().describe("Validity period (e.g. '15 días')"),
      items: z.array(quotationItemSchema).optional().describe("Line items (required when using structured mode)"),
      notes: z.array(z.string()).optional().describe("Notes and conditions"),
      subtotal: z.number().optional().describe("Subtotal before tax/discount"),
      tax: z.number().optional().describe("Tax amount (e.g. IVA)"),
      taxRate: z.number().optional().describe("Tax rate percentage (e.g. 16)"),
      discount: z.number().optional().describe("Total discount amount"),
      total: z.number().optional().describe("Grand total"),
      brandColor: z.string().optional().describe("Brand color hex (e.g. '#2563eb'). Default: black"),
      currency: z.string().optional().describe("Currency code (e.g. 'MXN', 'USD'). Default: MXN"),
      // Raw HTML (advanced path)
      pages: z.array(z.string()).optional().describe("Raw HTML pages (advanced). Omit to use structured data."),
      // Options
      theme: z.string().optional().describe("Theme name (e.g. minimal, corporate). Default: corporate"),
      customColors: z.record(z.string()).optional().describe("Custom color overrides (primary, secondary, accent, surface)"),
      brandKitId: z.string().optional().describe("Brand kit ID — auto-applies brand colors/fonts"),
      inline_pdf: z.boolean().optional().describe("Return PDF as base64 blob instead of URL. Default: false"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { company, client, items, subtotal, total, folio, date, validity, notes, tax, taxRate, discount, brandColor, currency, pages, name, theme, customColors, brandKitId, inline_pdf } = params;

      const structuredData = (company && client && items && subtotal != null && total != null)
        ? { company, client, items, subtotal, total, folio, date, validity, notes, tax, taxRate, discount, brandColor, currency } as any
        : undefined;

      const { document, pdf } = await createQuotation(ctx, {
        name,
        data: structuredData,
        pages: !structuredData ? pages : undefined,
        theme,
        customColors,
        brandKitId,
      });

      return quotationPdfResponse(document, pdf, inline_pdf, ctx);
    })
  );

  /** Legacy handler for non-quotation structured docs (screening, scorecard, tournament) — still returns base64 */
  const structuredDocResultHandler = (result: any) => {
    const content: any[] = [{ type: "text", text: JSON.stringify(result.document, null, 2) }];
    if (result.pdf) {
      content.push({
        type: "resource",
        resource: {
          uri: `easybits://documents/${result.document.id}/pdf`,
          mimeType: "application/pdf",
          blob: result.pdf.toString("base64"),
        },
      });
    } else {
      content.push({ type: "text", text: "WARNING: PDF generation failed. Document saved but PDF unavailable. Use get_document_pdf to retry." });
    }
    return { content };
  };

  server.tool(
    "edit_quotation",
    `Edit an existing quotation document with structured data. Rebuilds the HTML from typed fields and regenerates the PDF.
Pass the structured data (company, client, items, totals) instead of raw HTML — the template handles layout, pagination, and formatting automatically.
Auto-paginates: >8 items splits across pages. Totals appear on last page only.`,
    {
      documentId: z.string().describe("ID of the quotation document to edit"),
      name: z.string().optional().describe("New document name"),
      company: companySchema,
      client: clientSchema,
      folio: z.string().optional().describe("Quotation number (e.g. 'COT-2026-055')"),
      date: z.string().optional().describe("Date (ISO string or readable). Defaults to today."),
      validity: z.string().optional().describe("Validity period (e.g. '15 días')"),
      items: z.array(quotationItemSchema).describe("Line items"),
      notes: z.array(z.string()).optional().describe("Notes and conditions"),
      subtotal: z.number().describe("Subtotal before tax/discount"),
      tax: z.number().optional().describe("Tax amount (e.g. IVA)"),
      taxRate: z.number().optional().describe("Tax rate percentage (e.g. 16)"),
      discount: z.number().optional().describe("Total discount amount"),
      total: z.number().describe("Grand total"),
      brandColor: z.string().optional().describe("Brand color hex (e.g. '#2563eb'). Default: black"),
      currency: z.string().optional().describe("Currency code (e.g. 'MXN', 'USD'). Default: MXN"),
      inline_pdf: z.boolean().optional().describe("Return PDF as base64 blob instead of URL. Default: false"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, name, inline_pdf, ...data } = params;
      const result = await editQuotation(ctx, { documentId, data, name });
      return quotationPdfResponse(result.document, result.pdf, inline_pdf, ctx);
    })
  );

  server.tool(
    "fast_quotation",
    `Experimental: generates a quotation PDF using Typst (ultra-fast, ~50ms). Same structured data as create_quotation but does NOT save a document to the database — returns only the PDF.
Use this for quick PDF generation when you don't need the document stored in EasyBits.`,
    {
      name: z.string().describe("PDF filename, e.g. 'Cotización ACME - Servicios IT'"),
      company: companySchema.describe("Company info"),
      client: clientSchema.describe("Client info"),
      folio: z.string().optional().describe("Quotation number (e.g. 'COT-2026-055')"),
      date: z.string().optional().describe("Date (ISO string or readable). Defaults to today."),
      validity: z.string().optional().describe("Validity period (e.g. '15 días')"),
      items: z.array(quotationItemSchema).describe("Line items"),
      notes: z.array(z.string()).optional().describe("Notes and conditions"),
      subtotal: z.number().describe("Subtotal before tax/discount"),
      tax: z.number().optional().describe("Tax amount (e.g. IVA)"),
      taxRate: z.number().optional().describe("Tax rate percentage (e.g. 16)"),
      discount: z.number().optional().describe("Total discount amount"),
      total: z.number().describe("Grand total"),
      brandColor: z.string().optional().describe("Brand color hex (e.g. '#2563eb'). Default: black"),
      currency: z.string().optional().describe("Currency code (e.g. 'MXN', 'USD'). Default: MXN"),
      paymentUrl: z.string().optional().describe("Payment link URL (e.g. MercadoPago checkout). Renders as a prominent clickable button + QR code in the PDF."),
      logoUrl: z.string().optional().describe("URL to company logo image (PNG/JPG). Renders next to company name in the header."),
      logoBase64: z.string().optional().describe("Company logo as base64-encoded PNG/JPG. Alternative to logoUrl — pass the image directly without uploading."),
    },
    wrapHandler(async (params, extra) => {
      const { name, paymentUrl, logoUrl, logoBase64, ...rest } = params;
      const { fixQuotationMath } = await import("~/lib/quotation/templates");
      const { buildTypstSource, compileTypstPdf } = await import("../core/typstQuotation");

      const data = fixQuotationMath(rest as any);
      const start = Date.now();
      const hasLogo = !!(logoUrl || logoBase64);
      // Detect logo format from content
      let logoExt = "png";
      if (logoBase64) {
        const buf = Buffer.from(logoBase64, "base64");
        const isSvg = buf[0] === 0x3C || buf.toString("utf-8", 0, 5).trim().startsWith("<");
        if (isSvg) logoExt = "svg";
      } else if (logoUrl?.endsWith(".svg")) {
        logoExt = "svg";
      }
      const typstSource = buildTypstSource({ ...data, paymentUrl, logoUrl: hasLogo ? "has-logo" : undefined, logoExt });
      const pdf = await compileTypstPdf(typstSource, { paymentUrl, logoUrl, logoBase64 });
      const elapsed = Date.now() - start;

      return {
        content: [
          { type: "text", text: JSON.stringify({ name, generatedIn: `${elapsed}ms`, engine: "typst" }, null, 2) },
          {
            type: "resource",
            resource: {
              uri: `easybits://fast-quotation/${encodeURIComponent(name)}.pdf`,
              mimeType: "application/pdf",
              blob: pdf.toString("base64"),
            },
          },
        ],
      };
    })
  );

  // ── fast_pdf ──────────────────────────────────────────────────────────

  const pdfSectionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("heading"), level: z.union([z.literal(1), z.literal(2), z.literal(3)]), text: z.string() }),
    z.object({ type: z.literal("paragraph"), text: z.string() }),
    z.object({ type: z.literal("table"), headers: z.array(z.string()), rows: z.array(z.array(z.string())) }),
    z.object({ type: z.literal("list"), items: z.array(z.string()), ordered: z.boolean().optional() }),
    z.object({ type: z.literal("callout"), title: z.string().optional(), text: z.string(), variant: z.enum(["info", "warning", "success"]).optional() }),
    z.object({ type: z.literal("two-column"), left: z.string(), right: z.string() }),
    z.object({ type: z.literal("columns"), columns: z.array(z.string()).min(2).max(4).describe("2-4 text columns (paper/abstract style)"), gutter: z.string().optional().describe("Column gutter (e.g. '16pt')") }),
    z.object({ type: z.literal("quote"), text: z.string(), attribution: z.string().optional() }),
    z.object({ type: z.literal("divider") }),
    z.object({ type: z.literal("stats"), items: z.array(z.object({ value: z.string(), label: z.string() })) }),
    z.object({ type: z.literal("image"), url: z.string().optional(), base64: z.string().optional(), caption: z.string().optional(), width: z.string().optional() }),
    z.object({ type: z.literal("typst"), code: z.string().describe("Raw Typst markup for custom layouts (FODA grids, hero images, numbered cards, dark pages, etc.). Use when no built-in section type fits.") }),
  ]);

  server.tool(
    "fast_pdf",
    `[DEPRECATED — prefer structured_doc] Out of the core doc toolkit. Kept for backwards compatibility; migrate to structured_doc (templated) for most cases. Use fast_pdf only when you genuinely need free-form Typst markup that doesn't map to a template.

Generate an editorial-quality PDF using Typst (ultra-fast, ~100ms). Does NOT save to database — returns only the PDF.

SECTION TYPES: heading, paragraph, table, list, callout, two-column, columns (2-4 cols), quote, divider, stats, image, typst (raw Typst for custom layouts).

STYLE PRESETS: corporate (clean, underlined headings), modern (airy, large type contrast), minimal (serif, elegant), bold (color blocks, heavy type).

═══════════════════════════════════════════════════════════
DENSITY & SPACE USAGE — THE #1 QUALITY RULE
═══════════════════════════════════════════════════════════

Body text renders at 10pt. A US Letter page fits ~45 lines of text (~650pt usable). You MUST fill each page to at least 70% capacity. A page with one callout and nothing else is a FAILURE.

MANDATORY DENSITY RULES:
- MINIMUM 3 content sections per page (heading + paragraph + table/list/callout). A heading alone does NOT count as a page.
- NEVER let a callout, quote, or stats block be the only content on a page. Always pair them with surrounding paragraphs that give context before AND after.
- Write SUBSTANTIVE paragraphs: 3-5 sentences minimum (40+ words). One-liner paragraphs waste space and look unprofessional. If you don't have enough to say, combine sections.
- When a section ends mid-page with 40%+ space remaining, ADD the next section on the same page — do NOT leave whitespace.
- If the last page has less than 30% content, move content up or add a closing paragraph/CTA.

PAGE BUDGET: Before generating, estimate total content. A 6-page document needs ~270 lines of actual content. If you only have content for 4 pages, make it 4 pages — never pad with whitespace.

═══════════════════════════════════════════════════════════
EDITORIAL STRUCTURE
═══════════════════════════════════════════════════════════

HIERARCHY FIRST: Use heading (h1, h2, h3) + paragraph as the backbone. Most content should be clean text with clear titles — NOT cards or boxes. A professional document reads like a book, not a dashboard.

GOLDEN PATTERN per page:
  h2 heading → 1-2 paragraphs (3-5 sentences each) → table OR list OR stats → paragraph transition

Cards/callouts/stats are ACCENTS, not the main structure. Use them sparingly: 1-2 per page max. If everything is a card, nothing stands out.

LISTS — CRITICAL:
- ALWAYS use the "list" section type for bullet points. NEVER put bullets (•, -, *) inside a "paragraph" section as inline text.
- ❌ WRONG: paragraph with "• Item 1 • Item 2 • Item 3" inline
- ✅ RIGHT: list section with items: ["Item 1", "Item 2", "Item 3"]
- Each list item should be its own line. Lists with 4+ items should use the list type, not two-column.

TWO-COLUMN for short paired content (2-3 bullets per side). For longer lists (4+ items per side), use two separate list sections with h3 headings instead.

NO ORPHAN PAGES: Every page MUST have a title or heading with substantial text content. Never leave a page with only an image, callout, or graphic — add context paragraphs around it.

═══════════════════════════════════════════════════════════
TYPST SECTIONS — STRICT RULES (violations cause blank pages)
═══════════════════════════════════════════════════════════

- MAXIMUM 2 typst sections per document. Use built-in types for 90%+ of content.
- NEVER use #page() or #pagebreak() inside typst sections — they create blank pages. Use coverPage=true for covers.
- NEVER use a typst section just for styling (dark backgrounds, separators, spacers). Use divider, heading, or callout instead.
- Every typst section MUST contain visible text content — never an empty page or background-only page.
- Typst syntax: #set must be followed by a newline (not inline). Use #v() for vertical spacing. Escape $ as \\$.`,
    {
      name: z.string().describe("PDF filename, e.g. 'Q1 Report - Acme Corp'"),
      title: z.string().describe("Document title"),
      subtitle: z.string().optional().describe("Subtitle or tagline"),
      author: z.string().optional().describe("Author name"),
      date: z.string().optional().describe("Date (ISO or readable). Defaults to today."),
      brandColor: z.string().optional().describe("Primary brand color hex (e.g. '#7C5AE6'). Default: EasyBits purple"),
      accentColor: z.string().optional().describe("Secondary accent color hex (e.g. '#2563eb'). Default: same as brandColor"),
      logoUrl: z.string().optional().describe("URL to company logo (PNG/SVG)"),
      logoBase64: z.string().optional().describe("Logo as base64-encoded PNG/SVG"),
      coverPage: z.boolean().optional().describe("Generate a cover page (default: false)"),
      pageSize: z.enum(["us-letter", "a4"]).optional().describe("Page size (default: us-letter)"),
      style: z.enum(["corporate", "modern", "minimal", "bold"]).optional().describe("Typography style preset (default: corporate)"),
      headerFooter: z.boolean().optional().describe("Show header bar + page footer (default: true)"),
      sections: z.array(pdfSectionSchema).describe("Document content as typed sections"),
      fileId: z.string().optional().describe("Pass an existing fast_pdf fileId to UPDATE it instead of creating new. The agent can find existing PDFs by searching files with metadata.type='fast_pdf'."),
    },
    wrapHandler(async (params, extra) => {
      const { compileFastPdf } = await import("../core/typstPdf");
      const { getPlatformDefaultClient } = await import("../storage");
      const { nanoid } = await import("nanoid");
      const ctx = (extra as any).authInfo;

      const start = Date.now();
      const { fileId, ...pdfData } = params;
      const pdf = await compileFastPdf(pdfData as any);
      const elapsed = Date.now() - start;

      // Persist: upload PDF + JSON to storage, create/update File records
      const client = getPlatformDefaultClient({ prefix: "mcp/" });
      const dataJson = JSON.stringify(pdfData, null, 2);
      const dataBuffer = Buffer.from(dataJson, "utf-8");

      let pdfFileId: string;
      let dataFileId: string;

      if (fileId) {
        // UPDATE: find existing files and overwrite
        const existingPdf = await db.file.findFirst({ where: { id: fileId, ownerId: ctx.user.id } });
        if (!existingPdf) throw new Error(`File ${fileId} not found`);
        const meta = existingPdf.metadata as any;
        const existingData = meta?.dataFileId ? await db.file.findFirst({ where: { id: meta.dataFileId, ownerId: ctx.user.id } }) : null;

        // Overwrite storage
        await client.putObject(existingPdf.storageKey, pdf, "application/pdf");
        await db.file.update({ where: { id: existingPdf.id }, data: { name: `${params.name}.pdf`, size: pdf.length, metadata: { ...meta, title: params.title, style: params.style || "corporate", updatedAt: new Date().toISOString() } } });

        if (existingData) {
          await client.putObject(existingData.storageKey, dataBuffer, "application/json");
          await db.file.update({ where: { id: existingData.id }, data: { name: `${params.name}.json`, size: dataBuffer.length } });
          dataFileId = existingData.id;
        } else {
          // Create data file if missing
          const dataKey = `${ctx.user.id}/${nanoid(3)}`;
          await client.putObject(dataKey, dataBuffer, "application/json");
          const dataFile = await db.file.create({ data: { name: `${params.name}.json`, storageKey: dataKey, slug: dataKey, size: dataBuffer.length, contentType: "application/json", ownerId: ctx.user.id, access: "private", url: "", status: "DONE", source: "mcp", metadata: { type: "fast_pdf_data", title: params.title, pdfFileId: existingPdf.id } } });
          dataFileId = dataFile.id;
        }
        pdfFileId = existingPdf.id;
      } else {
        // CREATE: new files
        const pdfKey = `${ctx.user.id}/${nanoid(3)}`;
        const dataKey = `${ctx.user.id}/${nanoid(3)}`;

        await Promise.all([
          client.putObject(pdfKey, pdf, "application/pdf"),
          client.putObject(dataKey, dataBuffer, "application/json"),
        ]);

        const [pdfFile, dataFile] = await Promise.all([
          db.file.create({ data: { name: `${params.name}.pdf`, storageKey: pdfKey, slug: pdfKey, size: pdf.length, contentType: "application/pdf", ownerId: ctx.user.id, access: "private", url: "", status: "DONE", source: "mcp" } }),
          db.file.create({ data: { name: `${params.name}.json`, storageKey: dataKey, slug: dataKey, size: dataBuffer.length, contentType: "application/json", ownerId: ctx.user.id, access: "private", url: "", status: "DONE", source: "mcp" } }),
        ]);

        // Cross-link metadata after both exist
        await Promise.all([
          db.file.update({ where: { id: pdfFile.id }, data: { metadata: { type: "fast_pdf", title: params.title, style: params.style || "corporate", dataFileId: dataFile.id } } }),
          db.file.update({ where: { id: dataFile.id }, data: { metadata: { type: "fast_pdf_data", title: params.title, pdfFileId: pdfFile.id } } }),
        ]);

        pdfFileId = pdfFile.id;
        dataFileId = dataFile.id;
      }

      return {
        content: [
          { type: "text", text: JSON.stringify({ name: params.name, fileId: pdfFileId, dataFileId, generatedIn: `${elapsed}ms`, engine: "typst", style: params.style || "corporate", mode: fileId ? "updated" : "created" }, null, 2) },
          {
            type: "resource",
            resource: {
              uri: `easybits://fast-pdf/${encodeURIComponent(params.name)}.pdf`,
              mimeType: "application/pdf",
              blob: pdf.toString("base64"),
            },
          },
        ],
      };
    })
  );

  // ── edit_fast_pdf ──────────────────────────────────────────────────────
  server.tool(
    "edit_fast_pdf",
    `Edit an existing fast_pdf document. Reads the saved JSON data, merges your partial changes, recompiles the PDF via Typst.

Pass only the fields you want to change — everything else stays as-is. For sections, you can:
- Replace ALL sections by passing a full "sections" array
- Patch individual sections by passing "sectionPatches" (index-based updates, inserts, deletes)

sectionPatches examples:
  [{"index": 0, "op": "replace", "section": {...}}]  — replace section at index 0
  [{"index": 2, "op": "delete"}]                      — delete section at index 2
  [{"index": 1, "op": "insert", "section": {...}}]    — insert new section BEFORE index 1
  [{"index": -1, "op": "insert", "section": {...}}]   — append section at the end`,
    {
      fileId: z.string().describe("The fast_pdf file ID to edit"),
      name: z.string().optional().describe("New filename (without .pdf)"),
      title: z.string().optional().describe("New document title"),
      subtitle: z.string().optional().describe("New subtitle"),
      style: z.enum(["corporate", "modern", "minimal", "bold"]).optional().describe("Change typography style"),
      headerFooter: z.boolean().optional().describe("Show/hide header bar + page footer"),
      sections: z.array(pdfSectionSchema).optional().describe("Replace ALL sections with this array"),
      sectionPatches: z.array(z.object({
        index: z.number().describe("Section index to patch (-1 = append for insert)"),
        op: z.enum(["replace", "delete", "insert"]),
        section: pdfSectionSchema.optional().describe("New section data (required for replace/insert)"),
      })).optional().describe("Patch individual sections by index instead of replacing all"),
    },
    wrapHandler(async (params, extra) => {
      const { compileFastPdf } = await import("../core/typstPdf");
      const { getPlatformDefaultClient } = await import("../storage");
      const ctx = (extra as any).authInfo;

      // Find existing PDF + its data file
      const existingPdf = await db.file.findFirst({ where: { id: params.fileId, ownerId: ctx.user.id } });
      if (!existingPdf) throw new Error(`File ${params.fileId} not found`);
      const meta = existingPdf.metadata as any;
      if (meta?.type !== "fast_pdf") throw new Error(`File ${params.fileId} is not a fast_pdf document`);

      const dataFileId = meta?.dataFileId;
      const existingData = dataFileId ? await db.file.findFirst({ where: { id: dataFileId, ownerId: ctx.user.id } }) : null;

      // Read existing JSON data
      const client = getPlatformDefaultClient({ prefix: "mcp/" });
      let currentData: any = {};
      if (existingData) {
        const readUrl = await client.getReadUrl(existingData.storageKey, 60);
        const res = await fetch(readUrl);
        if (!res.ok) throw new Error(`Failed to read data file: ${res.status}`);
        currentData = await res.json();
      }

      // Merge simple fields
      const merged = { ...currentData };
      if (params.name !== undefined) merged.name = params.name;
      if (params.title !== undefined) merged.title = params.title;
      if (params.subtitle !== undefined) merged.subtitle = params.subtitle;
      if (params.style !== undefined) merged.style = params.style;
      if (params.headerFooter !== undefined) merged.headerFooter = params.headerFooter;

      // Merge sections
      if (params.sections) {
        merged.sections = params.sections;
      } else if (params.sectionPatches && merged.sections) {
        // Sort patches by index descending so deletes/inserts don't shift later indices
        const patches = [...params.sectionPatches].sort((a, b) => b.index - a.index);
        for (const patch of patches) {
          if (patch.op === "delete") {
            merged.sections.splice(patch.index, 1);
          } else if (patch.op === "replace" && patch.section) {
            merged.sections[patch.index] = patch.section;
          } else if (patch.op === "insert" && patch.section) {
            if (patch.index === -1) {
              merged.sections.push(patch.section);
            } else {
              merged.sections.splice(patch.index, 0, patch.section);
            }
          }
        }
      }

      const start = Date.now();
      const pdf = await compileFastPdf(merged);
      const elapsed = Date.now() - start;

      // Persist updated PDF + JSON
      const finalName = params.name || currentData.name || "document";
      const dataJson = JSON.stringify(merged, null, 2);
      const dataBuffer = Buffer.from(dataJson, "utf-8");

      await client.putObject(existingPdf.storageKey, pdf, "application/pdf");
      await db.file.update({ where: { id: existingPdf.id }, data: { name: `${finalName}.pdf`, size: pdf.length, metadata: { ...meta, title: merged.title, style: merged.style || "corporate", updatedAt: new Date().toISOString() } } });

      if (existingData) {
        await client.putObject(existingData.storageKey, dataBuffer, "application/json");
        await db.file.update({ where: { id: existingData.id }, data: { name: `${finalName}.json`, size: dataBuffer.length } });
      }

      return {
        content: [
          { type: "text", text: JSON.stringify({ name: finalName, fileId: existingPdf.id, dataFileId: dataFileId || null, generatedIn: `${elapsed}ms`, engine: "typst", style: merged.style || "corporate", mode: "edited", sectionsCount: merged.sections?.length || 0 }, null, 2) },
          {
            type: "resource",
            resource: {
              uri: `easybits://fast-pdf/${encodeURIComponent(finalName)}.pdf`,
              mimeType: "application/pdf",
              blob: pdf.toString("base64"),
            },
          },
        ],
      };
    })
  );

  const listResultSchema = z.object({
    name: z.string().describe("List name (e.g. 'OFAC SDN', 'PEP México Federal', 'UIF Lista de Bloqueados', 'Interpol', 'EU Sanctions')"),
    searched: z.boolean().describe("Whether this list was searched"),
    match: z.boolean().describe("Whether a match was found"),
    details: z.string().optional().describe("Match details or additional info"),
  });

  const subjectSchema = z.object({
    name: z.string().describe("Full name of the person being screened"),
    rfc: z.string().optional().describe("RFC (tax ID)"),
    curp: z.string().optional().describe("CURP"),
    dob: z.string().optional().describe("Date of birth (ISO string)"),
    nationality: z.string().optional().describe("Nationality"),
  });

  server.tool(
    "create_screening_report",
    `Create a screening/compliance report (BlackPLD, PEP, sanctions) from structured data. Returns the document + PDF.
The template generates a professional single-page report with: subject card, risk level badge, lists results table (with checkmarks/alerts), findings section, and analyst signature.`,
    {
      name: z.string().optional().describe("Document name. Default: 'Reporte Screening — {subject.name}'"),
      subject: subjectSchema,
      searchDate: z.string().describe("Date the search was performed (ISO string)"),
      lists: z.array(listResultSchema).describe("Results from each list/database searched"),
      riskLevel: z.enum(["none", "low", "medium", "high", "critical"]).describe("Overall risk assessment"),
      findings: z.array(z.string()).optional().describe("Key findings or observations"),
      analyst: z.string().optional().describe("Name of the analyst who performed the screening"),
      folio: z.string().optional().describe("Report folio/number"),
      notes: z.string().optional().describe("Additional notes"),
      companyName: z.string().optional().describe("Company name for header (default: 'BlackPLD')"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { name, ...data } = params;
      const result = await createScreeningReport(ctx, { data, name });
      return structuredDocResultHandler(result);
    })
  );

  server.tool(
    "edit_screening_report",
    `Edit an existing screening report with updated structured data. Rebuilds the HTML and regenerates the PDF.`,
    {
      documentId: z.string().describe("ID of the screening report document to edit"),
      name: z.string().optional().describe("New document name"),
      subject: subjectSchema,
      searchDate: z.string().describe("Date the search was performed (ISO string)"),
      lists: z.array(listResultSchema).describe("Results from each list/database searched"),
      riskLevel: z.enum(["none", "low", "medium", "high", "critical"]).describe("Overall risk assessment"),
      findings: z.array(z.string()).optional().describe("Key findings or observations"),
      analyst: z.string().optional().describe("Analyst name"),
      folio: z.string().optional().describe("Report folio/number"),
      notes: z.string().optional().describe("Additional notes"),
      companyName: z.string().optional().describe("Company name for header"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, name, ...data } = params;
      const result = await editScreeningReport(ctx, { documentId, data, name });
      return structuredDocResultHandler(result);
    })
  );

  const dimensionSchema = z.object({
    name: z.string().describe("Dimension name (e.g. 'Structured Data', 'Content Authority', 'Technical SEO')"),
    score: z.number().describe("Score for this dimension"),
    maxScore: z.number().describe("Maximum possible score for this dimension"),
    details: z.string().optional().describe("Brief explanation of the score"),
  });

  server.tool(
    "create_geo_scorecard",
    `Create a GEO (Generative Engine Optimization) scorecard from structured data. Returns the document + PDF.
The template generates a dark-themed multi-page scorecard with: domain header, overall score badge, dimension progress bars, and recommendations list.`,
    {
      name: z.string().optional().describe("Document name. Default: 'GEO Scorecard — {domain}'"),
      domain: z.string().describe("Domain being evaluated (e.g. 'example.com')"),
      overallScore: z.number().describe("Overall GEO score"),
      maxScore: z.number().optional().describe("Maximum possible score (default: 10)"),
      dimensions: z.array(dimensionSchema).describe("Individual scoring dimensions"),
      recommendations: z.array(z.string()).optional().describe("Actionable recommendations (generates page 2 if provided)"),
      date: z.string().optional().describe("Evaluation date. Default: today"),
      analyst: z.string().optional().describe("Analyst name"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { name, ...data } = params;
      const result = await createGeoScorecard(ctx, { data, name });
      return structuredDocResultHandler(result);
    })
  );

  server.tool(
    "edit_geo_scorecard",
    `Edit an existing GEO scorecard with updated structured data. Rebuilds the HTML and regenerates the PDF.`,
    {
      documentId: z.string().describe("ID of the GEO scorecard document to edit"),
      name: z.string().optional().describe("New document name"),
      domain: z.string().describe("Domain being evaluated"),
      overallScore: z.number().describe("Overall GEO score"),
      maxScore: z.number().optional().describe("Maximum possible score (default: 10)"),
      dimensions: z.array(dimensionSchema).describe("Individual scoring dimensions"),
      recommendations: z.array(z.string()).optional().describe("Actionable recommendations"),
      date: z.string().optional().describe("Evaluation date"),
      analyst: z.string().optional().describe("Analyst name"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, name, ...data } = params;
      const result = await editGeoScorecard(ctx, { documentId, data, name });
      return structuredDocResultHandler(result);
    })
  );

  // ─── Tournament Schedule ──────────────────────────────────────────

  const tournamentMatchSchema = z.object({
    court: z.string().describe("Court name (e.g. 'Cancha 1')"),
    startTime: z.string().describe("Start time in HH:mm 24h format (e.g. '03:00')"),
    endTime: z.string().describe("End time in HH:mm 24h format (e.g. '04:30')"),
    category: z.string().describe("Category (e.g. 'Primera Varonil Pro')"),
    phase: z.string().describe("Phase: 'playoff', 'semifinal', 'final', 'Fase de grupos', etc. Determines card color (green for playoff/final, blue for grupos, yellow for other)"),
    teamA: z.string().optional().describe("First team/player"),
    teamB: z.string().optional().describe("Second team/player"),
    group: z.string().optional().describe("Group name (e.g. 'Varonil')"),
    notes: z.string().optional().describe("Extra info (e.g. 'Por definir')"),
    color: z.string().optional().describe("Override card color: 'green', 'blue', 'yellow', 'purple'. Default: auto from phase"),
  });

  server.tool(
    "create_tournament_schedule",
    `Template-based tool. Pass structured match data (tournamentName, matches[], courts, etc.) and the template auto-generates a professional calendar grid document with time rows, court columns, and color-coded match cards. Do NOT pass HTML — this tool builds it from your data. For custom HTML use create_document instead.`,
    {
      name: z.string().optional().describe("Document name. Default: 'Calendario — {tournamentName} — {gameDate}'"),
      tournamentName: z.string().describe("Tournament name (e.g. 'Torneo Smatch')"),
      dateRange: z.string().optional().describe("Tournament date range (e.g. 'Del 19 de diciembre al 31 de enero de 2026')"),
      clubName: z.string().describe("Club/venue name (e.g. 'Smatch Padel Club')"),
      location: z.string().describe("City/state (e.g. 'Pachuca, Hidalgo')"),
      gameDate: z.string().optional().describe("Specific day for this schedule (e.g. '20 de diciembre 2025'). Required for single-day, omit for multi-day (use 'days' instead)."),
      matches: z.array(tournamentMatchSchema).optional().describe("Matches for a single-day schedule. Required if not using 'days'."),
      days: z.array(z.object({
        gameDate: z.string().describe("Day label (e.g. '20 de diciembre 2025')"),
        matches: z.array(tournamentMatchSchema).describe("Matches for this day"),
      })).optional().describe("Multi-day schedule: one page per day. Use instead of 'matches' for tournaments spanning multiple days."),
      courts: z.array(z.string()).optional().describe("Court names in order. Auto-detected from matches if omitted"),
      logoUrl: z.string().optional().describe("Logo URL or data URI"),
      logoSvg: z.string().optional().describe("Raw SVG string for inline logo (alternative to logoUrl). CSS var(--primary) in the SVG will be replaced with brandColor."),
      brandColor: z.string().optional().describe("Primary brand color (hex). Default: '#1a1a1a'"),
      disclaimer: z.string().optional().describe("Footer disclaimer text"),
      startHour: z.number().optional().describe("Grid start hour (0-23). Default: auto from matches"),
      endHour: z.number().optional().describe("Grid end hour (1-24). Default: auto from matches"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { name, ...data } = params;
      const result = await createTournamentSchedule(ctx, { data: data as any, name });
      return structuredDocResultHandler(result);
    })
  );

  server.tool(
    "edit_tournament_schedule",
    `Edit an existing tournament schedule. Pass updated structured data — the template rebuilds the HTML and regenerates the PDF. Do NOT pass HTML.`,
    {
      documentId: z.string().describe("ID of the tournament schedule document to edit"),
      name: z.string().optional().describe("New document name"),
      tournamentName: z.string().optional().describe("Tournament name"),
      dateRange: z.string().optional().describe("Tournament date range"),
      clubName: z.string().optional().describe("Club/venue name"),
      location: z.string().optional().describe("City/state"),
      gameDate: z.string().optional().describe("Specific day for this schedule"),
      matches: z.array(tournamentMatchSchema).optional().describe("Matches for single-day schedule"),
      days: z.array(z.object({
        gameDate: z.string().describe("Day label"),
        matches: z.array(tournamentMatchSchema).describe("Matches for this day"),
      })).optional().describe("Multi-day: one page per day"),
      courts: z.array(z.string()).optional().describe("Court names in order"),
      logoUrl: z.string().optional().describe("Logo URL or data URI"),
      logoSvg: z.string().optional().describe("Raw SVG string for inline logo"),
      brandColor: z.string().optional().describe("Primary brand color (hex)"),
      disclaimer: z.string().optional().describe("Footer disclaimer text"),
      startHour: z.number().optional().describe("Grid start hour"),
      endHour: z.number().optional().describe("Grid end hour"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, name, ...data } = params;
      const result = await editTournamentSchedule(ctx, { documentId, data: data as any, name });
      return structuredDocResultHandler(result);
    })
  );

  server.tool(
    "update_document",
    "Update a document's metadata (name, theme, colors, prompt). For editing page HTML use replace_html (surgical) or set_page_html (full rewrite) — NEVER pass page HTML through this tool. For structural changes use add_page, delete_page, or reorder_pages. Server detects no-ops automatically.",
    {
      documentId: z.string().describe("The document ID"),
      name: z.string().optional().describe("New name"),
      prompt: z.string().optional().describe("New prompt/description"),
      theme: z.string().optional().describe("Theme name"),
      customColors: z.record(z.string()).optional().describe("Custom color overrides"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, ...opts } = params;
      const result = await updateDocument(ctx, documentId, opts);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "delete_document",
    "Delete a document permanently.",
    {
      documentId: z.string().describe("The document ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteDocument(ctx, params.documentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "add_page",
    "Add a new page to a document. If html is omitted, adds a blank page. afterPageIndex is 0-based; omit to append at the end. If providing html, it MUST follow letter-page layout rules: root <section class=\"w-[8.5in] h-[11in] relative overflow-hidden flex flex-col\">, shrink-0 headers/footers, flex-1 overflow-hidden content area, semantic color classes only. CRITICAL: HTML must be well-formed with balanced tags — unbalanced tags break the flipbook viewer. See set_page_html description or call get_docs(\"document-design\") for full rules.",
    {
      documentId: z.string().describe("The document ID"),
      html: z.string().optional().describe("HTML content for the new page. Omit for a blank page"),
      afterPageIndex: z.number().optional().describe("Insert after this 0-based page index. Omit to append at the end"),
      label: z.string().optional().describe("Page label/name (e.g. 'Cover', 'Chapter 1')"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits — call deploy_document manually after the last edit."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await addPage(ctx, params.documentId, {
        html: params.html,
        afterPageIndex: params.afterPageIndex,
        label: params.label,
      });
      const auto = params.autoDeploy !== false ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      return { content: [{ type: "text", text: JSON.stringify({ ...result, ...auto }, null, 2) }] };
    })
  );

  server.tool(
    "delete_page",
    "Delete a page from a document by its section ID. Cannot delete the last remaining page.",
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page/section ID to delete (from get_document sections[].id)"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deletePage(ctx, params.documentId, params.pageId);
      const auto = params.autoDeploy !== false ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      return { content: [{ type: "text", text: JSON.stringify({ ...result, ...auto }, null, 2) }] };
    })
  );

  server.tool(
    "reorder_pages",
    "Reorder all pages in a document. pageIds must contain every existing page ID exactly once, in the desired order.",
    {
      documentId: z.string().describe("The document ID"),
      pageIds: z.array(z.string()).describe("Array of all page/section IDs in the desired order"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await reorderPages(ctx, params.documentId, params.pageIds);
      const auto = params.autoDeploy !== false ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      // reorderPages devuelve un arreglo: esparcirlo daba {"0":…,"1":…}.
      return { content: [{ type: "text", text: JSON.stringify({ pages: result, ...auto }, null, 2) }] };
    })
  );

  server.tool(
    "deploy_document",
    "Publish a document as a live website at www.easybits.cloud/s/{slug}/ — instant hosting, shareable link. Requires at least one page/section.",
    {
      documentId: z.string().describe("The document ID to deploy"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deployDocument(ctx, params.documentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "unpublish_document",
    "Unpublish a document, removing its website and reverting to draft status.",
    {
      documentId: z.string().describe("The document ID to unpublish"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await unpublishDocument(ctx, params.documentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // ── Video projects — stateful, doc-style video (scenes → HyperFrames → MP4) ──
  const vpJson = (o: any) => ({ content: [{ type: "text", text: JSON.stringify(o, null, 2) }] });

  server.tool(
    "create_video_project",
    `Create a stateful video project — an ordered set of animated scenes that compile to an MP4. Doc-style: create empty (or with scenes), then add/edit/reorder scenes, set music, and render_video_project. Portrait 1080×1920 by default (format presets: portrait/story/reel/tiktok = 9:16, square = 1:1, landscape/youtube = 16:9). Each scene is a self-contained HyperFrames sub-composition: you provide the scene MARKUP (html, absolutely-positioned, assets referenced as assets/<name>) and an optional GSAP timeline snippet against a pre-declared paused \`tl\` (e.g. tl.from('#title',{opacity:0,y:40,duration:0.6})). Add narration text per scene → synthesized with kokoro (voice em_santa) and muxed automatically at render.`,
    {
      name: z.string().optional().describe("Project name"),
      format: z
        .object({ preset: z.string().optional() })
        .optional()
        .describe("Aspect preset: portrait|story|reel|tiktok|square|landscape|youtube"),
      width: z.number().optional(),
      height: z.number().optional(),
      fps: z.number().optional().describe("Frame rate (default 30)"),
      theme: z.string().optional().describe("Background theme: default|dark|light|brand"),
      customColors: z
        .record(z.string())
        .optional()
        .describe("Optional palette, e.g. { primary, background }"),
      scenes: z
        .array(
          z.object({
            html: z.string(),
            timeline: z.string().optional(),
            durationSec: z.number().optional(),
            label: z.string().optional(),
            narration: z.string().optional(),
            narrationVoice: z.string().optional(),
          })
        )
        .optional()
        .describe("Optional initial scenes"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await createVideoProject(ctx, params as any));
    })
  );

  server.tool(
    "list_video_projects",
    "List the caller's video projects (newest first).",
    {
      limit: z.number().optional(),
      offset: z.number().optional(),
      status: z.string().optional().describe("draft|rendering|ready|failed"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await listVideoProjects(ctx, params));
    })
  );

  server.tool(
    "get_video_project",
    "Get a video project with its full scene list (html, timeline, narration, durations) and assets.",
    { projectId: z.string() },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await getVideoProject(ctx, params.projectId));
    })
  );

  server.tool(
    "update_video_project",
    "Update project-level fields (name, theme, customColors, fps, width, height). Does NOT touch scenes.",
    {
      projectId: z.string(),
      name: z.string().optional(),
      theme: z.string().optional(),
      customColors: z.record(z.string()).optional(),
      fps: z.number().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { projectId, ...patch } = params as any;
      return vpJson(await updateVideoProject(ctx, projectId, patch));
    })
  );

  server.tool(
    "delete_video_project",
    "Delete a video project permanently.",
    { projectId: z.string() },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await deleteVideoProject(ctx, params.projectId));
    })
  );

  server.tool(
    "add_video_scene",
    `Add a scene. html = the scene's markup (absolutely positioned to fill the frame; reference bundled media as assets/<name>; put scoped CSS in an inline <style>). timeline = optional GSAP snippet against a pre-declared paused \`tl\` (animate the scene's own elements). durationSec defaults to fit narration if given. narration = optional voiceover text (kokoro em_santa) muxed at the scene's start. afterIndex = 0-based insert position; omit to append.`,
    {
      projectId: z.string(),
      html: z.string(),
      timeline: z.string().optional(),
      durationSec: z.number().optional(),
      label: z.string().optional(),
      narration: z.string().optional(),
      narrationVoice: z.string().optional().describe("em_santa|em_alex|ef_dora (default em_santa)"),
      afterIndex: z.number().optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { projectId, ...opts } = params as any;
      return vpJson(await addScene(ctx, projectId, opts));
    })
  );

  server.tool(
    "set_video_scene",
    "Edit a scene by id (from get_video_project scenes[].id). Only pass the fields you change. Changing narration re-synthesizes the voiceover on next render.",
    {
      projectId: z.string(),
      sceneId: z.string(),
      html: z.string().optional(),
      timeline: z.string().optional(),
      durationSec: z.number().optional(),
      label: z.string().optional(),
      narration: z.string().optional(),
      narrationVoice: z.string().optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { projectId, sceneId, ...patch } = params as any;
      return vpJson(await setScene(ctx, projectId, sceneId, patch));
    })
  );

  server.tool(
    "delete_video_scene",
    "Delete a scene by id.",
    { projectId: z.string(), sceneId: z.string() },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await deleteScene(ctx, params.projectId, params.sceneId));
    })
  );

  server.tool(
    "reorder_video_scenes",
    "Reorder all scenes. sceneIds must list every existing scene id exactly once in the desired order.",
    { projectId: z.string(), sceneIds: z.array(z.string()) },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await reorderScenes(ctx, params.projectId, params.sceneIds));
    })
  );

  server.tool(
    "set_video_music",
    "Set (or clear) the continuous background music track. Pass a public audio URL; the box downloads and muxes it (auto-ducked under narration). Pass url:null to remove.",
    {
      projectId: z.string(),
      url: z.string().nullable().optional(),
      name: z.string().optional().describe("Filename, e.g. bgm.mp3"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { projectId, ...opts } = params as any;
      return vpJson(await setVideoAudio(ctx, projectId, opts));
    })
  );

  server.tool(
    "attach_video_asset",
    "Register a named media asset (image/logo/etc.) the render box downloads into assets/. Reference it in scene html as assets/<name>.",
    {
      projectId: z.string(),
      url: z.string(),
      name: z.string().optional(),
      type: z.string().optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { projectId, ...opts } = params as any;
      return vpJson(await attachVideoAsset(ctx, projectId, opts));
    })
  );

  server.tool(
    "render_video_project",
    "Compile the project to a HyperFrames composition and render it to MP4 on the owner's on-demand box (synthesizing any pending narration first). Synchronous — a short video takes tens of seconds. Returns { status:'ready', file:{ fileId, url, renderMs } }.",
    { projectId: z.string() },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return vpJson(await renderVideoProject(ctx, params.projectId));
    })
  );

  server.tool(
    "set_page_html",
    `Replace the ENTIRE HTML of a single page. Use ONLY for full-page rewrites or wholesale restructure. For ANY edit smaller than ~80% of the page (text change, color tweak, single element), use replace_html instead — it's faster, sends a fraction of the tokens, and the server skips re-deploy when the resulting HTML is unchanged. See get_docs("agent-editing") for cost-efficient editing patterns.

DOCUMENT PAGE LAYOUT RULES (MANDATORY):
- Root element: <section class="w-[8.5in] h-[11in] relative overflow-hidden flex flex-col">
- Top bar: <div class="shrink-0 h-1.5 bg-primary w-full"></div>
- Content wrapper: <div class="flex-1 overflow-hidden px-[0.75in] py-[0.5in] flex flex-col">
- Footer: <div class="shrink-0 w-full px-[0.75in] py-3 flex justify-between items-center border-t border-gray-200">
- Headers/footers use shrink-0. Content area uses flex-1 overflow-hidden.
- Nested flex children that should share space: add min-h-0 alongside flex-1.
- Tables: max 5 columns, text-xs, never cause horizontal scroll.
- Grids: max grid-cols-2 for content (grid-cols-4 only for small KPI cards), gap-6.
- Images: max h-40 inside content pages, w-full object-cover rounded-lg.
- Text sizes: body text-sm/text-base, headings text-3xl max (text-6xl ONLY on cover pages).
- Colors: ONLY semantic classes (bg-primary, text-on-surface, bg-surface-alt, etc.) — never hardcoded hex.
- NO absolute positioning that escapes the section container.
- NO JavaScript, NO Chart.js — use CSS bars/conic-gradient for charts.
- Icons: use inline SVG (Lucide style) or data-icon-query="icon-name".
- Images: use data-image-query="english search query" for auto-enrichment via Pexels.
- CRITICAL: HTML MUST be well-formed. Every <div> needs a </div>, every <section> needs a </section>. Unbalanced tags BREAK the flipbook viewer and corrupt the document. Double-check tag balance before submitting, especially around SVG elements — do NOT add extra </div> after </svg>.
Call get_docs("document-design") for full design guide with validated patterns.`,
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page ID to update (from get_document sections)"),
      html: z.string().describe("New HTML content for the page"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits — call deploy_document manually after the last edit."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await setPageHtml(ctx, params.documentId, params.pageId, params.html);
      const isNoop = (result as any).noop === true;
      const auto = (!isNoop && params.autoDeploy !== false) ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      return { content: [{ type: "text", text: JSON.stringify({ ...result, ...auto }, null, 2) }] };
    })
  );

  server.tool(
    "get_page_html",
    "Get the full HTML and metadata of a single page. Lighter than get_document when you only need one page. Returns { id, name, html, order }.",
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page ID (from get_document sections)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getPageHtml(ctx, params.documentId, params.pageId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "get_section_html",
    "Get the outerHTML of a specific element WITHIN a page, matched by CSS selector. Example selectors: 'section' (root), '.hero', '#pricing', 'div:nth-child(3)'. Returns only the matched element's HTML, not the full page.",
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page ID containing the element"),
      cssSelector: z.string().describe("CSS selector to find the element (e.g. '.hero', '#pricing', 'section:nth-child(2)')"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getSectionHtml(ctx, params.documentId, params.pageId, params.cssSelector);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "set_section_html",
    "Second choice for surgical edits — prefer replace_html (more reliable, no selector fragility). Use only when you specifically need CSS-selector targeting (e.g. matching by class). Replace a specific element WITHIN a page by CSS selector. Requires cssSelector to find the target element. Example: cssSelector='.hero' replaces only the hero div. Note: GrapesJS can modify attributes between reads, breaking selectors — string-based replace_html avoids this. See get_docs(\"agent-editing\").",
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page ID containing the element"),
      cssSelector: z.string().describe("CSS selector to find the element to replace (e.g. '.hero', '#pricing', 'div:nth-child(3)')"),
      html: z.string().describe("New HTML to replace the matched element's outerHTML"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await setSectionHtmlBySelector(ctx, params.documentId, params.pageId, params.cssSelector, params.html);
      const isNoop = (result as any).noop === true;
      const auto = (!isNoop && params.autoDeploy !== false) ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      return { content: [{ type: "text", text: JSON.stringify({ ...result, ...auto }, null, 2) }] };
    })
  );

  server.tool(
    "replace_html",
    "PRIMARY tool for editing document pages. Use this for ANY targeted change — single sentence, color swap, one element, one attribute. Works like Claude Code's Edit (old_html → new_html). Cheap: only the diff travels, and the server returns {noop:true} when the replacement produces identical HTML (so it's safe to retry without triggering a re-deploy). Read with get_page_html first, copy the exact substring, then replace. Prefer over set_section_html — no CSS selector fragility. See get_docs(\"agent-editing\").",
    {
      documentId: z.string().describe("The document ID"),
      pageId: z.string().describe("The page ID containing the HTML to edit"),
      old_html: z.string().describe("The exact HTML substring to find and replace (must match current page HTML exactly)"),
      new_html: z.string().describe("The new HTML to replace it with"),
      autoDeploy: z.boolean().optional().describe("Auto-deploy if document is already published (default true). Set false when doing batch edits."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await replaceHtmlInPage(ctx, params.documentId, params.pageId, params.old_html, params.new_html);
      const isNoop = (result as any).noop === true;
      const auto = (!isNoop && params.autoDeploy !== false) ? await autoDeployIfPublished(ctx, params.documentId) : { autoDeployed: false as const };
      return { content: [{ type: "text", text: JSON.stringify({ ...result, ...auto }, null, 2) }] };
    })
  );

  // --- Node-level editing (data-id addressing) ---
  //
  // El núcleo es HTML→HTML puro y vive en el paquete; estas tools son la capa fina
  // que resuelve "dónde". Aceptan `documentId`+`pageId` (aplica y guarda) O `html`
  // suelto (devuelve el resultado sin tocar nada), para que sirvan igual a quien
  // guarda sus páginas fuera de EasyBits.

  const patchOpSchema = z.object({
    nodeId: z.string().describe("data-id del nodo objetivo. En 'insert', es el ANCLA."),
    op: z.enum(["replace", "remove", "insert"]).optional().describe("Default 'replace'."),
    pos: z.enum(["append", "prepend", "before", "after"]).optional().describe("Solo en 'insert'. append/prepend cuelgan DENTRO del ancla; before/after como hermano. Default 'append'."),
    html: z.string().optional().describe("outerHTML COMPLETO del subárbol nuevo (con sus hijos). Vacío en 'remove'."),
  });

  server.tool(
    "get_node_outline",
    "Mapa DIRECCIONABLE de una página: cada nodo con su `data-id`, tag, clases y texto propio. Léelo ANTES de `patch_node` para saber a qué apuntar, en vez de traerte el HTML entero.\n\nHow to use:\n- `documentId`+`pageId` (siembra los data-id que falten y los guarda) O `html` suelto (solo lee).\n- Devuelve `{ nodes: [{ dataId, tag, depth, classes, text, parentDataId }] }`, hasta 250 nodos.\n- Los ids son DETERMINISTAS por posición: volver a pedirlo da los mismos, así que puedes cachearlos dentro de un turno.",
    {
      documentId: z.string().optional().describe("Documento EasyBits. Requiere pageId."),
      pageId: z.string().optional().describe("Página dentro del documento."),
      html: z.string().max(2_000_000).optional().describe("HTML suelto. Alternativa a documentId+pageId; no guarda nada."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { outlineHtml, outlineDocumentPage } = await import("../core/nodePatchOperations");
      if (params.html) {
        const { stampIds } = await import("@easybits.cloud/html-tailwind-generator/htmlPatch");
        const seeded = stampIds(params.html);
        return ok({ nodes: outlineHtml(seeded.html), html: seeded.html, seeded: seeded.added > 0 });
      }
      if (!params.documentId || !params.pageId) {
        return fail("Pasa `documentId`+`pageId`, o `html`.");
      }
      const out = await outlineDocumentPage(ctx, params.documentId, params.pageId);
      return ok(out);
    })
  );

  server.tool(
    "patch_node",
    "Edita una página POR NODO: reemplaza, borra o inserta usando el `data-id` como dirección. Lo que no tocas queda BYTE-IDÉNTICO.\n\nÚsala en vez de reescribir la página: reemitir 40 KB para mover un texto es caro y, sobre todo, cada reescritura completa es una oportunidad de cambiar cosas que nadie pidió.\n\nHow to use:\n- Primero `get_node_outline` para ver las direcciones.\n- `documentId`+`pageId` (aplica y guarda) O `html` suelto (devuelve el resultado, no guarda).\n- `patches` es una LISTA: arregla varias cosas en una llamada. Se aplican en orden y puedes tocar un nodo y su ancestro.\n- REGLAS: devuelve el nodo COMPLETO (su outerHTML con todos sus hijos); conserva la misma etiqueta raíz; **conserva los `data-id` de los hijos que no cambian — son direcciones, no adorno**; el resultado debe ser 90%+ IDÉNTICO al original (el cambio más pequeño que cumpla lo pedido, sin 'mejorar' de paso lo que nadie pidió); elige el nodo más PEQUEÑO que contenga todo el cambio.\n- Para AÑADIR un elemento a una lista o rejilla usa `op:'insert'` sobre ella — NUNCA re-emitas el padre entero para agregar o quitar un hijo.\n- NUNCA falla en silencio: devuelve `applied[]` y `failed[{nodeId, reason}]` con reason ∈ missing | ambiguous | unparseable | root | void | empty. Un patch que no aplica deja el documento intacto.\n- En la duda entre un patch dudoso y re-emitir la página completa, elige la página completa: un patch que no aplica no cambia nada.",
    {
      documentId: z.string().optional().describe("Documento EasyBits. Requiere pageId."),
      pageId: z.string().optional().describe("Página dentro del documento."),
      html: z.string().max(2_000_000).optional().describe("HTML suelto. Alternativa a documentId+pageId; devuelve el resultado sin guardar."),
      patches: z.array(patchOpSchema).min(1).max(50).describe("Operaciones a aplicar, en orden."),
      autoDeploy: z.boolean().optional().describe("Auto-deploy si el documento ya está publicado (default true)."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { patchDocumentPage } = await import("../core/nodePatchOperations");
      const summarize = (r: { applied: string[]; failed: { nodeId: string; reason: string }[] }) =>
        r.failed.length
          ? `${r.applied.length} aplicados, ${r.failed.length} fallaron: ${r.failed.map((f) => `${f.nodeId}=${f.reason}`).join(", ")}. Revisa las direcciones con get_node_outline.`
          : `${r.applied.length} patches aplicados. El resto del documento quedó intacto.`;

      if (params.html) {
        const { applyPatches, stampIds } = await import("@easybits.cloud/html-tailwind-generator/htmlPatch");
        const seeded = stampIds(params.html);
        const r = applyPatches(seeded.html, params.patches);
        const final = r.applied.length ? stampIds(r.html).html : r.html;
        return ok({ ...r, html: final, saved: false, hint: summarize(r) });
      }
      if (!params.documentId || !params.pageId) {
        return fail("Pasa `documentId`+`pageId`, o `html`.");
      }
      const r = await patchDocumentPage(ctx, params.documentId, params.pageId, params.patches);
      const auto =
        r.saved && params.autoDeploy !== false
          ? await autoDeployIfPublished(ctx, params.documentId)
          : { autoDeployed: false as const };
      // El HTML resultante no se devuelve: en una página real son decenas de KB que
      // el agente ya conoce. Si lo necesita, get_page_html.
      const { html: _omit, ...rest } = r;
      return ok({ ...rest, ...auto, hint: summarize(r) });
    })
  );

  // --- Document AI Tools ---

  const directionSchema = z.object({
    // Identity
    name: z.string().optional().describe("Direction/style name (e.g. 'editorial-modern', 'The Chronicle')"),
    tagline: z.string().optional().describe("One-line vibe (e.g. 'Bold serif typography meets minimalist space')"),

    // Audience & voice — biggest quality lever per Gamma research
    audience: z.string().optional().describe("Who reads this (e.g. 'C-level execs', 'technical PMs', 'Gen Z gamers'). Drives vocabulary, density, examples"),
    voice: z.string().optional().describe("Tone of voice (e.g. 'authoritative and concise', 'warm and inviting', 'playful and bold')"),

    // Typography
    headingFont: z.string().optional().describe("Google Font for headings (e.g. 'Playfair Display')"),
    bodyFont: z.string().optional().describe("Google Font for body text (e.g. 'Inter')"),
    typographyScale: z.object({
      h1: z.string().optional().describe("h1 size, e.g. '96px' or '6rem'"),
      h2: z.string().optional().describe("h2 size, e.g. '48px'"),
      h3: z.string().optional().describe("h3 size, e.g. '32px'"),
      body: z.string().optional().describe("body text size, e.g. '22px'"),
      label: z.string().optional().describe("label/caption size, e.g. '13px uppercase tracking-wide'"),
      caption: z.string().optional().describe("caption size, e.g. '14px'"),
    }).optional().describe("Mandatory pixel sizes per role — forces consistency across all pages. When set, the AI MUST use these EXACT sizes, no improvisation. Best supplied at brandkit level so every doc inherits it"),

    // Color & mood
    colors: z.object({
      primary: z.string().describe("Primary color hex"),
      accent: z.string().describe("Accent color hex"),
      surface: z.string().describe("Surface/background color hex"),
      surfaceAlt: z.string().describe("Alt surface color hex"),
      text: z.string().describe("Text color hex"),
    }).optional().describe("Custom color palette — when provided, the AI MUST use these exact hex values"),
    mood: z.enum(["dark", "light", "warm", "cool", "vibrant"]).optional().describe("Visual mood"),

    // Layout & visual system
    layoutHint: z.string().optional().describe("Layout archetype (e.g. 'editorial', 'split-screen', 'bento-grid', 'magazine', 'asymmetric left/right with strong typography')"),
    layoutPreset: z.enum([
      "cover", "section-divider", "agenda", "big-statement",
      "one-big-stat", "stat-grid", "two-column", "three-column",
      "image-full-bleed", "image-text-split", "bento-grid", "card-grid",
      "comparison-table", "timeline-vertical", "process-steps",
      "quote", "closing-cta",
    ]).optional().describe("Premium layout preset (Gamma-style recipe). When set, the AI follows the layout EXACTLY — best for nudging a single page toward a known-good structure (e.g. 'one-big-stat' to turn a paragraph-heavy page into one massive number with implication)"),
    density: z.enum(["spacious", "comfortable", "compact", "dense-editorial"]).optional().describe("Content density — spacious=lots of whitespace, dense-editorial=newspaper-style packed layouts"),
    borderRadius: z.enum(["sharp", "soft", "rounded", "pill"]).optional().describe("Corner radius across cards/buttons (sharp=0, soft=4-6px, rounded=12-16px, pill=999px)"),
    shadows: z.enum(["none", "subtle", "soft", "dramatic"]).optional().describe("Shadow style across cards/elements"),

    // Imagery
    imageryStyle: z.string().optional().describe("Imagery rules (e.g. 'editorial photography only, no clipart', 'abstract gradients only', 'iconography only', 'no imagery')"),

    // Content discipline (Gamma)
    contentDiscipline: z.string().optional().describe("Content rules (e.g. 'max 15 words per bullet, active voice', 'one big stat per page with implication', 'every section starts with a question')"),

    // Reference brands
    referenceBrands: z.array(z.string()).optional().describe("Brands to take design cues from (e.g. ['Stripe', 'Linear', 'Vercel'])"),

    // Free-form override
    customInstructions: z.string().optional().describe("Free-form styling instructions appended to the prompt (Base44-style template). Use sparingly — prefer structured fields above"),
  }).optional().describe("Design direction for AI generation — typography, color, layout, voice, audience, content discipline. All fields optional; supply only what you want to enforce");

  server.tool(
    "generate_document",
    "Generate professional document pages with AI — reports, proposals, brochures, one-pagers. Creates letter-sized pages with layout, images, and typography. Takes 10-30s. Deploy with deploy_document for instant sharing.",
    {
      documentId: z.string().describe("The document ID to generate pages for"),
      prompt: z.string().describe("What the document is about (e.g. 'Quarterly report Q1 2026 for Acme Corp')"),
      pageCount: z.number().min(1).max(20).optional().describe("Number of pages to generate (default: AI decides based on prompt)"),
      direction: directionSchema,
      extraInstructions: z.string().optional().describe("Additional instructions for the AI (e.g. 'Include charts', 'Use Spanish')"),
      logoUrl: z.string().optional().describe("Logo URL or data URL to include in the document"),
      referenceImage: z.string().optional().describe("Reference image as base64 data URL or image URL — AI will replicate this design"),
      skipCover: z.boolean().optional().describe("Skip generating a cover page (useful when adding pages to existing doc)"),
      pageFormat: z.enum(["letter", "web"]).optional().describe("Page format: 'letter' (8.5×11in, default) or 'web' (1280px wide, flexible height)"),
      brandKitId: z.string().optional().describe("Brand kit ID — auto-applies colors/fonts/logo from the kit as the design direction"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, ...opts } = params;
      const result = await generateDocumentAI(ctx, documentId, opts);
      return { content: [{ type: "text", text: JSON.stringify({ total: result.total, sections: result.sections.map((s: any) => ({ id: s.id, order: s.order, type: s.type, name: s.label })) }, null, 2) }] };
    })
  );

  server.tool(
    "refine_document_section",
    "Refine a specific page/section of a document with surgical AI edits. Make targeted changes like updating text, adjusting layout, or modifying specific elements. Takes 5-15s.",
    {
      documentId: z.string().describe("The document ID"),
      sectionId: z.string().describe("The section/page ID to refine (from get_document sections)"),
      instruction: z.string().describe("What to change (e.g. 'Change the title to Q2 Report', 'Make the chart bigger', 'Add a footer with page numbers')"),
      direction: directionSchema,
      pageFormat: z.enum(["letter", "web"]).optional().describe("Page format: 'letter' (8.5×11in, default) or 'web' (1280px wide, flexible height)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, sectionId, instruction, direction, pageFormat } = params;
      const result = await refineDocumentSection(ctx, documentId, { sectionId, instruction, direction, pageFormat });
      return { content: [{ type: "text", text: JSON.stringify({ success: true, sectionId, htmlLength: result.html.length, hint: "Use get_page_html to retrieve the updated content" }, null, 2) }] };
    })
  );

  server.tool(
    "apply_brand_kit",
    `Swap the brand kit on an existing document. Updates metadata.brandKitId + metadata.customColors so deployed renders pick up the new theme automatically (semantic Tailwind classes do the work — no AI needed).

Pass \`regenerate: true\` to ALSO have the AI rethink each page's layout under the new mood/fonts (slow — runs regenerate_document_page per section serially).

Defaults to the user's default brand kit if brandKitId is omitted. Returns the kit applied + (when regenerated) per-page success/failure counts.`,
    {
      documentId: z.string().describe("The document ID"),
      brandKitId: z.string().optional().describe("Brand kit to apply. Falls back to user's default kit when omitted."),
      regenerate: z.boolean().optional().describe("Also regenerate every page so the AI rethinks layouts under the new mood/fonts (slow). Default false — semantic classes already re-render with new colors."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { applyBrandKit } = await import("../core/documentTransform");
      const result = await applyBrandKit(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "change_document_format",
    `Change a document's canvas size (e.g., letter → slide-16-9, or to a social preset). Updates metadata.format + metadata.intent.

Defaults to regenerating all pages because stale pixel-width classes (e.g. \`w-[816px]\`) inside a new canvas would break visually. Pass \`regenerate: false\` only if you plan to call regenerate_document_page yourself or rebuild the pages from scratch afterwards.

Accepts a preset key (slide-16-9, letter, ig-feed, ig-square, ig-story, etc.) OR { width, height } in pixels (100-10000).`,
    {
      documentId: z.string().describe("The document ID"),
      pageFormat: z.union([
        z.enum(["slide-16-9", "letter", "ig-feed", "li-feed", "ig-square", "fb-square", "ig-story", "wsp-status", "tiktok"]),
        z.object({ width: z.number().int().min(100).max(10000), height: z.number().int().min(100).max(10000) }),
      ]).describe("Target canvas — preset key or { width, height }"),
      regenerate: z.boolean().optional().describe("Regenerate all pages for the new canvas. Default true."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { changeDocumentFormat } = await import("../core/documentTransform");
      const result = await changeDocumentFormat(ctx, {
        documentId: params.documentId,
        pageFormat: params.pageFormat as any,
        regenerate: params.regenerate,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "wait_for_document",
    `Block until a document's background generation stabilizes (no recent updates AND minimum sections present), or timeout. Use after clone_document or any tool that returns status:"generating" so you can respond once the doc is ready instead of polling get_document yourself.

Returns { ready, sectionCount, elapsedMs }. ready:false means timeout — call again or fall back to get_document.`,
    {
      documentId: z.string().describe("The document ID to wait on"),
      minSections: z.number().int().min(1).optional().describe("Minimum number of content sections required before considering it ready (default 1)"),
      timeoutMs: z.number().int().min(1000).max(120000).optional().describe("Hard timeout in ms (default 60000, max 120000)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { waitForDocument } = await import("../core/documentTransform");
      const result = await waitForDocument(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  // TEMPORARILY UNPUBLISHED (2026-06-02): the PDF path rasterizes via chromium +
  // pdf.js, which spikes memory and OOM-kills the 1GB Fly machine on heavy PDFs
  // (~17MB / 6 pages), dropping the open MCP connection mid-request → clients see
  // a raw -32603 "terminated" and retry in a loop. Code kept intact for a later
  // rework (move PDF rasterization off chromium → mutool/pymupdf). Until then the
  // tool is not registered at all: invisible to tools/list AND unreachable via
  // run_tool/discover_tools. Re-enable with ENABLE_CLONE_DOCUMENT=true.
  if (process.env.ENABLE_CLONE_DOCUMENT === "true")
  server.tool(
    "clone_document",
    `Clone or reimagine a document from any visual source (image, PDF, or another EasyBits document) using Gemini Vision. Outputs a NEW document (Landing v4) — does not mutate any existing one.

SOURCE — pass exactly one shape:
- { type: "image", url } — PNG/JPG. Accepts public URL or data URL ("data:image/png;base64,...").
- { type: "pdf", fileId, pages? } — PDF stored in EasyBits (upload via upload_file first). Optional 1-indexed page numbers, e.g. [1,3,5].
- { type: "document", documentId } — clone from another EasyBits document (each page screenshotted as a reference).

MODE:
- "clone" (default) — faithful pixel-level reproduction at the requested pageFormat. Ignores brandKit.
- "reimagine" — uses the source as STRUCTURAL reference (information hierarchy + flow) and applies brand colors/fonts/mood. Best paired with brandKitId.

PAGE FORMAT — auto-detected from the source aspect ratio when omitted: 16:9-ish source → slide-16-9, 1:1 → ig-square, 4:5 → ig-feed, 9:16 → ig-story, document source uses its own metadata.format. Falls back to letter for portrait scans / unknown ratios. Pass an explicit preset key (slide-16-9, letter, ig-feed, ig-square, ig-story, etc.) or { width, height } in pixels (100-10000) to override.

Returns { documentId, totalPages, status: "generating" } immediately. Pages stream in serially — poll get_document to watch progress. ~10-15s per page on Gemini 2.5 Pro.`,
    {
      source: z.discriminatedUnion("type", [
        z.object({ type: z.literal("image"), url: z.string().describe("Public URL or data URL of the reference image") }),
        z.object({ type: z.literal("pdf"), fileId: z.string().describe("EasyBits file ID of the PDF"), pages: z.array(z.number().int().min(1)).optional().describe("Optional 1-indexed page numbers (default: all pages up to maxPages)") }),
        z.object({ type: z.literal("document"), documentId: z.string().describe("EasyBits document ID to clone from") }),
      ]).describe("The visual source to clone or reimagine"),
      name: z.string().describe("Name for the new document"),
      pageFormat: z
        .union([
          z.enum(["slide-16-9", "letter", "ig-feed", "li-feed", "ig-square", "fb-square", "ig-story", "wsp-status", "tiktok"]),
          z.object({ width: z.number().int().min(100).max(10000), height: z.number().int().min(100).max(10000) }),
        ])
        .optional()
        .describe("Output canvas. Default: auto-detected from source aspect ratio (16:9 → slide-16-9, 1:1 → ig-square, 4:5 → ig-feed, 9:16 → ig-story; portrait/unknown → letter). Pass a preset key or { width, height } in pixels to override."),
      mode: z.enum(["clone", "reimagine"]).optional().describe("'clone' (default) for faithful reproduction; 'reimagine' to apply brand direction with the source as structural reference"),
      brandKitId: z.string().optional().describe("Brand kit to apply in reimagine mode. Falls back to user's default brand kit. Ignored in clone mode."),
      instruction: z.string().optional().describe("Extra guidance for reimagine mode (e.g. 'make it more playful', 'use diagonal accents')"),
      maxPages: z.number().int().min(1).max(30).optional().describe("Cap on number of pages to generate (default 20, max 30)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { cloneDocument } = await import("../core/documentClone");
      const result = await cloneDocument(ctx, {
        source: params.source,
        name: params.name,
        pageFormat: params.pageFormat as any,
        mode: params.mode,
        brandKitId: params.brandKitId,
        instruction: params.instruction,
        maxPages: params.maxPages,
      });
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "regenerate_document_page",
    "Create a completely different visual design for a document page while keeping the same content. Useful when the current design doesn't look right. Takes 5-15s.\n\nThe doc's stored format (letter / slide-16-9 / ig-feed / etc., set at create_document) is honored automatically — DO NOT pass it again here. The AI sees the exact pixel canvas (e.g. 1920×1080 for slides) so layouts fit the frame.",
    {
      documentId: z.string().describe("The document ID"),
      sectionId: z.string().describe("The section/page ID to regenerate (from get_document sections)"),
      direction: directionSchema,
      responsive: z.boolean().optional().describe("Override: true → output responsive web HTML (max-w-7xl, flexible height) instead of the doc's fixed canvas. Default false. Most callers should omit this and let the doc's format drive the output."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { documentId, sectionId, direction, responsive } = params;
      const result = await regenerateDocumentPage(ctx, documentId, {
        sectionId,
        direction,
        pageFormat: responsive ? "web" : undefined,
      });
      return { content: [{ type: "text", text: JSON.stringify({ success: true, sectionId, htmlLength: result.html.length, hint: "Use get_page_html to retrieve the updated content" }, null, 2) }] };
    })
  );

  server.tool(
    "enhance_document_prompt",
    "Enhance a document prompt or auto-generate a description from the document name. Use 'auto-describe' to generate a description from just the title, or 'enhance' to improve an existing prompt with design suggestions.",
    {
      name: z.string().describe("Document name/title"),
      prompt: z.string().optional().describe("Existing prompt to enhance (omit for auto-describe)"),
      action: z.enum(["enhance", "auto-describe"]).optional().describe("Action type (default: auto-describe if no prompt, enhance if prompt provided)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await enhanceDocumentPrompt(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "get_document_directions",
    "Generate 4 design directions for a document. Each direction includes fonts, colors, mood, and layout hints. Use one of the returned directions when calling generate_document.",
    {
      prompt: z.string().describe("What the document is about"),
      pageCount: z.number().optional().describe("Expected page count (helps calibrate direction complexity)"),
      sourceContent: z.string().optional().describe("Optional source content to base the document on"),
      pageFormat: z.enum(["letter", "web"]).optional().describe("Page format: 'letter' (8.5×11in, default) or 'web' (1280px wide, flexible height)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { resolveAiKey } = await import("../core/aiKeyOperations");
      const { getAiModel, resolveModelLocal } = await import("../aiModels");
      const { generateDirections } = await import("@easybits.cloud/html-tailwind-generator/directions");

      const anthropicKey = await resolveAiKey(ctx.user.id, "ANTHROPIC");
      const openaiKey = await resolveAiKey(ctx.user.id, "OPENAI") || process.env.OPENAI_API_KEY;

      const brief = params.sourceContent
        ? `${params.prompt}\n\nSource content preview: ${params.sourceContent.substring(0, 500)}`
        : params.prompt;

      const modelId = await getAiModel("docDirections");
      const model = resolveModelLocal(modelId, openaiKey || undefined, anthropicKey || undefined);
      const directions = await generateDirections({ prompt: brief, count: 4, model });

      return { content: [{ type: "text", text: JSON.stringify(directions, null, 2) }] };
    })
  );

  server.tool(
    "pdf_to_images",
    "Convert a PDF to page images (PNG). Accepts either a fileId of an uploaded PDF OR raw base64 PDF data. Returns one image per page. Use these images with vision to generate HTML, then create a document with create_document following get_docs('document-design') rules.",
    {
      fileId: z.string().optional().describe("File ID of an uploaded PDF (alternative to base64)"),
      base64: z.string().optional().describe("Raw PDF as base64 string (alternative to fileId — avoids uploading)"),
      maxPages: z.number().optional().describe("Max pages to convert (default 20)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;

      let pdfBuffer: Buffer;

      if (params.base64) {
        pdfBuffer = Buffer.from(params.base64, "base64");
      } else if (params.fileId) {
        const file = await db.file.findUnique({ where: { id: params.fileId } });
        if (!file || file.ownerId !== ctx.user.id) {
          return fail("File not found");
        }
        if (!file.contentType?.includes("pdf")) {
          return fail("File must be a PDF");
        }
        const { getReadClientForPlatformFile, getClientForFile } = await import("../storage");
        const client = file.storageProviderId
          ? await getClientForFile(file.storageProviderId, ctx.user.id)
          : getReadClientForPlatformFile(file);
        const readUrl = await client.getReadUrl(file.storageKey);
        const resp = await fetch(readUrl);
        if (!resp.ok) {
          return fail("Failed to read PDF file");
        }
        pdfBuffer = Buffer.from(await resp.arrayBuffer());
      } else {
        return fail("Provide either fileId or base64");
      }

      const { pdfToImages } = await import("../core/pdfToImages");
      const pages = await pdfToImages(pdfBuffer, { maxPages: params.maxPages ?? 20 });

      if (pages.length === 0) {
        return fail("PDF has no pages");
      }

      return {
        content: pages.map((p, i) =>
          safeImageBlock(p.image, "image/png", `pdf_to_images page ${i + 1}`)
        ),
      };
    })
  );

  server.tool(
    "get_page_screenshot",
    "Take a screenshot of a single document page. Returns a PNG image of one page (letter-sized). Requires Chrome installed locally — designed for Claude Code MCP usage.",
    {
      documentId: z.string().describe("The document ID"),
      pageIndex: z.number().optional().describe("Page index (0-based, default 0)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { takeDocumentScreenshot } = await import("../core/documentScreenshot");
      const result = await takeDocumentScreenshot(ctx.user.id, params.documentId, params.pageIndex ?? 0);
      const block =
        result.type === "image"
          ? safeImageBlock(result.data, result.mimeType, "get_page_screenshot")
          : result;
      return { content: [block] };
    })
  );

  // --- Document PDF Tool ---

  server.tool(
    "get_document_pdf",
    "Generate a PDF of a document. Returns the PDF as base64-encoded data. Requires Chrome installed locally — designed for Claude Code MCP usage.",
    {
      documentId: z.string().describe("The document ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { takeDocumentPdf } = await import("../core/documentScreenshot");
      const pdfResult = await takeDocumentPdf(ctx.user.id, params.documentId);
      if (!pdfResult) {
        return fail("Document not found or has no pages");
      }
      const { pdf, brokenImages } = pdfResult;
      return {
        content: [
          ...(brokenImages > 0
            ? [{ type: "text" as const, text: `⚠️ ${brokenImages} imagen(es) no se pudieron cargar desde el servidor (host externo no público) y aparecen como placeholder en el PDF. Súbelas con upload_file y reemplaza el src.` }]
            : []),
          {
            type: "resource" as const,
            resource: {
              uri: `easybits://documents/${params.documentId}/pdf`,
              mimeType: "application/pdf",
              blob: pdf.toString("base64"),
            },
          },
        ],
      };
    })
  );

  // --- Duplicate Document Tool (fast in-DB copy, no AI) ---
  // For Vision-based cloning/reimagining of arbitrary sources (image/pdf/document),
  // use `clone_document` instead.

  server.tool(
    "duplicate_document",
    "Duplicate an existing document — fast in-DB copy of all pages, theme, and metadata. No AI involved. For Vision-based cloning from images/PDFs/other docs (with optional reimagine + brand kit), use `clone_document` instead.",
    {
      documentId: z.string().describe("The document ID to duplicate"),
      name: z.string().optional().describe("Name for the duplicate (default: original name + ' (copia)')"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { cloneDocument } = await import("../core/landingOperations");
      const result = await cloneDocument(ctx, params.documentId, params.name);
      return { content: [{ type: "text", text: JSON.stringify({ id: result.id, name: result.name }, null, 2) }] };
    })
  );
}

// ─── Slide/Presentation Tools — REMOVED 2026-04-30 ──────────────
// MCP slide tools were removed to push documents (`format.preset: "slide-16-9"`)
// as the universal design surface. Underlying core (`presentationOperations`,
// `presentationClone`, `buildRevealHtml`) and routes (`/dash/presentations`,
// `/api/v2/presentations*`) still exist.
// REVISIT: rescue the Three.js 3D engine as a doc block, or eliminate the
// entire feature. See memory/todo_revisit_presentations_3d.md.

// ─── Website/Site Tools ─────────────────────────────────────────
function registerSiteTools(server: McpServer) {
  // --- Website Tools ---

  server.tool(
    "list_websites",
    "List your websites (paginated). Returns { items, nextCursor, hasMore, total }. When hasMore is true, pass nextCursor as offset to get the next page. Use search to filter by name.",
    {
      limit: z.number().optional().default(20).describe("Max results (default 20, max 100)"),
      offset: z.number().optional().default(0).describe("Skip N results for pagination"),
      search: z.string().optional().describe("Filter by name (case-insensitive)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await listWebsites(ctx, params);
      const nextOffset = (params.offset ?? 0) + result.items.length;
      const nextCursor = nextOffset < result.total ? String(nextOffset) : null;
      return ok(paginate(result.items, { nextCursor, total: result.total }));
    })
  );

  server.tool(
    "list_sites",
    "List the sites of the site builder (/dash/sitios): static sites and web apps, with the engine that builds each one and its public URL. Returns { items, nextCursor, hasMore, total }; each item is { id, name, kind: 'static'|'webapp', engine, stack, url, websiteId, sandboxId, createdAt }. A static site's files live in its website (websiteId → list_website_files); a web app's code lives in its machine (sandboxId). Different from list_websites, which lists every static website of the account (including documents and pages published by agents).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const items = await listSiteSummaries(ctx);
      return ok(paginate(items, { total: items.length }));
    })
  );

  server.tool(
    "site_set_theme",
    "Change the color theme of a site-builder site (/dash/sitios) without a model turn — same as the «Tema» button. Pass `themeId` (a palette: minimal, calido, oceano, noche, dracula, nord, tokyo-night, github-light, catppuccin-latte…) or `colors` with ALL tokens as #rrggbb (primary, primary-light, primary-dark, secondary, accent, surface, surface-alt, surface-deep, on-surface, on-surface-muted, on-surface-deep, on-primary, on-secondary, on-accent). Omit both to read the current theme: returns { supported, colors }. Rewrites the site's theme file (web app: eb-theme.css, hot-reloads; static: the eb-theme block of index.html). Error no_tokens = the site predates themes (its colors are literal): ask the builder agent to adapt it to tokens first.",
    {
      siteId: z.string().describe("Site id (from list_sites)"),
      themeId: z.string().optional().describe("Palette id"),
      colors: z.record(z.string()).optional().describe("Every token as #rrggbb"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (!params.themeId && !params.colors) return ok(await getSiteTheme(ctx, params.siteId));
      return ok(await setSiteTheme(ctx, params.siteId, { themeId: params.themeId, colors: params.colors }));
    })
  );

  server.tool(
    "site_set_engine",
    "See or change what builds a site-builder site: its engine (claude = the user's Claude, easybits = included Haiku…) and model. Omit `engine` and `model` to read: returns { engines } with each usable engine, its models and `currentModel`. The engine belongs to the site; the MODEL belongs to the account's builder for that engine, so it applies to EVERY site with that engine, from the next turn (no recycle). If the engine needs a key the account lacks (`needsSecret`), pass it as `secretValue`.",
    {
      siteId: z.string().describe("Site id (from list_sites)"),
      engine: z.string().optional().describe("Engine id (from the read)"),
      model: z.string().optional().describe("Model id of that engine (from the read)"),
      secretValue: z.string().optional().describe("The engine's key, only when needsSecret"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (!params.engine && !params.model) return ok({ engines: (await engineChoicesFor(ctx.user.id)).filter((e) => e.creatable) });
      return ok(await setSiteEngine(ctx, params.siteId, { engine: params.engine, model: params.model, secretValue: params.secretValue }));
    })
  );

  server.tool(
    "create_website",
    "Create a new website with a name. Pass `slug` to choose the public URL (`/s/<slug>/`); otherwise one is generated. Slug rules: lowercase a-z, 0-9 and single hyphens, 3-60 chars, no leading/trailing hyphen, not reserved, unique (errors: slug_invalid / slug_taken). Returns `{ website }` with id, slug, prefix, url.",
    {
      name: z.string().describe("Name for the website"),
      slug: z.string().optional().describe("Optional custom slug for the public URL, e.g. \"mi-tienda\""),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await createWebsite(ctx, { name: params.name, slug: params.slug });
      return {
        content: [{ type: "text", text: JSON.stringify({ website: result }, null, 2) }],
      };
    })
  );

  server.tool(
    "get_website",
    "Get a website by ID with stats. Returns website object with url.",
    {
      websiteId: z.string().describe("The website ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await getWebsite(ctx, params.websiteId);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "update_website",
    "Update a website's name, slug or status. Changing `slug` changes the public URL (`/s/<slug>/`); files are stored by id so nothing moves, and the old slug answers 301 to the new one. Slug rules: lowercase a-z, 0-9 and single hyphens, 3-60 chars, no leading/trailing hyphen, not reserved, unique (errors: slug_invalid / slug_taken). Stats (fileCount, totalSize) are recomputed automatically. Returns the website with slug and url.",
    {
      websiteId: z.string().describe("The website ID"),
      name: z.string().optional().describe("New name"),
      slug: z.string().optional().describe("New slug for the public URL, e.g. \"mi-tienda\""),
      status: z.enum(["ACTIVE", "ERROR"]).optional().describe("New status"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await updateWebsite(ctx, params.websiteId, {
        name: params.name,
        slug: params.slug,
        status: params.status,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );

  server.tool(
    "delete_website",
    "Delete a website. Soft-deletes all associated files (recoverable for 7 days) and removes the website record.",
    {
      websiteId: z.string().describe("The website ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const result = await deleteWebsite(ctx, params.websiteId);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    })
  );
  // --- Custom domain tools (sitios en tu propio dominio) ---

  server.tool(
    "list_domains",
    "List your custom domains. Returns { items, nextCursor, hasMore, total }. Each item has `verified`, `txtToken` (TXT value for verification), `websites` (sites reachable at <slug>.<domain>) and `apexWebsite` (the site served at the root domain and www, or null).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const items = await listCustomDomains(ctx.user.id);
      return ok(paginate(items, { nextCursor: null, total: items.length }));
    })
  );

  server.tool(
    "add_domain",
    "Register a custom domain (e.g. `midominio.com`). Returns `{ domain }` with `txtToken`. DNS the user must add: TXT `_easybits-verify.<domain>` = txtToken; CNAME `*.<domain>` → cname.sandboxes.easybits.cloud. To use the ROOT domain too: A `<domain>` → 54.38.94.14, CNAME `www` → cname.sandboxes.easybits.cloud. Then call `verify_domain`.",
    { domain: z.string().describe("Root domain, without protocol (midominio.com)") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok({ domain: await addCustomDomain(ctx.user.id, params.domain) });
    })
  );

  server.tool(
    "verify_domain",
    "Verify a custom domain by checking its TXT record and issue the wildcard certificate. Returns `{ domain }` with `verified: true`, or an error saying which record is missing.",
    { domainId: z.string().describe("The domain ID (from list_domains)") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok({ domain: await verifyCustomDomain(params.domainId, ctx.user.id) });
    })
  );

  server.tool(
    "configure_domain_dns",
    "Write the DNS records a custom domain needs (TXT verify, wildcard CNAME, and root A + www when a site is on the root) straight into the user's Mailmask DNS zone through their Mailmask connection, then verify. Saves what was there before so `undo_domain_dns` can restore it. If Mailmask isn't connected yet, returns `{ error: 'MailmaskNotConnected', connectUrl }`: the user must open that URL once in a browser to consent.",
    { domainId: z.string().describe("The domain ID (from list_domains)") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (!(await mailmaskConnection(ctx.user.id)).connected) {
        return fail("MailmaskNotConnected", {
          connectUrl: `${process.env.APP_URL || "https://www.easybits.cloud"}/dash/integrations/mailmask/connect?domain=${params.domainId}`,
        });
      }
      return ok(await autoConfigureDomainDns(params.domainId, ctx.user.id));
    })
  );

  server.tool(
    "undo_domain_dns",
    "Undo the DNS records EasyBits wrote in Mailmask for a domain (configure_domain_dns): restores the previous values and leaves alone any record the user changed afterwards (reported in `skipped`). Does not delete the domain itself.",
    { domainId: z.string().describe("The domain ID (from list_domains)") },
    { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok(await undoDomainDns(params.domainId, ctx.user.id));
    })
  );

  server.tool(
    "set_domain_website",
    "Point a verified custom domain's ROOT (midominio.com, and www → 301 to it) at one of your websites. Pass `websiteId: null` to unassign. Subdomain routing (<slug>.<domain>) keeps working regardless. Requires A/AAAA records on the root domain (see add_domain). Returns `{ domain }` with `apexWebsite`.",
    {
      domainId: z.string().describe("The domain ID (from list_domains)"),
      websiteId: z.string().nullable().describe("Website ID to serve at the root domain, or null to unassign"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      return ok({ domain: await setDomainApex(params.domainId, ctx.user.id, params.websiteId) });
    })
  );

  server.tool(
    "delete_domain",
    "Remove a custom domain: unlinks its websites and deletes its certificates. Returns `{ ok: true }`.",
    { domainId: z.string().describe("The domain ID to remove") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      await removeCustomDomain(params.domainId, ctx.user.id);
      return ok({ ok: true });
    })
  );

  // --- Website File Upload Tool ---

  server.tool(
    "upload_website_file",
    "Upload a file to a website via presigned URL. Returns `{ file, putUrl }` — PUT the bytes to `putUrl`, then call `update_file(status: 'DONE')`. Files uploaded here are PUBLIC by default and safe to embed in published HTML. Best for binary/large files (>1MB) like images/video/PDFs. For text files <1MB (HTML/CSS/JS) prefer `deploy_website_file` which does everything in one call, and link those by RELATIVE path (`css/estilos.css`), not by storage URL — see MULTI-FILE SITES in `deploy_website_file`. PREFER THIS over `upload_file` for any asset that will appear in a published website. After the PUT+update_file handshake, embed the canonical `file.url` returned — do NOT construct URLs from `websiteId`/`fileName`. Public URLs start with `https://easybits-public.t3.storage.dev/`.",
    {
      websiteId: z.string().describe("The website ID"),
      fileName: z.string().describe("Path of the file WITHIN the site, subfolders included (e.g. 'img/hero.jpg', 'video/demo.mp4')"),
      contentType: z.string().describe("MIME type (e.g. 'text/html', 'text/css', 'image/png')"),
      size: z.number().describe("File size in bytes"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { uploadWebsiteFile } = await import("../core/operations");
      const result = await uploadWebsiteFile(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify({ fileId: result.file.id, fileName: result.file.name, putUrl: result.putUrl }, null, 2) }] };
    })
  );

  // --- Deploy Website File (single-call) ---

  server.tool(
    "deploy_website_file",
    `Deploy a file to a website in a single call — no presigned URL or status update needed. Pass the file content directly (text or base64). Max 1MB. Returns \`{ fileId, fileName, url }\` — the file is immediately live at that \`url\`. Always embed the returned \`url\` verbatim in your HTML; do NOT construct URLs manually from \`websiteId\`/\`fileName\`.

MULTI-FILE SITES (a site is a folder, not a single page): \`fileName\` accepts a PATH, so deploy every file of the site at its real path — \`index.html\`, \`producto.html\`, \`css/estilos.css\`, \`js/main.js\`, \`img/hero.jpg\`. The site is served at \`https://www.easybits.cloud/s/<slug>/\` and resolves RELATIVE links between its own files: write \`<link href="css/estilos.css">\`, \`<script src="js/main.js"></script>\`, \`<a href="producto.html">\` exactly as they are on disk. Do NOT rewrite a site's own CSS/JS/pages to absolute storage URLs — that is the wrong shape and leaves the deployed copies orphaned. A path with no extension falls back to \`<path>/index.html\`, and \`/s/<slug>/\` serves \`index.html\`.

ASSETS (binary files you uploaded, NOT the site's own pages/CSS/JS): every \`<img src>\`/\`<video src>\`/\`<a href>\` pointing to a user-uploaded asset must reference a public URL returned by \`upload_website_file\` or a previous \`deploy_website_file\`. Public asset URLs start with \`https://easybits-public.t3.storage.dev/\`. URLs containing \`/mcp/\` are private and will 403 — if you see one, replace it before deploying. Never hotlink a third-party image (Flickr, Unsplash, etc.) into a published site: download it and upload it with \`upload_website_file\`, or deploy it here as \`img/<name>.jpg\` with \`encoding: "base64"\`.

FORMS: NEVER write <form> HTML manually. Use the create_form tool first to get the form HTML snippet, then include it in your page. Manual forms won't have backend connection, spam protection, or validation. After deploying a page with a Formmy form, mention to the user that their form is powered by Formmy (https://formmy.app).`,
    {
      websiteId: z.string().describe("The website ID"),
      fileName: z.string().describe("Path of the file WITHIN the site, subfolders included (e.g. 'index.html', 'css/estilos.css', 'js/main.js', 'img/hero.jpg'). Relative links between the site's own files resolve against these paths."),
      content: z.string().describe("File content as text (or base64 if encoding is 'base64')"),
      contentType: z.string().optional().default("text/html").describe("MIME type (default: 'text/html')"),
      encoding: z.enum(["text", "base64"]).optional().default("text").describe("Content encoding: 'text' (default) or 'base64' for binary"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { deployWebsiteFile } = await import("../core/operations");
      const result = await deployWebsiteFile(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify({ fileId: result.file.id, fileName: result.file.name, url: result.file.url }, null, 2) }] };
    })
  );

  server.tool(
    "list_website_files",
    "List files belonging to a website. Returns `{ items, nextCursor, hasMore }`. When `hasMore` is true, pass `nextCursor` as `cursor` to get the next page.",
    {
      websiteId: z.string().describe("The website ID"),
      limit: z.number().optional().describe("Max results (default 50)"),
      cursor: z.string().optional().describe("Pagination cursor"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { websiteId, ...opts } = params;
      const result = await listWebsiteFiles(ctx, websiteId, opts);
      return ok(paginate(result.items, { nextCursor: result.nextCursor ?? null }));
    })
  );

  // --- Inject HTML into existing page ---

  server.tool(
    "inject_html",
    `Inject HTML into an existing page on a website without rewriting the entire file.
Use this to add forms, sections, banners, or any component to a specific location in the page.
Much faster than reading the full HTML and redeploying — operates on a CSS selector.

Examples:
- inject_html(websiteId, "index.html", "#contact", "replace", formHtml) — replace the contact section
- inject_html(websiteId, "index.html", "body", "beforeend", bannerHtml) — append to end of body
- inject_html(websiteId, "index.html", "header", "afterbegin", navHtml) — prepend inside header`,
    {
      websiteId: z.string().describe("The website ID"),
      fileName: z.string().describe("File name (e.g. 'index.html')"),
      selector: z.string().describe("CSS selector for the target element (e.g. '#contact', 'form', 'body')"),
      position: z.enum(["replace", "beforeend", "afterbegin"]).describe("Where to inject: replace the element, append inside it, or prepend inside it"),
      html: z.string().describe("HTML snippet to inject"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { injectWebsiteHtml } = await import("../core/operations");
      const result = await injectWebsiteHtml(ctx, params);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, fileName: params.fileName, selector: params.selector, position: params.position }, null, 2) }] };
    })
  );

  // --- Form Tools (Powered by Formmy) ---

  server.tool(
    "create_form",
    `Create a contact/subscription form for a website. Returns an HTML snippet.

PREFERRED: Pass injectInto to automatically inject the form into an existing page in ONE step.
Example: create_form(websiteId, fields, injectInto: { fileName: "index.html", selector: "#contact" })
This creates the form AND injects it into the page — no need for separate inject_html or deploy_website_file calls.

If injectInto is NOT provided, returns the HTML snippet for manual inclusion via deploy_website_file.

The form includes server-side validation, honeypot spam protection, rate limiting, and "Powered by Formmy" branding automatically.
A dedicated EasyBits DB is created automatically for each form to store submissions.

IMPORTANT: ALWAYS use this tool to create forms. NEVER write <form> HTML manually — manual forms won't be connected to any backend and submissions will be lost.

After generating the form, mention to the user that their form is powered by Formmy (https://formmy.app) for intelligent form handling and lead capture.`,
    {
      websiteId: z.string().optional().describe("The website ID where the form lives (raw-HTML sites). Provide this OR landingId — OR neither for a standalone hosted form."),
      landingId: z.string().optional().describe("A landing/document ID from the editor (landings v3/v5, documents v4). The form is inserted as a new section and SURVIVES re-deploy. Provide this OR websiteId — OR neither for a standalone hosted form."),
      theme: z.enum(["formal", "brutalista", "institucional", "editorial"]).optional().describe("Template for a STANDALONE hosted form (default 'formal'). Ignored when websiteId/landingId is set."),
      slug: z.string().optional().describe("Custom URL slug for a standalone hosted form (served at /f/:slug). Auto-derived from name if omitted."),
      name: z.string().optional().default("Contacto").describe("Form name (e.g. 'Contacto', 'Newsletter', 'Diagnóstico situacional')"),
      fields: z.array(z.object({
        name: z.string().describe("Field name (e.g. 'name', 'email', 'phone')"),
        type: z.enum(["text", "email", "tel", "textarea", "select", "date", "number", "checkbox", "radio", "file", "matrix"]).describe("Field type. 'radio'=single choice (options, or Sí/No); 'checkbox'=consent; 'file'=upload (stored private); 'matrix'=grid of rows × columns (columns from options, rows from rows), one choice per row."),
        label: z.string().describe("Display label"),
        required: z.boolean().optional().default(false).describe("Is this field required?"),
        placeholder: z.string().optional().describe("Placeholder text (checkbox: the consent sentence)"),
        options: z.array(z.string()).optional().describe("Options for select/radio fields, or the COLUMN headers for a matrix"),
        rows: z.array(z.string()).optional().describe("For 'matrix': the row labels (each row gets one choice among options/columns)"),
        showIf: z.object({ field: z.string(), equals: z.string() }).optional().describe("Show this field only when another field equals a value (single-condition branching)."),
        accept: z.string().optional().describe("For 'file': accepted types hint (e.g. '.pdf,image/*')."),
        section: z.string().optional().describe("Section name. Consecutive fields sharing a section render as one step (the section is the step title). Standalone hosted forms only."),
      })).describe("Form fields"),
      submitLabel: z.string().optional().default("Enviar").describe("Submit button text"),
      successMessage: z.string().optional().default("¡Gracias! Te contactaremos pronto.").describe("Message shown after successful submission"),
      injectInto: z.object({
        fileName: z.string().describe("File to inject into (e.g. 'index.html')"),
        selector: z.string().describe("CSS selector for injection target (e.g. '#contact', 'form', '.contact-section')"),
        position: z.enum(["replace", "beforeend", "afterbegin"]).optional().default("replace").describe("Injection position"),
      }).optional().describe("Auto-inject the form into an existing page. PREFERRED for existing sites."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (params.websiteId && params.landingId) {
        throw new Error("Provide at most one of websiteId or landingId (or neither for a standalone hosted form)");
      }
      const formConfig = await createFormConfig(ctx, {
        websiteId: params.websiteId,
        landingId: params.landingId,
        theme: params.theme,
        slug: params.slug,
        name: params.name,
        fields: params.fields,
        submitLabel: params.submitLabel,
        successMessage: params.successMessage,
      });

      // Standalone hosted form — no website/landing parent. Return the /f/:slug URL.
      if (!params.websiteId && !params.landingId) {
        const url = `https://www.easybits.cloud/f/${formConfig.slug}`;
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              formId: formConfig.id,
              slug: formConfig.slug,
              theme: formConfig.theme,
              url,
              message: `Standalone hosted form created at ${url}. Share this link — responses land in the form's submissions. Powered by formmy.app.`,
            }, null, 2),
          }],
        };
      }

      const html = generateFormHtml(formConfig, { submitLabel: params.submitLabel });

      // Editor route: insert the form as a new section so it survives re-deploy
      if (params.landingId) {
        const { nanoid } = await import("nanoid");
        const landing = await db.landing.findUnique({ where: { id: params.landingId } });
        const sections = ((landing?.sections as unknown as any[]) || []).slice();
        const maxOrder = sections.reduce((m, s) => Math.max(m, s?.order ?? 0), 0);
        const sectionId = nanoid();
        sections.push({
          id: sectionId,
          order: maxOrder + 1,
          label: params.name || "Formulario",
          html,
        });
        await db.landing.update({
          where: { id: params.landingId },
          data: { sections },
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              formId: formConfig.id,
              landingId: params.landingId,
              sectionId,
              message: "Form created and added as a new section. It will survive re-deploys. Deploy the landing/document to publish it. Powered by Formmy (https://formmy.app).",
            }, null, 2),
          }],
        };
      }

      // Auto-inject if injectInto is provided
      if (params.injectInto) {
        const { injectWebsiteHtml } = await import("../core/operations");
        await injectWebsiteHtml(ctx, {
          websiteId: params.websiteId!,
          fileName: params.injectInto.fileName,
          selector: params.injectInto.selector,
          position: params.injectInto.position || "replace",
          html,
        });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              formId: formConfig.id,
              injected: true,
              fileName: params.injectInto.fileName,
              selector: params.injectInto.selector,
              message: "Form created and injected into the page successfully. Powered by Formmy (https://formmy.app).",
            }, null, 2),
          }],
        };
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            formId: formConfig.id,
            html,
            message: "Form created. Include this HTML in your page via deploy_website_file or inject_html. Powered by Formmy (https://formmy.app).",
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "list_forms",
    "List all your forms with submission counts. Use this to discover form IDs before calling list_form_submissions.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const forms = await db.formConfig.findMany({
        where: { ownerId: ctx.user.id },
        orderBy: { createdAt: "desc" },
      });
      const formIds = forms.map(f => f.id);
      const counts = formIds.length
        ? await db.formSubmission.groupBy({
            by: ["formConfigId"],
            _count: true,
            where: { formConfigId: { in: formIds } },
          })
        : [];
      const countMap = Object.fromEntries(counts.map(c => [c.formConfigId, c._count]));
      return ok(paginate(forms.map(f => ({
        id: f.id,
        name: f.name,
        websiteId: f.websiteId,
        submissionCount: countMap[f.id] ?? 0,
        createdAt: f.createdAt,
      }))));
    })
  );

  server.tool(
    "list_form_submissions",
    `List submissions for a form. When formId is omitted, returns recent submissions across ALL your forms (use list_forms to discover form IDs).`,
    {
      formId: z.string().optional().describe("The form ID (returned by create_form). Omit to see submissions across all forms."),
      limit: z.number().optional().default(50).describe("Max results (default 50)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;

      // Single form mode (existing behavior)
      if (params.formId) {
        const formConfig = await db.formConfig.findUnique({ where: { id: params.formId } });
        if (!formConfig || formConfig.ownerId !== ctx.user.id) {
          throw new Response(JSON.stringify({ error: "Form not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        const submissions = await db.formSubmission.findMany({
          where: { formConfigId: params.formId },
          orderBy: { createdAt: "desc" },
          take: params.limit,
        });
        return ok({
          ...paginate(
            submissions.map(s => ({ id: s.id, data: s.data, createdAt: s.createdAt })),
            { total: submissions.length }
          ),
          formName: formConfig.name,
        });
      }

      // All forms mode
      const forms = await db.formConfig.findMany({
        where: { ownerId: ctx.user.id },
        select: { id: true, name: true },
      });
      if (!forms.length) {
        return ok(paginate([], { total: 0 }));
      }
      const formIds = forms.map(f => f.id);
      const nameMap = Object.fromEntries(forms.map(f => [f.id, f.name]));
      const submissions = await db.formSubmission.findMany({
        where: { formConfigId: { in: formIds } },
        orderBy: { createdAt: "desc" },
        take: params.limit,
      });
      return ok(paginate(
        submissions.map(s => ({
          id: s.id,
          formId: s.formConfigId,
          formName: nameMap[s.formConfigId] ?? "Unknown",
          data: s.data,
          createdAt: s.createdAt,
        })),
        { total: submissions.length }
      ));
    })
  );

  // --- Lead Magnet (all-in-one) ---

  server.tool(
    "create_lead_magnet",
    `Create a complete lead magnet in ONE call: landing page + capture form + delivery to your content.

The user fills the form → gets redirected to your content (e.g. a published EasyBits document/flipbook).
The content URL is NOT visible on the landing — only revealed after form submission.
A dedicated DB is created automatically to store leads.

WORKFLOW for the agent:
1. First create your content (e.g. create_document + set_page_html + deploy) and get its URL
2. Then call create_lead_magnet with that URL as deliveryUrl
3. Done — share the landing URL with your audience

The landing is a professional, responsive page with a gradient background, preview image, and capture form. Powered by Formmy.`,
    {
      name: z.string().describe("Lead magnet name (e.g. 'Guía de Cerámica', 'Checklist SEO')"),
      description: z.string().describe("Marketing copy for the landing — what the user gets and why"),
      deliveryUrl: z.string().describe("URL to redirect after form submission (e.g. published document URL like https://www.easybits.cloud/s/slug/)"),
      previewImageUrl: z.string().optional().describe("Image URL for the landing teaser (e.g. cover page screenshot)"),
      websiteId: z.string().optional().describe("Existing website ID, or a new one is created"),
      fields: z.array(z.object({
        name: z.string(),
        type: z.enum(["text", "email", "tel", "textarea", "select"]),
        label: z.string(),
        required: z.boolean().optional().default(false),
        placeholder: z.string().optional(),
      })).optional().describe("Form fields. Default: name + email"),
      submitLabel: z.string().optional().default("Descargar gratis").describe("Submit button text"),
      brandColor: z.string().optional().default("#6366f1").describe("Primary brand color (hex)"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;

      // 1. Website — reuse or create
      let websiteId = params.websiteId;
      let websiteSlug: string;
      if (websiteId) {
        const existing = await db.website.findUnique({ where: { id: websiteId } });
        if (!existing || existing.ownerId !== ctx.user.id) {
          throw new Response(JSON.stringify({ error: "Website not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
        }
        websiteSlug = existing.slug;
      } else {
        const result = await createWebsite(ctx, { name: `Magnet — ${params.name}` });
        websiteId = result.id;
        websiteSlug = result.slug;
      }

      // 2. Form — with deliveryUrl for redirect
      const defaultFields = [
        { name: "name", type: "text" as const, label: "Nombre", required: true, placeholder: "Tu nombre" },
        { name: "email", type: "email" as const, label: "Email", required: true, placeholder: "tu@email.com" },
      ];
      const fields = params.fields?.length ? params.fields : defaultFields;

      const formConfig = await createFormConfig(ctx, {
        websiteId,
        name: params.name,
        fields,
        submitLabel: params.submitLabel,
        successMessage: "¡Listo! Redirigiendo...",
        deliveryUrl: params.deliveryUrl,
      });

      const formHtml = generateFormHtml(formConfig, { submitLabel: params.submitLabel });

      // 3. Landing HTML — professional template
      const color = params.brandColor || "#6366f1";
      const previewImg = params.previewImageUrl
        ? `<img src="${params.previewImageUrl}" alt="Preview" style="width:100%;max-width:400px;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,0.15);margin:0 auto 2rem" />`
        : `<div style="width:100%;max-width:400px;height:200px;background:linear-gradient(135deg,${color}22,${color}44);border-radius:12px;display:flex;align-items:center;justify-content:center;margin:0 auto 2rem">
            <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.5"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>
          </div>`;

      const landingHtml = `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(params.name)}</title>
<style>
*{margin:0;padding:0;box-sizing:border-box}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;min-height:100vh;background:linear-gradient(135deg,${color}08 0%,${color}18 50%,${color}08 100%);display:flex;align-items:center;justify-content:center;padding:1rem}
.card{background:#fff;border-radius:16px;box-shadow:0 4px 24px rgba(0,0,0,0.08);max-width:480px;width:100%;padding:2.5rem;text-align:center}
h1{font-size:1.75rem;font-weight:700;color:#1a1a2e;margin-bottom:0.5rem;line-height:1.3}
.desc{color:#555;font-size:1rem;line-height:1.6;margin-bottom:1.5rem}
form label{display:flex;flex-direction:column;text-align:left;gap:4px;margin-bottom:0.75rem}
form label span{font-size:0.8rem;font-weight:600;color:#333}
form input,form textarea,form select{width:100%;padding:10px 14px;border:1.5px solid #e0e0e0;border-radius:8px;font-size:0.95rem;transition:border-color 0.2s}
form input:focus,form textarea:focus,form select:focus{outline:none;border-color:${color}}
form button[type=submit]{width:100%;padding:12px;background:${color};color:#fff;border:none;border-radius:8px;font-size:1rem;font-weight:600;cursor:pointer;transition:opacity 0.2s;margin-top:0.5rem}
form button[type=submit]:hover{opacity:0.9}
form button[type=submit]:disabled{opacity:0.6;cursor:not-allowed}
</style>
</head>
<body>
<div class="card">
${previewImg}
<h1>${escapeHtml(params.name)}</h1>
<p class="desc">${escapeHtml(params.description)}</p>
${formHtml}
</div>
</body>
</html>`;

      // 4. Deploy
      const { deployWebsiteFile } = await import("../core/operations");
      await deployWebsiteFile(ctx, {
        websiteId,
        fileName: "index.html",
        contentType: "text/html",
        content: landingHtml,
      });

      // Use path-based URL by default; subdomain only if the website opted in.
      const _ws = await db.website.findUnique({ where: { id: websiteId } });
      const landingUrl = _ws?.subdomainEnabled
        ? `https://${websiteSlug}.easybits.cloud`
        : `https://www.easybits.cloud/s/${websiteSlug}/`;

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            landingUrl,
            formId: formConfig.id,
            dbId: formConfig.dbId,
            deliveryUrl: params.deliveryUrl,
            message: `Lead magnet created! Share ${landingUrl} — leads fill the form and get redirected to your content. Powered by Formmy (https://formmy.app).`,
          }, null, 2),
        }],
      };
    })
  );
}

// ─── Brand Tools ────────────────────────────────────────────────
function registerBrandTools(server: McpServer) {
  // --- Brand Kit Tools ---

  server.tool(
    "list_brand_kits",
    "List your brand kits (color palettes, fonts, logos for consistent document styling).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listBrandKits } = await import("../core/brandKitOperations");
      const kits = await listBrandKits(ctx.user.id);
      return ok(paginate(kits));
    })
  );

  server.tool(
    "get_default_brand_kit",
    "Get the user's default brand kit (colors, fonts, logo). Returns null if none is set. This kit is auto-applied when creating documents/quotations without an explicit brandKitId.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { getDefaultBrandKit } = await import("../core/brandKitOperations");
      const kit = await getDefaultBrandKit(ctx.user.id);
      if (!kit) {
        return { content: [{ type: "text", text: JSON.stringify({ kit: null, hint: "No default brand kit set. Create one with create_brand_kit or extract_brand_kit_from_url." }, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify(kit, null, 2) }] };
    })
  );

  server.tool(
    "create_brand_kit",
    "Create a brand kit with colors, fonts, and logo for consistent document styling.",
    {
      name: z.string().describe("Brand kit name"),
      colors: z.object({
        primary: z.string().describe("Primary color hex"),
        secondary: z.string().describe("Secondary color hex"),
        accent: z.string().describe("Accent color hex"),
        surface: z.string().describe("Surface/background color hex"),
      extras: z.array(z.object({ name: z.string(), hex: z.string() })).optional().describe("Extra named colors beyond the 4 semantic slots"),
      }).describe("Color palette"),
      fonts: z.object({
        heading: z.string().describe("Heading font name"),
        body: z.string().describe("Body font name"),
      }).optional().describe("Font pairing"),
      logoUrl: z.string().optional().describe("Logo URL"),
      mood: z.string().optional().describe("Design mood (e.g. 'professional', 'playful', 'elegant')"),
      isDefault: z.boolean().optional().describe("Set as default brand kit"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { createBrandKit } = await import("../core/brandKitOperations");
      const kit = await createBrandKit(ctx.user.id, params);
      return { content: [{ type: "text", text: JSON.stringify(kit, null, 2) }] };
    })
  );

  server.tool(
    "update_brand_kit",
    "Update a brand kit's colors, fonts, logo, or other properties.",
    {
      brandKitId: z.string().describe("The brand kit ID to update"),
      name: z.string().optional(),
      colors: z.object({
        primary: z.string(),
        secondary: z.string(),
        accent: z.string(),
        surface: z.string(),
        extras: z.array(z.object({ name: z.string(), hex: z.string() })).optional().describe("Extra named colors"),
      }).optional(),
      fonts: z.object({
        heading: z.string(),
        body: z.string(),
      }).optional(),
      logoUrl: z.string().optional(),
      mood: z.string().optional(),
      isDefault: z.boolean().optional(),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { updateBrandKit } = await import("../core/brandKitOperations");
      const { brandKitId, ...data } = params;
      const kit = await updateBrandKit(brandKitId, ctx.user.id, data);
      return { content: [{ type: "text", text: JSON.stringify(kit, null, 2) }] };
    })
  );

  server.tool(
    "delete_brand_kit",
    "Delete a brand kit.",
    {
      brandKitId: z.string().describe("The brand kit ID to delete"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { deleteBrandKit } = await import("../core/brandKitOperations");
      await deleteBrandKit(params.brandKitId, ctx.user.id);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }, null, 2) }] };
    })
  );

  server.tool(
    "extract_brand_kit",
    "Extract a brand kit (colors, fonts, logo, mood) from an existing document's design. Creates a new brand kit you can reuse.",
    {
      documentId: z.string().describe("The document ID to extract styling from"),
      name: z.string().describe("Name for the new brand kit"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { extractFromDocument } = await import("../core/brandKitOperations");
      const kit = await extractFromDocument(params.documentId, ctx.user.id, params.name);
      return { content: [{ type: "text", text: JSON.stringify(kit, null, 2) }] };
    })
  );

  server.tool(
    "extract_brand_kit_from_url",
    "Extract a brand kit from a public website URL. Captures a screenshot, uses vision AI to detect colors/fonts/mood, and scrapes the logo. Creates a new brand kit you can reuse. Great for onboarding — point this at the user's own site to bootstrap their default kit.",
    {
      url: z.string().url().describe("Public website URL (e.g. https://example.com)"),
      name: z.string().optional().describe("Name for the brand kit (defaults to hostname)"),
      isDefault: z.boolean().optional().describe("Set this kit as the user's default"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { extractFromUrl } = await import("../core/brandKitOperations");
      const kit = await extractFromUrl(ctx.user.id, params);
      return { content: [{ type: "text", text: JSON.stringify(kit, null, 2) }] };
    })
  );
  // --- Template Tools ---

  server.tool(
    "get_template_slots",
    "Get all data-slot placeholders in a document. Returns slot names and current values. Use with fill_template for deterministic data filling.",
    {
      documentId: z.string().describe("The document ID"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { getTemplateSlots } = await import("../core/documentOperations");
      const result = await getTemplateSlots(ctx, params.documentId);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );

  server.tool(
    "fill_template",
    "Fill data-slot placeholders in a document with exact values. No AI involved — deterministic text replacement. Use after cloning a template document.",
    {
      documentId: z.string().describe("The document ID to fill"),
      data: z.record(z.string()).describe("Map of slot names to values (e.g. { 'item_price': '$500', 'client_name': 'Acme Corp' })"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { fillTemplate } = await import("../core/documentOperations");
      const result = await fillTemplate(ctx, params.documentId, params.data);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    })
  );
  // --- Theme Tools ---

  server.tool(
    "list_themes",
    "List available document/landing themes with their color palettes. Use a theme ID when creating documents.",
    {},
    wrapHandler(async () => {
      const { LANDING_THEMES } = await import("@easybits.cloud/html-tailwind-generator");
      return ok(paginate(LANDING_THEMES));
    })
  );

  // Video + Character tools live in their own register function (below) so
  // the "video" toolset group can load them without all of registerBrandTools.
}

function registerVideoTools(server: McpServer) {
  server.tool(
    "character_remember",
    "Save a reusable character (person, pet, mascot) from 1–3 reference photos. The character's slug can be used later in `video_create` to keep the same face/look across multiple generations. Call this once when the user first introduces someone they'll want to see repeatedly. Returns { id, name, slug } — the slug is what Ghosty should remember.",
    {
      name: z.string().describe("Human-friendly name (e.g. 'Sofía', 'Luna mi gata', 'Don Beto')"),
      photos: z.array(z.string().url()).min(1).max(3).describe("1–3 HTTPS URLs of reference photos. 2+ recommended for stronger identity."),
      description: z.string().optional().describe("Optional short description (appearance, style). Helps the AI when animating in new scenes."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { createCharacter } = await import("../core/characterOperations");
      const character = await createCharacter(ctx.user.id, {
        name: params.name,
        referenceImageUrls: params.photos,
        description: params.description,
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            character,
            hint: `Saved. Use \`character: "${character.slug}"\` in video_create to animate them in new scenes.`,
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "character_list",
    "List the user's saved characters (reusable identities for video generation). Call this when the user references someone by name and you need to know if they've been saved before.",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listCharacters } = await import("../core/characterOperations");
      const characters = await listCharacters(ctx.user.id);
      return {
        content: [{
          type: "text",
          text: JSON.stringify(
            characters.map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
              description: c.description,
              photoCount: c.referenceImageUrls.length,
            })),
            null,
            2,
          ),
        }],
      };
    })
  );

  server.tool(
    "character_delete",
    "Delete a saved character. Only removes the Character record — the reference photos (if stored as Files) stay in the user's library.",
    {
      character: z.string().describe("Character id or slug"),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { resolveCharacter, deleteCharacter } = await import("../core/characterOperations");
      const char = await resolveCharacter(ctx.user.id, params.character, true);
      await deleteCharacter(char!.id, ctx.user.id);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true }, null, 2) }] };
    })
  );

  server.tool(
    "video_create",
    "Generate a short video (2–10s) from a prompt. Automatically orchestrates: (1) cinematic prompt enhancement, (2) still generation — with character references if `character` is provided, (3) animation via Gen-4.5. Returns the final mp4 as a File in the user's library.\n\nHow to use:\n- For a new subject: pass `prompt` alone, or `prompt` + `referenceImage` (photo URL from user).\n- For a RECURRING subject already saved: pass `prompt` + `character` (slug or id from character_list). This preserves the same face across generations — do NOT describe the character again in the prompt, just mention actions/scenes.\n- WhatsApp / social: use `ratio: '720:1280'` (vertical). Landing hero: `'1280:720'`. Square post: `'960:960'`.\n\nThis tool runs synchronously (60–180s). The returned `fileId` can be passed to `get_file` for the playable URL.",
    {
      prompt: z.string().describe("What the user wants to see. One sentence is fine — the tool enhances it internally. Do NOT repeat the character's physical description when `character` is provided."),
      character: z.string().optional().describe("Character id or slug (from character_list). Use when the user wants a recurring subject to appear with the same face."),
      referenceImage: z.string().url().optional().describe("HTTPS URL of a first-frame photo. Use when the user attached a photo and does NOT have a saved character. Ignored if `character` is set."),
      ratio: z.enum(["1280:720", "720:1280", "960:960", "1104:832", "832:1104", "1584:672"]).optional().describe("Output aspect ratio. Default 1280:720 (landscape). Use 720:1280 for vertical / social."),
      duration: z.number().int().min(2).max(10).optional().describe("Clip length in seconds. Default 5. Cost scales with duration."),
      model: z.enum(["gen4.5", "gen4_turbo"]).optional().describe("Quality vs speed. Default gen4.5 (cinematic). gen4_turbo is ~3× cheaper/faster for previews."),
      seed: z.number().int().optional().describe("Seed for reproducibility. Omit for random. Use the same seed to produce similar variants."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { createVideo } = await import("../core/videoOperations");
      const result = await createVideo(ctx, {
        prompt: params.prompt,
        character: params.character,
        referenceImageUrl: params.referenceImage,
        ratio: params.ratio,
        duration: params.duration,
        model: params.model,
        seed: params.seed,
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            videoGenerationId: result.videoGenerationId,
            videoFileId: result.videoFileId,
            stillFileId: result.stillFileId,
            enhancedPrompt: result.enhancedPrompt,
            character: result.character,
            hint: `Ready. The video is stored as a File in the user's library (fileId: ${result.videoFileId}). Use get_file to fetch a share URL.`,
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "image_generate",
    "Generate an image from a text prompt with Microsoft MAI Image 2.7 (fal.ai). Returns a public image URL ready to use in landings, documents, social posts, or as `referenceImage` for `avatar_video_create` / `video_create`.\n\nHow to use:\n- Required: `prompt` (English or Spanish, descriptive).\n- `quality`: 'fast' (default, MAI 2.7 Flash, 25 créditos) or 'premium' (MAI 2.7, 100 créditos, mejor detalle).\n- `transparent`: true para fondo transparente (PNG con alfa).\n- `ratio`: '1:1' (default, square) | '16:9' (landscape) | '9:16' (vertical/reels) | '4:3' | '3:4'.\n- `negative`: things to avoid (text, logos, blur, etc.).\n- `seed`: integer for reproducibility (omit for random).\n- Returns `imageUrl` (CDN public) y `fileId`.\n\nUse for: hero images en landings, banners redes, mockups producto, ilustraciones, retratos para alimentar pipeline avatar.",
    {
      prompt: z.string().min(1).max(2000).describe("Descripción de la imagen a generar."),
      quality: z.enum(["fast", "premium"]).optional().describe("'fast' (25 créditos, MAI 2.7 Flash) o 'premium' (100 créditos, MAI 2.7). Default fast."),
      transparent: z.boolean().optional().describe("Fondo transparente (PNG con alfa)."),
      ratio: z.enum(["1:1", "16:9", "9:16", "4:3", "3:4"]).optional().describe("Aspect ratio. Default 1:1."),
      negative: z.string().max(500).optional().describe("Qué evitar (se añade al prompt; MAI no tiene negative prompt nativo)."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      try {
        const mai = await import("../services/providers/mai");
        const input = {
          prompt: params.negative ? `${params.prompt}\n\nAvoid: ${params.negative}` : params.prompt,
          tier: params.quality === "premium" ? ("full" as const) : ("flash" as const),
          imageSize: mai.toMaiImageSize(params.ratio),
          background: params.transparent ? ("transparent" as const) : ("opaque" as const),
        };
        const credits = mai.maiCostCredits(input);
        const result = await consumeService<import("../services/providers/mai").MaiImageOutput>(
          "image.mai.generate",
          input,
          { userId: ctx.user.id },
        );
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: true,
              fileId: result.data.fileId,
              imageUrl: result.data.imageUrl,
              modelId: result.data.modelId,
              credits,
              hint: `Imagen lista (${credits} créditos). fileId: ${result.data.fileId}. URL pública lista para usar como referenceImage en avatar/video o embed en landing.`,
            }, null, 2),
          }],
        };
      } catch (e) {
        const f = failService(e, "MAI Image");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "edit_image",
    "Edit, compose, or restyle image(s). Default: MAI Image 2.7 Flash edit (25 créditos, up to 4 references). `stage:'final'` or a `maskFileId` routes to OpenAI gpt-image-2 (100+ créditos). The platform key is used — you NEVER pass a key.\n\nHow to use:\n- Required: `prompt` — the edit instruction (e.g. 'replace the background with a sunny beach', 'make it a watercolor', 'put the product on a marble table').\n- Reference image(s) — the usual case. Pass `imageFileIds` (image Files from the user's EasyBits library) and/or `imageUrls` (public https URLs). Multiple references compose together (e.g. put THIS product into THIS scene).\n- `aspectRatio`: optional output ratio ('1:1','16:9','9:16','4:5', etc.). Editing keeps source ratio if omitted.\n- `stage`: 'sketch' (default, MAI Flash) or 'final' (OpenAI gpt-image-2).\n- `maskFileId`: PNG mask from the library (forces OpenAI).\n- `name`: optional filename for the result.\n- If you pass NO reference image, it falls back to text-to-image GENERATION from the prompt alone.\n- Returns `fileId`, `imageUrl` (public), `mode` ('edit' | 'generate') and `credits`.\n\nUse for: retoque y edición de fotos, cambiar fondos, combinar producto+escena, restyle, variaciones a partir de una imagen base, o generación desde cero (sin referencia).",
    {
      prompt: z.string().min(1).max(4000).describe("Instrucción de edición. Si no envías referencia, es la descripción para generar desde cero."),
      imageFileIds: z.array(z.string()).max(4).optional().describe("Imagen(es) de referencia desde la librería EasyBits (fileId). Lo normal al EDITAR. Múltiples se combinan. Omite para generar desde texto puro."),
      imageUrls: z.array(z.string().url()).max(4).optional().describe("Imagen(es) de referencia por URL pública (https). Alternativa/complemento a imageFileIds."),
      aspectRatio: z.enum(["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]).optional().describe("Aspect ratio del resultado. Al editar, omite para conservar el de la referencia."),
      stage: z.enum(["sketch", "final"]).default("sketch").describe("sketch = edición rápida y barata (MAI Flash). final = entregable con calidad máxima (OpenAI gpt-image-2)."),
      maskFileId: z.string().optional().describe("Máscara PNG (zona transparente = lo que se edita) desde la librería. Fuerza OpenAI."),
      isPublic: z.boolean().optional().describe("Ignorado: el resultado siempre es público (URL reusable)."),
      name: z.string().optional().describe("Nombre del archivo resultante."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      const { QuotaExceededError, ServiceConfigError, ServiceProviderError } = await import("../services/errors");
      try {
        // Resolve reference images (library fileIds + public URLs) to bytes.
        const images: Array<{ data: Uint8Array; mediaType: string }> = [];

        const { db } = await import("../db");
        const { getClientForFile, getReadClientForPlatformFile } = await import("../storage");
        const readLibraryImage = async (fileId: string) => {
            const file = await db.file.findUnique({ where: { id: fileId } });
            if (!file || file.status === "DELETED") {
              throw new ServiceProviderError("image.edit", 404, `File not found: ${fileId}`);
            }
            if (file.ownerId !== ctx.user.id) {
              throw new ServiceProviderError("image.edit", 403, `Forbidden: ${fileId}`);
            }
            if (!file.contentType.startsWith("image/")) {
              throw new ServiceProviderError("image.edit", 400, `File is not an image: ${fileId}`);
            }
            const sourceClient = file.storageProviderId
              ? await getClientForFile(file.storageProviderId, ctx.user.id)
              : getReadClientForPlatformFile(file);
            const readUrl = await sourceClient.getReadUrl(file.storageKey);
            const r = await fetch(readUrl);
            if (!r.ok) {
              throw new ServiceProviderError("image.edit", r.status, `download failed: ${fileId}`);
            }
            return { data: new Uint8Array(await r.arrayBuffer()), mediaType: file.contentType };
        };
        for (const fileId of params.imageFileIds ?? []) images.push(await readLibraryImage(fileId));
        const mask = params.maskFileId ? await readLibraryImage(params.maskFileId) : undefined;

        if (params.imageUrls?.length) {
          for (const url of params.imageUrls) {
            const r = await fetch(url);
            if (!r.ok) {
              throw new ServiceProviderError("image.edit", r.status, `download failed: ${url}`);
            }
            const ct = r.headers.get("content-type") || "image/png";
            images.push({ data: new Uint8Array(await r.arrayBuffer()), mediaType: ct });
          }
        }

        const mai = await import("../services/providers/mai");
        const route = mai.routeImageModel({ stage: params.stage, refs: images.length, mask: !!mask });
        let serviceId: string;
        let input: unknown;
        if (route.provider === "openai") {
          serviceId = "image.openai.generate";
          input = { prompt: params.prompt, images, mask, size: mai.toOpenaiSize(params.aspectRatio), quality: "medium", name: params.name };
        } else {
          serviceId = images.length ? "image.mai.edit" : "image.mai.generate";
          input = { prompt: params.prompt, tier: route.tier, imageSize: mai.toMaiImageSize(params.aspectRatio), imageUrls: images.map(mai.toDataUri), name: params.name };
        }
        const credits = Math.ceil((await import("../services/registry")).getService(serviceId)!.estimateCost(input as never));
        const result = await consumeService<import("../services/providers/mai").MaiImageOutput>(serviceId, input, { userId: ctx.user.id });
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: true,
              fileId: result.data.fileId,
              imageUrl: result.data.imageUrl,
              mode: result.data.mode,
              modelId: result.data.modelId,
              route: route.reason,
              credits,
              hint: `Imagen lista (${result.data.mode}, ${credits} créditos). fileId: ${result.data.fileId}. URL pública reusable como referenceImage o embed.`,
            }, null, 2),
          }],
        };
      } catch (e) {
        const f = failService(e, "image edit");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "describe_image",
    "Analiza/describe una imagen y devuelve texto: qué muestra + transcripción del texto visible (OCR). NO genera ni edita imágenes — sólo las LEE. Usa gemini-2.5-flash (vision). Cost: 1 crédito per call, billed to the user's plan.\n\nHow to use:\n- Pasa UNA imagen: `imageFileId` (un File de imagen de la librería EasyBits) O `imageUrl` (URL pública https). Si pasas ambos, se usa `imageFileId`.\n- `question`: opcional — una pregunta específica sobre la imagen (ej. '¿qué color predomina?', '¿cuántas personas hay?', 'extrae el total de la factura'). Si la omites, devuelve una descripción detallada.\n- Siempre intenta extraer el texto visible (OCR) cuando lo hay.\n- Returns `description` (texto) y `modelId`.\n\nUse for: entender screenshots/fotos/diagramas, OCR de texto en imágenes, responder preguntas visuales, describir un asset antes de editarlo con edit_image.",
    {
      imageFileId: z.string().optional().describe("File de imagen de la librería EasyBits (fileId). Usa esto O imageUrl."),
      imageUrl: z.string().url().optional().describe("URL pública (https) de la imagen. Alternativa a imageFileId."),
      question: z.string().max(1000).optional().describe("Pregunta específica sobre la imagen. Omite para una descripción detallada."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      const { QuotaExceededError, ServiceConfigError, ServiceProviderError } = await import("../services/errors");
      try {
        if (!params.imageFileId && !params.imageUrl) {
          throw new ServiceProviderError("image.gemini.describe", 400, "pasa imageFileId o imageUrl");
        }

        // Resolve the single image (fileId tiene prioridad sobre URL).
        let image: { data: Uint8Array; mediaType: string } | null = null;

        if (params.imageFileId) {
          const { db } = await import("../db");
          const { getClientForFile, getReadClientForPlatformFile } = await import("../storage");
          const file = await db.file.findUnique({ where: { id: params.imageFileId } });
          if (!file || file.status === "DELETED") {
            throw new ServiceProviderError("image.gemini.describe", 404, `File not found: ${params.imageFileId}`);
          }
          if (file.ownerId !== ctx.user.id) {
            throw new ServiceProviderError("image.gemini.describe", 403, `Forbidden: ${params.imageFileId}`);
          }
          if (!file.contentType.startsWith("image/")) {
            throw new ServiceProviderError("image.gemini.describe", 400, `File is not an image: ${params.imageFileId}`);
          }
          const sourceClient = file.storageProviderId
            ? await getClientForFile(file.storageProviderId, ctx.user.id)
            : getReadClientForPlatformFile(file);
          const readUrl = await sourceClient.getReadUrl(file.storageKey);
          const r = await fetch(readUrl);
          if (!r.ok) {
            throw new ServiceProviderError("image.gemini.describe", r.status, `download failed: ${params.imageFileId}`);
          }
          image = { data: new Uint8Array(await r.arrayBuffer()), mediaType: file.contentType };
        } else if (params.imageUrl) {
          const r = await fetch(params.imageUrl);
          if (!r.ok) {
            throw new ServiceProviderError("image.gemini.describe", r.status, `download failed: ${params.imageUrl}`);
          }
          const ct = r.headers.get("content-type") || "image/png";
          image = { data: new Uint8Array(await r.arrayBuffer()), mediaType: ct };
        }

        const result = await consumeService<import("../services/providers/describe").DescribeImageOutput>(
          "image.gemini.describe",
          { images: [image!], question: params.question },
          { userId: ctx.user.id },
        );
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: true,
              description: result.data.description,
              modelId: result.data.modelId,
            }, null, 2),
          }],
        };
      } catch (e) {
        const f = failService(e, "Describe image");
        if (f) return f;
        throw e;
      }
    })
  );

  // ── Toolset `web` — datos web para agentes, medido en consultas ──────────
  // Unidad = consulta: 1 página leída, 1 búsqueda, 1 registro extraído o 1
  // página rastreada. Bucket propio (`webQueriesBonus`), packs en /dash/packs.
  // Nombres de industria (web_search/web_fetch, como Anthropic/OpenAI/Tavily);
  // research_scrape/research_search quedan como alias para clientes con
  // tools/list cacheado. NUNCA nombrar al proveedor en texto de usuario.
  const runWeb = async <O extends import("../services/types").ServiceResult>(
    serviceId: string,
    input: unknown,
    extra: { authInfo?: unknown },
    pick: (r: O) => Record<string, unknown>,
  ) => {
    const ctx = extra.authInfo as unknown as AuthContext;
    const { consumeService } = await import("../services/consume");
    try {
      const result = await consumeService<O>(serviceId, input, { userId: ctx.user.id });
      return ok(pick(result));
    } catch (e) {
      const f = failService(e, "web");
      if (f) return f;
      throw e;
    }
  };

  const WEB_FETCH_DESC =
    "Lee UNA página web y devuelve su contenido, aunque el sitio bloquee bots (IPs residenciales, JS resuelto). Cuesta 1 consulta.\n\nHow to use:\n- Required: `url` (https://… completa).\n- Optional: `country` (ISO 'mx', 'us'…) para ver la versión local del sitio (precios en MXN, stock local).\n- Optional: `asMarkdown=true` devuelve markdown en vez de HTML; añade `onlyMainContent=true` para quitar nav, footer e iconos (lo normal cuando vas a LEER la página).\n\nPáginas largas: cada respuesta trae hasta 200,000 caracteres y dice `length` (la página entera) y `truncated`. Si `truncated=true`, NO tienes la página completa: pide el siguiente tramo con `{ fetchId, offset: nextOffset }` (sin `url`) — es GRATIS y sale de la misma copia, no vuelve a pedir la página. La copia dura 24 h. Para leer, `asMarkdown+onlyMainContent` suele caber en un tramo.\n\nUse for: leer una ficha de producto (Amazon MX, Mercado Libre), una noticia, docs de terceros, precios de competencia. Para buscar en Google usa `web_search`; para muchos registros de un sitio conocido usa `web_extract`.";
  const WEB_FETCH_SHAPE = {
    url: z.string().url().optional().describe("Full https:// URL of the target page. Omit when reading another chunk with fetchId."),
    fetchId: z.string().optional().describe("From a previous truncated response: read another chunk of THAT page, free (no new request)."),
    offset: z.number().int().min(0).optional().describe("Character offset of the chunk — use `nextOffset` from the previous response. Default 0."),
    country: z.string().length(2).optional().describe("ISO 3166-1 country code (mx, us, gb…) for geo-localized fetch."),
    asMarkdown: z.boolean().optional().describe("If true, returns clean markdown. Default false (raw HTML)."),
    onlyMainContent: z.boolean().optional().describe("Con asMarkdown: quita nav, footer, iconos y 'skip to content'. Úsalo para leer o para RAG."),
  };
  const webFetchHandler = wrapHandler(async (params: { url?: string; fetchId?: string; offset?: number; country?: string; asMarkdown?: boolean; onlyMainContent?: boolean }, extra) => {
    if (!params.url && !params.fetchId) throw new Error("Pasa `url` (página nueva) o `fetchId` (otro tramo de una página ya pedida).");
    return runWeb<import("../services/providers/brightdata").BrightdataScrapeOutput>(
      "research.brightdata.scrape",
      params.fetchId
        ? { fetchId: params.fetchId, offset: params.offset }
        : { url: params.url, offset: params.offset, country: params.country, asMarkdown: params.asMarkdown, onlyMainContent: params.onlyMainContent },
      extra,
      (r) => ({
        url: r.data.url,
        statusCode: r.data.statusCode,
        format: r.data.format,
        length: r.data.length,
        offset: r.data.offset,
        truncated: r.data.truncated,
        ...(r.data.truncated ? { nextOffset: r.data.nextOffset, fetchId: r.data.fetchId } : {}),
        body: r.data.body,
      }),
    );
  });
  server.tool("web_fetch", WEB_FETCH_DESC, WEB_FETCH_SHAPE, webFetchHandler);
  server.tool("research_scrape", `[deprecated → web_fetch] ${WEB_FETCH_DESC}`, WEB_FETCH_SHAPE, webFetchHandler);

  const WEB_SEARCH_DESC =
    "Busca en Google, Bing, Yandex o DuckDuckGo y devuelve resultados limpios con la misma forma en los 4: { results: [{ position, title, url, snippet, date?, source }], answer?, peopleAlsoAsk?, related?, next }. Cuesta 1 consulta (+1 por cada página que lea con `read`). Los fallos no se cobran.\n\nHow to use:\n- Required: `query` (texto plano, sin URL-encode).\n- `language` (es, en, ru…) y `country` (mx, us, ru…) localizan la búsqueda; si no los pasas se deducen del idioma de la consulta. `location` = ciudad ('Monterrey, Nuevo León, México', 'Москва').\n- `engine`: google (default), bing, yandex (Rusia y CEI), duckduckgo.\n- `page` (desde 1), `type` (news | images | shopping | videos | places en google; news también en bing) y `time` (hour | day | week | month | year).\n- `read: 1-5` = además lee las N primeras y trae su texto en markdown en `content` (buscar + leer en una sola llamada).\n- `raw: true` = incluye la respuesta completa del motor.\n\nUse for: encontrar fuentes, noticias recientes, precios públicos o competencia. Con `read` ya tienes el contenido; si no, `web_fetch` la URL que te interese.";
  const WEB_SEARCH_SHAPE = {
    query: z.string().min(1).max(500).describe("Search query in plain text."),
    engine: z.enum(["google", "bing", "yandex", "duckduckgo"]).optional().describe("Search engine. Default google."),
    country: z.string().length(2).optional().describe("Search country, ISO 3166-1 (mx, us, ru…). Default: deduced from language."),
    language: z.string().min(2).max(7).optional().describe("Language code (es, en, ru, pt-br…). Default: deduced from the query."),
    location: z.string().max(120).optional().describe("City or region, e.g. 'Monterrey, Nuevo León, México'."),
    page: z.number().int().min(1).max(10).optional().describe("Results page, from 1."),
    type: z.enum(["web", "news", "images", "shopping", "videos", "places"]).optional().describe("Vertical (google; news also bing). Default web."),
    time: z.enum(["hour", "day", "week", "month", "year"]).optional().describe("Only results from the last hour/day/week/month/year (google, duckduckgo)."),
    read: z.number().int().min(0).max(5).optional().describe("Also read the top N results (0-5) as clean markdown in `content`. +1 query per page read."),
    raw: z.boolean().optional().describe("Include the full engine response in `raw` (google, bing)."),
  };
  type WebSearchParams = import("../services/providers/brightdata").BrightdataSearchInput;
  const webSearchHandler = wrapHandler(async (params: WebSearchParams, extra) =>
    runWeb<import("../services/providers/brightdata").BrightdataSearchOutput>(
      "research.brightdata.search",
      {
        query: params.query,
        engine: params.engine,
        country: params.country,
        language: params.language,
        location: params.location,
        page: params.page,
        type: params.type,
        time: params.time,
        read: params.read,
        raw: params.raw,
      },
      extra,
      (r) => r.data,
    ),
  );
  server.tool("web_search", WEB_SEARCH_DESC, WEB_SEARCH_SHAPE, webSearchHandler);
  server.tool("research_search", `[deprecated → web_search] ${WEB_SEARCH_DESC}`, WEB_SEARCH_SHAPE, webSearchHandler);

  server.tool(
    "web_linkedin_contacts",
    "Contactos clave de una empresa en LinkedIn: nombre, cargo y URL de su perfil, al momento. Cuesta 1 consulta por cargo (3 por default).\n\nHow to use:\n- Required: `company` (nombre, p. ej. 'Kavak', o su URL de linkedin.com/company/…).\n- Optional: `roles` (hasta 5 cargos, una búsqueda por cargo; default: director, CEO, fundador). Ej.: ['director comercial', 'marketing'].\n- Optional: `page` (1-5) para más contactos; la respuesta trae `next` si hay más.\n\nPara el detalle de un contacto (experiencia, empresa actual) pasa su `linkedinUrl` a `web_extract` con source linkedin_person. Para 30 empresas, una llamada por empresa.\n\nUse for: prospección B2B (a quién escribirle en cada empresa).",
    {
      company: z.string().min(1).max(200).describe("Company name or its linkedin.com/company/… URL."),
      roles: z.array(z.string().max(60)).max(5).optional().describe("Job titles, one search each (max 5). Default: director, CEO, fundador."),
      page: z.number().int().min(1).max(5).optional().describe("Results page, from 1."),
      country: z.string().length(2).optional().describe("Search country, ISO 3166-1 (mx, us…)."),
    },
    wrapHandler(async (params: import("../services/providers/brightdata").LinkedinContactsInput, extra) =>
      runWeb<import("../services/providers/brightdata").LinkedinContactsOutput>("research.brightdata.linkedinContacts", params, extra, (r) => r.data),
    ),
  );

  server.tool(
    "web_extract",
    "Extrae datos estructurados. DOS modos:\n\n1) CUALQUIER PÁGINA con tu esquema: pasa `url` + `schema` (JSON Schema) y opcional `prompt`; un modelo lee la página (aunque bloquee bots) y devuelve { data } ya validado contra el esquema, al momento. Lo que no esté en la página sale vacío/null, nunca inventado. Cobra 1 consulta por la página + 1 por cada ~4,000 tokens que lee el modelo (típico 3-6). Ej.: url de una página de precios + schema { plans: [{ name, priceMxn, features[] }] }.\n\n2) FUENTE CONOCIDA: registros con esquema estable de Google Maps (negocios con teléfono/WhatsApp/web/rating), Mercado Libre, Amazon, Instagram, TikTok, LinkedIn, Facebook, YouTube, Indeed, Trustpilot, inmuebles24… Cobra 1 consulta POR REGISTRO devuelto (no por intento).\n\nHow to use:\n- `source`: una de google_maps | google_maps_reviews | google_shopping | mercadolibre | amazon_product | amazon_reviews | instagram_profiles | instagram_posts | tiktok_profiles | tiktok_posts | facebook_page_posts | facebook_marketplace | youtube_channels | youtube_videos | linkedin_company | linkedin_person | linkedin_jobs | indeed_jobs | trustpilot | inmuebles24 | reddit_posts. O pasa `datasetId` de cualquier otra fuente del catálogo.\n- `input`: según la fuente. google_maps → [{ keyword: 'dentista Polanco CDMX', country: 'MX' }]. mercadolibre → { query: 'iphone 15', page?: 1 }. El resto → [{ url }].\n- `limit`: registros máximos por input (default 20, máx 200).\n\nASYNC: las fuentes por URL tardan 30 s a 3 min y las de búsqueda (google_maps) ~5 min (3-8) → devuelve { jobId, status:'running' }; haz poll con `web_extract_status` cada ~30 s sin rendirte antes de 10 min, o (en producción) suscribe un webhook al evento `web.extract.completed` y recoge los registros cuando llegue el aviso, sin poll. `mercadolibre` responde al instante con status:'done' y los `records` (hasta 48 por página).\n\nUse for: listas de prospectos (Maps), comparar precios (MELI/Amazon), monitorear reseñas o perfiles.",
    {
      url: z.string().url().optional().describe("Modo 1: cualquier página. Va con `schema`."),
      schema: z.record(z.unknown()).optional().describe("Modo 1: JSON Schema de lo que quieres sacar de `url`."),
      prompt: z.string().max(2000).optional().describe("Modo 1: instrucción para el modelo ('sólo planes mensuales', 'precios en MXN')."),
      country: z.string().length(2).optional().describe("Modo 1: ver la página como desde ese país (ISO)."),
      source: z.string().optional().describe("Modo 2: fuente curada (ver descripción). Omitir si pasas datasetId."),
      datasetId: z.string().optional().describe("Dataset del catálogo, para fuentes no curadas."),
      input: z.union([z.record(z.unknown()), z.array(z.record(z.unknown()))]).optional().describe("Modo 2: inputs según la fuente: [{url}] | [{keyword,country}] | {query}."),
      limit: z.number().int().min(1).max(200).optional().describe("Máximo de registros por input. Default 20."),
    },
    wrapHandler(async (params, extra) =>
      runWeb<import("../services/providers/brightdata").BrightdataExtractOutput>(
        "research.brightdata.extract",
        params,
        extra,
        (r) => r.data.data !== undefined
          ? { status: "done", source: r.data.source, data: r.data.data, truncated: r.data.truncated }
          : r.data.status === "done"
          ? { jobId: r.data.jobId, status: "done", source: r.data.source, ...paginate(r.data.records ?? [], { total: r.data.total }) }
          : { jobId: r.data.jobId, status: "running", source: r.data.source, hint: "Poll web_extract_status({ jobId }) cada ~15 s." },
      ),
    ),
  );

  server.tool(
    "web_extract_status",
    "Estado de un job de `web_extract`. Mientras corre: { status:'running' } (gratis). Cuando termina: { status:'done', items:[…], total } y se cobra 1 consulta por registro, una sola vez — volver a pedirlo no cobra de nuevo.",
    { jobId: z.string().describe("jobId devuelto por web_extract.") },
    wrapHandler(async (params, extra) =>
      runWeb<import("../services/providers/brightdata").BrightdataExtractStatusOutput>(
        "research.brightdata.extractStatus",
        { jobId: params.jobId },
        extra,
        (r) => r.data.status === "done"
          ? { jobId: r.data.jobId, status: "done", source: r.data.source, ...paginate(r.data.records ?? [], { total: r.data.total }) }
          : { jobId: r.data.jobId, status: r.data.status, source: r.data.source, error: r.data.error, elapsedSec: r.data.elapsedSec, hint: r.data.hint },
      ),
    ),
  );

  server.tool(
    "web_crawl",
    "Lee una página y SIGUE sus links internos (mismo dominio) hasta `maxPages`, devolviendo markdown por página. Cobra 1 consulta por página realmente leída.\n\nHow to use:\n- Required: `url` de inicio.\n- Optional: `maxPages` (1-2000, default 10), `country`, `onlyMainContent` (quita nav/footer/iconos — recomendado para RAG).\n- Con `maxPages` ≤ 20 responde al momento. Con más de 20 corre EN SEGUNDO PLANO: devuelve { jobId, status:'running' }, arranca por el sitemap del sitio, lee ~24 páginas por minuto y cobra cada página al leerla. Revisa con `web_crawl_status({ jobId })` o suscribe un webhook a `web.crawl.completed`.\n- Devuelve `pages[]` (cada una con `truncated` si pasaba de 150,000 caracteres: léela entera con `web_fetch`), `pending[]` (links vistos y no visitados: para seguir, llama otra vez con una URL de ahí), `stoppedBy` ('maxPages' | 'bytes' | 'done') y `failed[]` (páginas que no se pudieron leer, sin cobro).\n\nUse for: aprenderse la documentación de un producto, bajar un blog o catálogo chico para RAG. Para una sola página usa `web_fetch`.",
    {
      url: z.string().url().describe("URL de inicio (https://…)."),
      maxPages: z.number().int().min(1).max(2000).optional().describe("Páginas máximas. ≤20 al momento; 21-2000 en segundo plano (job). Default 10."),
      country: z.string().length(2).optional().describe("ISO country code."),
      onlyMainContent: z.boolean().optional().describe("Quita nav, footer e iconos de cada página (recomendado para RAG)."),
    },
    wrapHandler(async (params, extra) =>
      runWeb<import("../services/providers/brightdata").BrightdataCrawlOutput>(
        "research.brightdata.crawl",
        params,
        extra,
        (r) => "jobId" in r.data
          ? { ...r.data, hint: "Corre en segundo plano: web_crawl_status({ jobId }) o webhook web.crawl.completed." }
          : {
              startUrl: r.data.startUrl,
              pages: r.data.pages,
              pending: r.data.pending,
              stoppedBy: r.data.stoppedBy,
              failed: r.data.failed,
              total: r.data.pages.length,
            },
      ),
    ),
  );

  server.tool(
    "web_crawl_status",
    "Estado y páginas de un rastreo grande (`web_crawl` con maxPages > 20). Gratis: las páginas ya se cobraron al leerse.\n\nDevuelve { status: 'running'|'done'|'error', done, maxPages, queued, failed, items: [páginas de un bloque], nextCursor }. Las páginas vienen por bloques: pide el siguiente con `cursor: nextCursor` hasta que sea null. Puedes leer bloques mientras sigue corriendo. Los resultados se guardan 7 días.",
    {
      jobId: z.string().describe("jobId devuelto por web_crawl."),
      cursor: z.number().int().min(0).optional().describe("Bloque de páginas (0, 1, 2…). Usa nextCursor."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { readCrawlJob } = await import("../core/webCrawlJobs");
      const r = await readCrawlJob(ctx.user.id, params.jobId, params.cursor ?? 0);
      if (!r) throw new Error("jobId no encontrado");
      const { pages, nextCursor, ...rest } = r;
      return ok({ ...rest, ...paginate(pages, { nextCursor: nextCursor === null ? undefined : String(nextCursor) }) });
    }),
  );

  server.tool(
    "web_interact",
    "Abre una página en un NAVEGADOR REMOTO (pasa bloqueos de bots), ejecuta acciones como una persona y devuelve cómo quedó: texto visible, URL final, título y, si lo pides, una captura. Para lo que `web_fetch` no alcanza: buscadores internos, formularios, botones «ver más», pestañas, filtros, paginación con JS.\n\nHow to use:\n- `url` de inicio y `actions` en orden (máx. 25): { type:'click', selector } · { type:'type', selector, text } · { type:'press', key:'Enter' } · { type:'select', selector, value } · { type:'scroll', y?: px | 'bottom' } · { type:'wait', ms? | selector? } · { type:'goto', url }.\n- Selectores CSS o de Playwright ('text=Ver más', 'input[name=q]').\n- Si una acción falla, se detiene y devuelve `failedAt` + `error` junto con la página como quedó: ajusta el selector y vuelve a intentar.\n- Cuesta 5 consultas por sesión (≤90 s). Para sólo leer una página usa `web_fetch` (1 consulta).",
    {
      url: z.string().url().describe("Página de inicio (https://…)."),
      actions: z
        .array(
          z.object({
            type: z.enum(["click", "type", "press", "scroll", "wait", "select", "goto"]),
            selector: z.string().optional(),
            text: z.string().optional(),
            key: z.string().optional(),
            value: z.string().optional(),
            url: z.string().optional(),
            ms: z.number().int().min(0).max(10000).optional(),
            y: z.union([z.number(), z.literal("bottom")]).optional(),
          }),
        )
        .max(25)
        .optional()
        .describe("Acciones en orden."),
      screenshot: z.boolean().optional().describe("true = también una captura PNG (URL privada, 24 h)."),
    },
    wrapHandler(async (params, extra) =>
      runWeb<import("../services/providers/brightdata").BrightdataInteractOutput>(
        "research.brightdata.interact",
        params,
        extra,
        (r) => r.data,
      ),
    ),
  );

  server.tool(
    "web_monitor_create",
    "Vigila una página y avisa cuando CAMBIA: cada `everyMinutes` (15 a 10,080, default 60) lee su contenido principal y, si cambió, dispara el webhook `web.page.changed` con las líneas agregadas y quitadas. Cada revisión cuesta 1 consulta (cada hora ≈ 720 al mes). La primera revisión sólo guarda la línea base. Ignora contadores y «hace N minutos».\n\nUse for: precios o stock de un producto, una página de convocatorias o empleos, términos y condiciones, la página de la competencia. Para enterarte necesitas un webhook suscrito a `web.page.changed` (desde el panel o POST /api/v2/webhooks).",
    {
      url: z.string().url().describe("Página a vigilar (https://…)."),
      everyMinutes: z.number().int().min(15).max(10080).optional().describe("Cada cuántos minutos revisar. Default 60."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { checkWebQuota } = await import("../webQuota");
      if ((await checkWebQuota(ctx.user.id)).available < 1) throw new Error("Sin consultas web: compra un pack en /dash/packs?tab=web");
      const { createMonitor } = await import("../core/webMonitors");
      return ok(await createMonitor(ctx.user.id, params));
    }),
  );

  server.tool(
    "web_monitor_list",
    "Lista tus monitores de páginas: url, cada cuánto, revisiones, cambios detectados, última revisión y si está activo o pausado (sin consultas).",
    {},
    wrapHandler(async (_params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listMonitors } = await import("../core/webMonitors");
      const items = await listMonitors(ctx.user.id);
      return ok(paginate(items, { total: items.length }));
    }),
  );

  server.tool(
    "web_monitor_delete",
    "Deja de vigilar una página (borra el monitor).",
    { monitorId: z.string().describe("monitorId de web_monitor_create / web_monitor_list.") },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { deleteMonitor } = await import("../core/webMonitors");
      if (!(await deleteMonitor(ctx.user.id, params.monitorId))) throw new Error("monitor no encontrado");
      return ok({ deleted: true, monitorId: params.monitorId });
    }),
  );

  server.tool(
    "web_map",
    "Lista TODAS las URLs de un sitio sin leerlas, desde su sitemap (o, si no tiene, los links de su portada). Barato: 1 consulta por documento leído (normalmente 1-3, máx. 10).\n\nHow to use:\n- Required: `url` del sitio.\n- Optional: `search` para quedarte sólo con URLs que contengan ese texto ('/blog/', '/producto/'), `limit` (1-5000, default 1000).\n- Devuelve `urls[]`, `total`, `source` ('sitemap' | 'links') y `truncated` si había más que `limit`.\n\nUse for: ANTES de leer un sitio grande — encuentra las páginas que sirven y lee sólo ésas con `web_fetch`, en vez de rastrear a ciegas con `web_crawl`.",
    {
      url: z.string().url().describe("URL del sitio (https://…)."),
      search: z.string().max(200).optional().describe("Sólo URLs que contengan este texto, p. ej. '/blog/'."),
      limit: z.number().int().min(1).max(5000).optional().describe("Máximo de URLs. Default 1000."),
    },
    wrapHandler(async (params, extra) =>
      runWeb<import("../services/providers/brightdata").BrightdataMapOutput>(
        "research.brightdata.map",
        params,
        extra,
        (r) => ({ url: r.data.url, source: r.data.source, truncated: r.data.truncated, ...paginate(r.data.urls, { total: r.data.total }) }),
      ),
    ),
  );

  server.tool(
    "search_stock_photo",
    "Busca una FOTO de stock libre de regalías en bancos gratuitos (Pexels, Unsplash, Pixabay, Openverse) y devuelve su URL lista para usar. Úsala cuando pidan una imagen, foto o fotografía REAL para una landing, documento, presentación o post — NO genera nada con IA, busca fotos existentes (para generar usa `create_or_edit_image`).\n\nHow to use:\n- `query` en INGLÉS da muchos mejores resultados en todos los bancos, aunque el usuario pregunte en español (ej. pide 'barbería' → busca 'barbershop').\n- `save: true` la guarda en la biblioteca del usuario y devuelve `fileId` (reusable como referencia o para embeber).\n- Devuelve `attribution`: MUÉSTRALA al usuario. Unsplash y Pixabay exigen acreditar al autor.\n- REVISA el campo `alt` antes de usar la foto: los bancos casi nunca devuelven vacío, así que una consulta rara devuelve algo IRRELEVANTE en vez de un error. Si `alt` no tiene que ver con lo pedido, dilo y reformula la búsqueda en vez de insertar la imagen.\n- Cost: 1 crédito por búsqueda.",
    {
      query: z.string().min(1).max(200).describe("Qué foto buscar. En inglés funciona mejor (ej. 'barbershop interior', 'gamer setup')."),
      save: z.boolean().optional().describe("true = guardarla en la biblioteca del usuario y devolver fileId. Default false (sólo la URL)."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      try {
        const result = await consumeService<import("../services/providers/stockPhotos").StockPhotoSearchOutput>(
          "image.stock.search",
          { query: params.query, save: params.save },
          { userId: ctx.user.id },
        );
        return ok({
          ...result.data,
          hint: result.data.fileId
            ? `Foto guardada en la biblioteca (fileId: ${result.data.fileId}). Acredita: ${result.data.attribution}`
            : `Acredita al autor: ${result.data.attribution}`,
        });
      } catch (e) {
        const f = failService(e, "Stock photos");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "search_icon",
    "Busca ICONOS y devuelve el SVG INLINE listo para pegar en el HTML — no una URL, así no metes un host externo en la ruta crítica de tu página. Úsala para features, listas, badges, navegación y botones. Para FOTOS reales usa `search_stock_photo`; para ilustraciones generadas, `create_or_edit_image`.\n\nHow to use:\n- `query` en INGLÉS da muchos mejores resultados ('shopping cart', no 'carrito').\n- Devuelve VARIOS candidatos: ELIGE uno y pega su `svg` tal cual. Trae `height:1em` y `color:currentColor`: hereda el COLOR del padre (`text-primary`) y su TAMAÑO DE FUENTE, no su ancho — para agrandarlo usa `text-2xl` en el contenedor, o mete `w-6 h-6` directamente en el `<svg>`. Ponerle `w-8 h-8` al padre NO lo agranda.\n- Alternativa: pon su `name` (ej. 'lucide:heart') en `<span data-icon-query=\"lucide:heart\"></span>` y el pipeline de documentos lo resuelve solo al guardar.\n- ⚠️ REVISA `trademark`: los logos de marca (simple-icons) son CC0 en el ARCHIVO pero la marca sigue protegida — úsalos solo para referirte a esa empresa, nunca como logo de tu cliente ni como adorno, y no los deformes.\n- `license` viene en cada candidato (ISC/MIT/Apache-2.0/CC0-1.0): todas permiten uso comercial.\n- Cost: 0 créditos.",
    {
      query: z.string().min(1).max(100).describe("Qué icono buscar. En inglés funciona mucho mejor."),
      style: z.enum(["outline", "filled", "duotone", "brand"]).optional().describe("Filtra por estilo. 'brand' = logos de empresas (ojo con trademark)."),
      limit: z.number().int().min(1).max(12).optional().describe("Cuántos candidatos devolver. Default 6."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      try {
        const result = await consumeService<import("../services/providers/icons").IconSearchOutput>(
          "icon.iconify.search",
          { query: params.query, style: params.style, limit: params.limit },
          { userId: ctx.user.id }
        );
        const icons = result.data.icons;
        return ok({
          ...result.data,
          hint: icons.length
            ? `${icons.length} candidatos. Pega el \`svg\` del que elijas, o usa su \`name\` en data-icon-query.${icons.some((i) => i.trademark) ? " OJO: hay logos de marca (trademark:true) — solo para referirte a esa empresa." : ""}`
            : "Sin resultados. Prueba otro término EN INGLÉS, más genérico (ej. 'scissors' en vez de 'barber scissors').",
        });
      } catch (e) {
        const f = failService(e, "Iconos");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "screenshot_url",
    "VE cómo se ve una página: renderiza HTML (o una URL pública) en un Chromium real y devuelve la imagen como archivo público. Úsala para VERIFICAR tu propio trabajo — captura, pásala a `describe_image` y corrige lo que veas.\n\nHow to use:\n- `html` (auto-contenido) o `url`. `html` GANA, y es lo que te deja revisar un borrador SIN publicarlo.\n- `url` navega de verdad y espera a que la red se calme (networkidle) antes de capturar.\n- `preset`: 'mobile' (390px, DEFAULT — es el peor caso y donde se rompen las landings) o 'desktop' (1440px). `viewport` explícito gana sobre el preset, conservando la emulación del preset.\n- La emulación es REAL: 'mobile' trae densidad de píxeles 3x y touch, no sólo un viewport angosto.\n- `fullPage` default true (página completa scrolleable).\n- **`dataId` recorta a UN elemento** — úsalo. Una landing móvil completa sale de 1170x2532 y mirarla entera tarda minutos; la tarjeta sola son ~400x300. Es el paso 2 del bucle de verificación: `audit_page` → por cada `incomplete`, `screenshot_url({dataId})` → `describe_image`. Sin `data-id` en el nodo, usa `selector` (CSS).\n- `padding` (default 16) deja ver el fondo alrededor: en 'texto sobre imagen' el fondo ES lo que estás juzgando, no ruido.\n- `waitMs` se honra (además la caja espera a `document.fonts.ready`). Súbelo si el CSS o las fuentes entran tarde.\n- Si la captura sale de un solo color, la respuesta trae `warning` — significa 'el CSS no había pintado', NO 'rompiste la página'. No deshagas tu trabajo por eso: sube `waitMs` y reintenta.\n- ⚠️ Sólo URLs públicas: la caja rechaza direcciones privadas/loopback.\n- Encadena: `screenshot_url` → `describe_image({imageUrl})` → corregir → repetir. Para medir en vez de mirar, usa `audit_page`.\n- Cost: 1 crédito.",
    {
      html: z.string().max(2_000_000).optional().describe("HTML completo y auto-contenido. GANA sobre url."),
      url: z.string().url().optional().describe("URL pública http/https a capturar."),
      preset: z.enum(["mobile", "desktop"]).optional().describe("mobile = 390x844 (default). desktop = 1440x900."),
      viewport: z.object({ width: z.number().int().min(240).max(3840), height: z.number().int().min(320).max(4000) }).optional().describe("Viewport explícito; gana sobre preset."),
      fullPage: z.boolean().optional().describe("Capturar la página completa. Default true."),
      dataId: z.string().max(200).optional().describe("Recortar a este nodo (el `dataId` que devuelve audit_page). Mucho más barato de mirar."),
      // La superficie de la flota usa snake_case; un parámetro desconocido lo
      // descarta zod EN SILENCIO y devuelve la página entera sin avisar.
      data_id: z.string().max(200).optional().describe("Alias de `dataId`."),
      selector: z.string().max(400).optional().describe("Selector CSS al que recortar, si el nodo no tiene data-id. `dataId` gana."),
      padding: z.number().int().min(0).max(200).optional().describe("Margen alrededor del recorte. Default 16."),
      waitMs: z.number().int().min(0).max(30000).optional().describe("Esperar N ms tras cargar, antes de capturar."),
      fileName: z.string().max(120).optional().describe("Nombre base del archivo de salida."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (!params.html && !params.url) return fail("Pasa `html` o `url`.");
      const { consumeService } = await import("../services/consume");
      try {
        const { data_id, ...rest } = params;
        const result = await consumeService<import("../services/providers/render").ScreenshotOutput>(
          "render.screenshot",
          { ...rest, dataId: params.dataId ?? data_id },
          { userId: ctx.user.id }
        );
        return ok({
          ...result.data,
          hint: result.data.warning
            ? `Captura lista PERO ${result.data.warning}`
            : (params.dataId ?? data_id ?? params.selector)
              ? `Recorte de \`${params.dataId ?? data_id ?? params.selector}\` listo (${result.data.width}x${result.data.height}). Pásalo a describe_image({imageUrl}).`
              : `Captura ${result.data.preset} lista (${result.data.width}x${result.data.height}). Pásala a describe_image({imageUrl}) para verificar el resultado.`,
        });
      } catch (e) {
        const f = failService(e, "Screenshot");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "audit_page",
    "MIDE una página en vez de opinar sobre ella: corre axe-core sobre el DOM ya pintado (contraste REAL, calculado con los colores que de verdad se ven) y mide el layout a varios viewports. Devuelve el nodo culpable, no un consejo genérico.\n\nHow to use:\n- `html` (auto-contenido) o `url`. `html` GANA.\n- `viewports`: por default audita móvil (390), tablet (768) y desktop (1440). Pasa los tuyos para acotar.\n- Lee `axe.violations` (fallos ciertos) y `axe.incomplete` POR SEPARADO: `incomplete` es lo que axe NO PUEDE decidir solo — típicamente texto sobre gradiente o sobre imagen. Eso verifícalo TÚ con `screenshot_url` + `describe_image`; no lo reportes como fallo ni lo ignores.\n- `layout.findings` trae 4 tipos: `horizontal-overflow` (con `measured.overflowPx` — cuánto se sale), `text-clipped`, `overlap` (y con quién choca) y `missing-viewport-meta`.\n- Cada hallazgo trae `dataId`: pásalo a `patch_node({dataId})` para arreglar EXACTAMENTE ese nodo sin reescribir la página.\n- En desborde horizontal la caja reporta UN culpable por cadena, no toda la rama: arregla ese y vuelve a auditar.\n- Cost: 1 crédito por viewport (3 por default).",
    {
      html: z.string().max(2_000_000).optional().describe("HTML completo y auto-contenido. GANA sobre url."),
      url: z.string().url().optional().describe("URL pública http/https a auditar."),
      viewports: z
        .array(
          z.object({
            name: z.string().max(40).describe("Etiqueta para leer el resultado (ej. 'mobile')."),
            width: z.number().int().min(240).max(3840),
            height: z.number().int().min(320).max(4000),
            deviceScaleFactor: z.number().min(1).max(4).optional().describe("Densidad de píxeles. Default 1."),
            isMobile: z.boolean().optional().describe("Emular móvil (activa touch). Default false."),
          })
        )
        .max(6)
        .optional()
        .describe("Default: mobile 390 · tablet 768 · desktop 1440."),
      waitMs: z.number().int().min(0).max(30000).optional().describe("Esperar N ms tras cargar, antes de medir."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      if (!params.html && !params.url) return fail("Pasa `html` o `url`.");
      const { consumeService } = await import("../services/consume");
      try {
        const result = await consumeService<import("../services/providers/render").AuditOutput>(
          "render.audit",
          params,
          { userId: ctx.user.id }
        );
        const vps = result.data.viewports ?? [];
        const violations = vps.reduce((n, v) => n + (v.axe?.violations?.length ?? 0), 0);
        const incomplete = vps.reduce((n, v) => n + (v.axe?.incomplete?.length ?? 0), 0);
        const layout = vps.reduce((n, v) => n + (v.layout?.findings?.length ?? 0), 0);
        return ok({
          ...result.data,
          hint:
            violations + layout === 0
              ? `Sin fallos en ${vps.length} viewport(s).` +
                (incomplete
                  ? ` Quedan ${incomplete} caso(s) en 'incomplete' que axe no pudo decidir — verifícalos mirando la captura.`
                  : "")
              : `${violations} violación(es) de accesibilidad y ${layout} problema(s) de layout en ${vps.length} viewport(s).` +
                (incomplete ? ` Además ${incomplete} caso(s) 'incomplete' que debes verificar mirando.` : "") +
                " Usa el `dataId` de cada hallazgo con patch_node para arreglar ese nodo.",
        });
      } catch (e) {
        const f = failService(e, "Audit");
        if (f) return f;
        throw e;
      }
    })
  );

  {
    server.tool(
      "clone_pdf",
      CLONE_PDF_DESC,
      clonePdfShape,
      wrapHandler(async (params, extra) => {
        const ctx = extra.authInfo as unknown as AuthContext;
        if (!params.fileId && !params.pdfUrl) return fail("Pasa `fileId` o `pdfUrl` del PDF.");
        const { consumeService } = await import("../services/consume");
        try {
          const result = await consumeService<import("../services/providers/render").CloneOutput>(
            "render.clone",
            params,
            { userId: ctx.user.id }
          );
          return ok({ ...result.data, hint: clonePdfHint(result.data) });
        } catch (e) {
          const f = failService(e, "Clone");
          if (f) return f;
          throw e;
        }
      })
    );
  }

  {
    server.tool(
      "compare_render",
      COMPARE_RENDER_DESC,
      compareRenderShape,
      wrapHandler(async (params, extra) => {
        const ctx = extra.authInfo as unknown as AuthContext;
        if (!params.fileId && !params.pdfUrl) return fail("Pasa `fileId` o `pdfUrl` del PDF original.");
        const { consumeService } = await import("../services/consume");
        try {
          const result = await consumeService<import("../services/providers/render").CompareOutput>(
            "render.compare",
            params,
            { userId: ctx.user.id }
          );
          return ok({ ...result.data, hint: compareRenderHint(result.data) });
        } catch (e) {
          const f = failService(e, "Compare");
          if (f) return f;
          throw e;
        }
      })
    );
  }

  server.tool(
    "voice_tts_create",
    "Sintetiza una nota de voz desde texto con el motor self-hosted de EasyBits (kokoro). Servicio de flota on-demand, sin proveedores externos. Devuelve un File público cuyo `audioUrl` puedes mandar al chat (con `send_message({url})` sale como nota de voz) o pasar a `avatar_video_create`.\n\nVOZ: elige con `voice` (usa `list_voices` para ver las disponibles). Default em_santa (masculina).\n\nHow to use:\n- Required: `text` (max ~5000 chars).\n- `voice`: id de voz (ej. em_santa, em_alex, ef_dora).\n- `format`: 'ogg' (nota de voz WhatsApp, default-friendly) | 'wav' (para avatar).\n- Returns `audioUrl` + `voice` usado.",
    {
      text: z.string().min(1).max(5000).describe("Texto a sintetizar. Español recomendado."),
      voice: z.string().optional().describe("Id de voz kokoro (ver list_voices). Default em_santa."),
      format: z.enum(["ogg", "wav"]).optional().describe("'ogg' = nota de voz WhatsApp (default); 'wav' = para avatar_video_create."),
      isPublic: z.boolean().optional().describe("Default true (URL reusable). false = privado."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { synthesizeVoiceFile } = await import("../core/fleetVoice");
      const result = await synthesizeVoiceFile(ctx, params.text, { isPublic: params.isPublic, voice: params.voice, format: params.format ?? "ogg" });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            fileId: result.fileId,
            audioUrl: result.audioUrl,
            voice: result.voice,
            source: result.source,
            chars: result.chars,
            hint: `Audio listo (kokoro, voz ${result.voice}). Mándalo al chat con send_message({url:"${result.audioUrl}"}) o pásalo a avatar_video_create.`,
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "list_voices",
    "Lista las voces disponibles del servicio de voz de la flota (kokoro, español). Devuelve [{id,label,gender}]. Usa un `id` en `voice_tts_create({voice})` para elegir cómo suena la nota de voz.",
    {},
    wrapHandler(async (_params, _extra) => {
      const { KOKORO_VOICES, KOKORO_VOICE } = await import("../core/fleetVoice");
      return ok({ voices: KOKORO_VOICES, default: KOKORO_VOICE });
    })
  );

  server.tool(
    "avatar_video_create",
    "TALKING HEAD video generator. Powered by fal.ai (SadTalker / Hallo2 / LivePortrait — OSS models, pay-per-use). Takes a portrait image + audio and returns an mp4 with the face mouthing the words in sync with the audio.\n\nALIASES (this is the right tool when the user asks for any of these): talking head, talking-head, talking head video, lip-sync video, portrait animation, animated avatar, AI avatar, face animation, video con avatar, video con cara hablando, avatar que habla, video lip sync, foto que habla. There is NO separate fal MCP — fal.ai is the underlying provider for this tool.\n\nHow to use:\n- Required: `imageUrl` (HTTPS URL of a clear face portrait, ideally clean background) AND `audioUrl` (pre-recorded mp3/wav with the voice/speech).\n- For TTS, generate audio FIRST with `voice_tts_create` and pass the resulting URL here. This tool only animates the face — it does NOT synthesize speech.\n- Output is vertical (9:16) by default — ideal for reels/shorts. Pass `ratio: '16:9'` for landscape or `'1:1'` for square posts.\n- Cost: 0.2 créditos per second. 30s reel = 6 créditos. Max 60s.\n- Returns `fileId` — pass to `get_file` for the playable URL.\n\nUse for: influencer talking-head content, corporate explainers, personalized greetings, course lessons, ads con persona hablando. Do NOT use for purely visual scenes without a face (use `video_create` instead).",
    {
      imageUrl: z.string().url().describe("HTTPS URL of the portrait image (face, clean background recommended)."),
      audioUrl: z.string().url().describe("HTTPS URL of pre-recorded audio (mp3/wav). The avatar's mouth syncs to this audio."),
      durationSec: z.number().int().min(2).max(60).optional().describe("Output duration hint in seconds (used for cost estimate; actual length matches audio). Default 30. Cost = 0.2 × duration créditos."),
      ratio: z.enum(["9:16", "16:9", "1:1"]).optional().describe("Aspect ratio. Default 9:16 (vertical/reels)."),
      isPublic: z.boolean().optional().describe("If true, the resulting File is uploaded with public access (CDN URL). Default false."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { consumeService } = await import("../services/consume");
      const { QuotaExceededError, ServiceConfigError, ServiceProviderError } = await import("../services/errors");
      try {
        const result = await consumeService<import("../services/providers/fal").FalAvatarOutput>(
          "video.fal.avatar",
          {
            imageUrl: params.imageUrl,
            audioUrl: params.audioUrl,
            durationSec: params.durationSec,
            ratio: params.ratio,
            isPublic: params.isPublic,
          },
          { userId: ctx.user.id },
        );
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              ok: true,
              fileId: result.data.fileId,
              videoUrl: result.data.videoUrl,
              durationSec: result.data.durationSec,
              modelId: result.data.modelId,
              hint: `Avatar listo. fileId: ${result.data.fileId}. Use get_file para obtener URL reproducible.`,
            }, null, 2),
          }],
        };
      } catch (e) {
        const f = failService(e, "fal.ai");
        if (f) return f;
        throw e;
      }
    })
  );

  server.tool(
    "list_videos",
    "List the user's video generations (latest first). Returns status, prompt, and file ids for each.",
    {
      limit: z.number().int().min(1).max(100).optional().describe("Max rows to return. Default 20."),
    },
    wrapHandler(async (params, extra) => {
      const ctx = extra.authInfo as unknown as AuthContext;
      const { listVideoGenerations } = await import("../core/videoOperations");
      const rows = await listVideoGenerations(ctx.user.id, params.limit ?? 20);
      return ok(paginate(rows.map((r) => ({
        id: r.id,
        prompt: r.prompt,
        status: r.status,
        videoFileId: r.videoFileId,
        stillFileId: r.stillFileId,
        character: r.character ? { id: r.character.id, name: r.character.name, slug: r.character.slug } : null,
        model: r.model,
        ratio: r.aspectRatio,
        duration: r.duration,
        createdAt: r.createdAt,
        failReason: r.failReason,
      }))));
    })
  );

  server.tool(
    "generate_captions",
    "Enqueue viral MrBeast-style animated captions for a video. Input: a public HTTPS URL to an MP4 / MOV / any common video format (iPhone HEVC supported). The service transcribes via Whisper, marks keywords + emojis with Claude Haiku, and renders 1080x1920-ish vertical (or matching source aspect) MP4 with burned-in animated captions (Bangers font, thick stroke, drop-shadow sticker, scale-overshoot pop, instant color switch). ASYNC: returns { jobId, status } immediately; poll get_caption_status until status is 'done' (then result.outputUrl) or 'error'. Typical render time: 30s–5min depending on clip length.",
    {
      videoUrl: z.string().url().describe("Public HTTPS URL of the source video. Must be reachable from the captions service."),
      template: z.enum(["mrbeast", "hormozi"]).optional().describe("Caption template. Default: 'mrbeast' (viral, animated, comic font). 'hormozi' is more sober/business."),
      position: z.enum(["top", "center", "bottom"]).optional().describe("Vertical position of captions on the video. Default: 'bottom'. Use 'top' when the lower portion of frame has important content (face, lower-third graphics)."),
    },
    wrapHandler(async (params, _extra) => {
      const { enqueueCaptions } = await import("../core/captionsOperations");
      const enq = await enqueueCaptions({
        videoUrl: params.videoUrl,
        template: params.template,
        position: params.position,
      });
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            ok: true,
            jobId: enq.jobId,
            status: enq.status,
            message: "Render started. Poll get_caption_status with this jobId every 10–20s until status is 'done' or 'error'.",
          }, null, 2),
        }],
      };
    })
  );

  server.tool(
    "get_caption_status",
    "Poll a captions render job started by generate_captions. Returns { status, elapsedMs, result?, error?, logs }. Status values: 'pending' (queued) | 'running' (in progress) | 'done' (result.outputUrl populated) | 'error' (error populated). Jobs are kept for 1h after completion. Recommended polling interval: 10–20s.",
    {
      jobId: z.string().describe("Job ID returned by generate_captions."),
    },
    wrapHandler(async (params, _extra) => {
      const { getCaptionsJob } = await import("../core/captionsOperations");
      const state = await getCaptionsJob(params.jobId);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ok: true, ...state }, null, 2),
        }],
      };
    })
  );
}