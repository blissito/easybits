/**
 * Central registry of MCP tool groups.
 *
 * Pure data — safe to import from server (server.ts) and client (dashboard UI).
 * To add a new group: append an entry to TOOL_GROUPS and, if the group needs
 * a curated subset, add its allowlist to GROUP_ALLOWLISTS.
 *
 * A group without an allowlist means "all tools in the registered categories".
 * A group with an allowlist loads all categories referenced by its tools and
 * then filters to exactly the listed names.
 */

export type ToolGroupKey =
  | "core"
  | "ghosty"
  | "ghostyapp"
  | "design"
  | "docs"
  | "sites"
  | "brand"
  | "magnet"
  | "video"
  | "sandbox"
  | "fleet"
  | "hosting"
  | "payments"
  | "email"
  | "public-safe"
  | "claude"
  | "scripting"
  // Capability buckets — composables de los PERFILES de la flota (no son grupos de
  // conector de Claude.ai, por eso no están en TOOL_GROUPS, solo en GROUP_ALLOWLISTS).
  | "imagenes"
  | "documentos"
  | "documentos-write"
  | "documentos-del"
  | "investigacion"
  | "web"
  | "db"
  | "db-write"
  | "db-del"
  | "sitios"
  // Copiloto del panel de crons (sólo superusuarios). Strict, fuera del menú de conectores.
  | "admin-crons"
  // Bittor de «Mis crons» (cualquier cuenta). Strict, fuera del menú de conectores.
  | "my-crons"
  // Agente de FancyFiles (flamita): documentos vivos + leer la web. Strict, fuera del menú de conectores.
  | "fancyfiles"
  | "all";

export interface ToolGroup {
  key: ToolGroupKey;
  label: string;
  description: string;
  /** Shown in the connector UI as the suggested starting point. */
  recommended?: boolean;
  /** Rough count shown to users; keep in sync with allowlist size. */
  toolCount?: number;
  /**
   * El grupo acota `run_tool` a su propio scope SIN que el cliente tenga que pedir
   * `scripting`. Pedirlo sería el camino obvio y está mal: el allowlist activo es la UNIÓN
   * de los grupos, así que las tres tools de `scripting` pasarían a verse en `tools/list` —
   * justo lo que un perfil curado evita.
   */
  strict?: boolean;
}

/** Display order = order users see in the connector UI. */
export const TOOL_GROUPS: ToolGroup[] = [
  {
    key: "design",
    label: "Design",
    description:
      "Canva-like: documentos como diseño universal (cualquier formato — letter, social, slide 16:9), brand kits e imágenes. Ideal para Claude.ai / Claude Design.",
    recommended: true,
    toolCount: 43,
  },
  {
    key: "web",
    label: "Web",
    description:
      "Internet para tu agente: buscar en Google, leer cualquier página aunque bloquee bots, extraer registros con esquema (Maps, Mercado Libre, Amazon, Instagram…) y rastrear sitios. Se mide en consultas (packs en /dash/packs).",
    toolCount: 7,
  },
  {
    key: "core",
    label: "Core",
    description: "Lo esencial: archivos, DBs, documentos, forms, websites, brand. Para agentes generalistas.",
    toolCount: 42,
  },
  {
    key: "ghosty",
    label: "Ghosty",
    description: "Curado y mínimo para agentes Ghosty (DeepSeek): set DB completo + documentos + archivos + imagen (MAI Flash por default; gpt-image-2 si se pide). Sin brand/forms/websites/media para no floodear la elección de tool.",
    toolCount: 25,
  },
  {
    key: "ghostyapp",
    label: "Ghosty App",
    description:
      "Para el agente del TELÉFONO (app Ghosty): imágenes, buscar y leer la web, fotos e iconos de stock, captura de una página y link para compartir. Deliberadamente sin DB, sites, forms ni brand: nadie hace eso desde un móvil, y cada tool de más empeora la elección.",
    strict: true,
  },
  {
    key: "docs",
    label: "Documents",
    description: "Solo tools de documentos (create/update/deploy + quotations + structured_doc).",
  },
  // REVISIT (2026-04-30): "slides" group removed. Docs (slide-16-9 preset) cubren
  // el caso 2D. Decidir si se rescata el motor 3D como bloque de docs o se elimina.
  // Detalle: memory/todo_revisit_presentations_3d.md
  {
    key: "sites",
    label: "Websites",
    description: "Solo tools de websites (crear, deployar archivos, inject HTML, dominios propios).",
  },
  {
    key: "brand",
    label: "Brand Kits",
    description: "Solo tools de brand kits (CRUD + extract desde URL).",
  },
  {
    key: "magnet",
    label: "Lead Magnet",
    description: "Toolset orquestado para crear lead magnets (PDF + landing + form).",
    toolCount: 14,
  },
  {
    key: "video",
    label: "Video",
    description: "Video con IA (Runway Gen-4.5) + personajes recurrentes, y proyectos de video doc-style (escenas animadas HTML → MP4 con narración kokoro). Ghosty arma escenas, música y voz, y renderiza.",
    toolCount: 18,
  },
  {
    key: "sandbox",
    label: "Sandbox",
    description: "MicroVMs Firecracker para correr agentes y código aislado. Ciclo de vida (spawn/extend/suspend/resume/destroy), snapshot + fork (clonar una caja viva en N hijos copy-on-write para explorar variantes en paralelo), exec (sync + background), run-code, kernel Jupyter persistente (run_cell con estado + charts), archivos (write/read/list/delete/move/mkdir), expose_port (URL pública), sandbox_admin (passthrough admin :8787) + agent_run (Claude managed con billing por token). Ideal para harness de agentes (Claude Code, Codex) y ejecución segura.",
    toolCount: 27,
  },
  {
    key: "fleet",
    label: "Flota",
    description: "Agentes de la flota (WhatsApp, WABA, web, Teams): listar, leer su configuración y aplicar cualquier acción de /capabilities por MCP — prompt, motor, modelo, secrets, conectores (add-mcp + set-cap-level), skills, buckets por canal, reciclar caja. Lo que hace el dashboard de /dash/flota, hecho por un agente.",
    toolCount: 3,
  },
  {
    key: "hosting",
    label: "Hosting",
    description:
      "Hosting de apps sobre microVMs Firecracker, always-on. Hosting por cotización: las máquinas las crea el equipo de EasyBits o una agencia y se entregan al cliente a precio acordado. launch_app pone una app en producción en UNA llamada (caja + código + build + URL pública + release + dominio con TLS) — el equivalente a `fly launch`. Además: releases con rollback y redeploy (que es también el cambio de tier), backups diarios de datos incluidos con 7 días de retención, dominios propios, logs, y delegación de acceso para co-administrar. Cada máquina (o grupo cedido) factura un precio fijo al mes en MXN.",
    toolCount: 28,
  },
  {
    key: "payments",
    label: "Payments",
    description:
      "Links de pago con MercadoPago (BYO): conecta tu cuenta y genera cobros. El dinero va directo a tu MP; EasyBits no retiene fondos. Ideal para que un agente cierre la venta.",
    toolCount: 2,
  },
  {
    key: "email",
    label: "Email & Broadcasts",
    description:
      "Email transaccional + audiencia + newsletters one-shot. send_email, contactos con tags, y broadcasts con unsubscribe automático. La capa de nurturing del funnel.",
    toolCount: 6,
  },
  {
    key: "public-safe",
    label: "Public Safe",
    description: "Subset mínimo para agentes públicos (B2C / WhatsApp customer-facing): upload_file, create_share_link, db_select (read-only SQL con anti-stacking, anti-CROSS-JOIN, anti-sqlite_master). Sin listar workspace, sin eliminar, sin webhooks/websites/secrets, sin internet abierto. Diseñado para NanoClaw FORMMY_PUBLIC_TEMPLATE.",
    toolCount: 3,
  },
  {
    key: "claude",
    label: "Claude (directorio)",
    description:
      "La URL que se publica en el directorio de conectores de Claude (`/api/mcp/claude`): archivos, documentos, sitios, formularios, brand kits, bases de datos e investigación web. Sin generar imagen, video ni voz con IA, sin cobros ni hosting, sin secretos, webhooks, cajas ni flota. Strict: `run_tool` tampoco sale de aquí.",
    strict: true,
  },
  {
    key: "scripting",
    label: "Scripting (Code Mode)",
    description:
      "Superficie mínima para agentes que escriben SCRIPTS en vez de invocar tools. En vez de cargar las ~140 schemas (impuesto fijo de contexto que DeepSeek no admite), el agente usa discover_tools (buscar) + run_tool (ejecutar) y/o la REST API v2 desde su Bash. Solo deja en tools/list el IO de archivos (multipart incómodo por curl); todo lo demás se alcanza sin reconectar. Patrón Anthropic 'Code execution with MCP' / Cloudflare 'Code Mode'.",
    toolCount: 3,
  },
  {
    key: "all",
    label: "All tools",
    description: "Todas las tools disponibles (~50+). Ideal para agentes avanzados.",
  },
];

/** Video projects — stateful doc-style video (scenes → HyperFrames → MP4 + kokoro narration). */
export const VIDEO_PROJECT_TOOLS = [
  "create_video_project",
  "list_video_projects",
  "get_video_project",
  "update_video_project",
  "delete_video_project",
  "add_video_scene",
  "set_video_scene",
  "delete_video_scene",
  "reorder_video_scenes",
  "set_video_music",
  "attach_video_asset",
  "render_video_project",
] as const;

/**
 * Curated "Design" allowlist — Canva-like experience inside Claude.ai.
 * Exposes visual creation + deploy + brand, hides DB/forms/webhooks.
 */
export const DESIGN_ALLOWLIST = new Set<string>([
  ...VIDEO_PROJECT_TOOLS,
  // Documents — CRUD
  "list_documents", "get_document",
  "create_document", "update_document", "delete_document",
  "duplicate_document",
  "open_design_in_editor",
  // Documents — pages
  "set_page_html", "get_page_html",
  "get_node_outline", "patch_node",
  "add_page", "delete_page", "reorder_pages",
  "get_page_screenshot",
  // Documents — sections (granular edits)
  "get_section_html", "set_section_html",
  // Documents — AI mutation
  "refine_document_section",
  "regenerate_document_page",
  "enhance_document_prompt",
  // Documents — deploy / export
  "deploy_document", "unpublish_document",
  "export_document",
  "get_document_pdf",
  // Documents — special-purpose
  "structured_doc",
  "create_tournament_schedule",
  "edit_tournament_schedule",
  // Templates (Canva Autofill equivalent)
  "fill_template",
  "get_template_slots",
  // Import / discovery
  "import_html",
  "search_files",
  "list_themes",
  // Images
  "create_or_edit_image", "transform_image",
  "optimize_image",
  "edit_image",
  "describe_image",
  "pdf_to_images",
  "search_stock_photo",
  // Ojos del agente + iconos: ver lo que hizo y vestirlo. search_icon devuelve SVG
  // inline (sin host externo); screenshot_url captura HTML sin publicar.
  "search_icon", "screenshot_url", "audit_page", "compare_render", "clone_pdf",
  // Video
  "video_create", "list_videos",
  "avatar_video_create",
  "generate_captions", "get_caption_status",
  "character_remember", "character_list", "character_delete",
  // Voice
  "voice_tts_create",
  "list_voices",
  // Web
  "web_search", "web_linkedin_contacts", "web_fetch", "web_extract", "web_extract_status", "web_crawl", "web_crawl_status", "web_map", "web_interact", "web_monitor_create", "web_monitor_list", "web_monitor_delete", "research_scrape", "research_search",
  // Image
  // "image_generate", // DESACTIVADA hasta nuevo aviso (fal.ai sin saldo)
  // Brand
  "list_brand_kits", "get_default_brand_kit", "extract_brand_kit_from_url",
  "create_brand_kit", "update_brand_kit", "delete_brand_kit",
  // File IO (needed to retrieve generated assets / PDF URLs)
  "list_files", "get_file", "upload_file",
  // Share links — magic links to documents/landings with granular permissions
  "create_share_link", "list_share_links", "revoke_share_link",
  // Vision-based document cloning / reimagining
  "clone_document",
  // Document transforms (chat-style editing)
  "apply_brand_kit", "change_document_format", "wait_for_document",
]);

export const CORE_ALLOWLIST = new Set<string>([
  ...VIDEO_PROJECT_TOOLS,
  "list_files", "get_file", "upload_file",
  "db_list", "db_create", "db_query",
  "list_documents", "get_document", "create_document", "update_document", "delete_document",
  "open_design_in_editor",
  "set_page_html", "get_page_html", "add_page", "delete_page", "reorder_pages", "deploy_document",
  "get_node_outline", "patch_node",
  "export_document",
  "create_quotation",
  "edit_quotation",
  "fast_quotation",
  "fast_pdf",
  "edit_fast_pdf",
  "structured_doc",
  "get_usage_stats",
  "get_learning_progress",
  "list_my_crons", "create_cron", "update_cron", "delete_cron", "run_my_cron", "wait_cron_run",
  "inbox_create", "inbox_list", "inbox_read", "inbox_update", "inbox_rotate", "inbox_delete",
  "live_doc_create", "live_doc_list", "live_doc_get", "live_doc_edit", "live_doc_share", "live_doc_history", "live_doc_export", "live_doc_schedule", "live_doc_delete",
  "create_form",
  "list_forms",
  "list_form_submissions",
  "deploy_website_file",
  "upload_website_file",
  "list_website_files",
  "inject_html",
  "list_websites",
  "create_website",
  "update_website",
  "delete_website",
  "list_domains",
  "set_domain_website",
  "transform_image",
  "create_or_edit_image",
  "edit_image",
  "describe_image",
  "search_icon", "screenshot_url", "audit_page", "compare_render", "clone_pdf",
  "video_create", "list_videos",
  "avatar_video_create",
  "generate_captions", "get_caption_status",
  "voice_tts_create",
  "list_voices",
  "web_search", "web_linkedin_contacts", "web_fetch", "web_extract", "web_extract_status", "web_crawl", "web_crawl_status", "web_map", "web_interact", "web_monitor_create", "web_monitor_list", "web_monitor_delete", "research_scrape", "research_search",
  // "image_generate", // DESACTIVADA hasta nuevo aviso (fal.ai sin saldo)
  "character_remember", "character_list", "character_delete",
  "get_default_brand_kit", "list_brand_kits", "extract_brand_kit_from_url",
  "create_brand_kit", "update_brand_kit", "delete_brand_kit",
  "create_share_link", "list_share_links", "revoke_share_link",
  "clone_document",
  "apply_brand_kit", "change_document_format", "wait_for_document",
  "secret_set", "secret_list", "secret_delete",
]);

/**
 * Ghosty toolset — superficie curada y mínima para agentes ghosty.studio
 * (DeepSeek vía CodeWhale): con 140 tools pierden confiabilidad eligiendo tool.
 * Set explícito (NO hereda de CORE) para mantenerlo lean: el set DB completo +
 * documentos + archivos + 1 tool de imagen (MAI Flash por default, OpenAI
 * gpt-image-2 sólo si se pide). Deliberadamente
 * SIN brand kits, forms, share links, websites, research, secrets, ni media/
 * video/voz/tournament — se añaden uno a uno si un caso real lo justifica.
 */
export const GHOSTY_ALLOWLIST = new Set<string>([
  // DB — set completo (el punto del grupo)
  "db_create", "db_query", "db_select", "db_exec",
  "db_import", "db_list", "db_get", "db_delete",
  // Documentos
  "create_document", "get_document", "list_documents", "update_document", "delete_document",
  "add_page", "delete_page", "reorder_pages",
  "set_page_html", "get_page_html",
  "get_node_outline", "patch_node",
  "deploy_document", "open_design_in_editor",
  // Export a PDF (entrega de archivos): sin esto el agente solo tiene el link web (/s/),
  // no puede traer un PDF real. get_document_pdf → URL del PDF; export_document → idem por formato.
  "export_document", "get_document_pdf",
  // Archivos
  "list_files", "get_file", "upload_file",
  // Imagen — MAI Image 2.7 Flash por default; OpenAI gpt-image-2 sólo si se pide
  "create_or_edit_image",
  // Vision — describir/OCR de imágenes (screenshots, fotos) barato (1 cr)
  "describe_image",
]);

/**
 * Ghosty App toolset — el agente que vive en el teléfono.
 *
 * El criterio de qué entra es "lo que su CAJA no sabe hacer ya". El SDK de la caja trae
 * render a PDF, voz, transcripción y subagentes, y hay skills de documentos: si esto
 * ofreciera lo mismo, el modelo tendría dos caminos para una cosa y elegiría mal — que es
 * exactamente el problema que GHOSTY_ALLOWLIST dice estar evitando.
 *
 * Fuera a propósito: DB, websites, forms, brand kits, sandbox, flota, pagos y correo.
 * Nadie hace eso desde un móvil.
 *
 * ⚠️ `research_search` y `research_scrape` NO entran: son alias deprecados de `web_search`
 * y `web_fetch`, así que darían dos nombres para la misma tool.
 *
 * ⚠️ `describe_image` tampoco: el cerebro de esta app es Claude y VE las imágenes. En el
 * set de DeepSeek sí está, y por eso mismo — aquél no ve.
 */
export const GHOSTYAPP_ALLOWLIST = new Set<string>([
  // Imagen. `create_or_edit_image` cubre crear y editar; `edit_image` está fuera por eso
  // (ya se sacó del grupo `imagenes` con el mismo argumento).
  "create_or_edit_image",
  "transform_image",
  // Web. `web_fetch` ES el scrape (lee una página aunque bloquee bots); `web_extract` es
  // el scraping de verdad: saca REGISTROS con esquema (Maps, Mercado Libre, Amazon,
  // Instagram). Va con su `_status` porque es asíncrona y sin él el agente se queda con un
  // id y sin forma de recogerlo.
  //
  // `web_crawl` NO entra: recorrer un sitio entero desde un teléfono es lento y caro.
  "web_search",
  "web_fetch",
  "web_extract",
  "web_extract_status",
  // Material visual sin credenciales
  "search_stock_photo",
  "search_icon",
  // "enséñame cómo se ve esta página"
  "screenshot_url",
  // Repartir lo que genere
  "create_share_link",
]);

/** Video toolset — video_create + character CRUD + list, plus get_file to retrieve the finished mp4. */
export const VIDEO_ALLOWLIST = new Set<string>([
  "video_create",
  "list_videos",
  "avatar_video_create",
  "generate_captions", "get_caption_status",
  "character_remember",
  "character_list",
  "character_delete",
  ...VIDEO_PROJECT_TOOLS,
  "get_file",
  "list_files",
  "upload_file",
]);

/** Avatar toolset — talking-head generation (fal.ai now, HeyGen later). Reuses character store + file IO + voice. */
export const AVATAR_ALLOWLIST = new Set<string>([
  "avatar_video_create",
  "voice_tts_create",
  "list_voices",
  "character_remember",
  "character_list",
  "character_delete",
  "get_file",
  "list_files",
  "upload_file",
]);

/** Voice toolset — TTS + (future) STT + cloning. */
export const VOICE_ALLOWLIST = new Set<string>([
  "voice_tts_create",
  "list_voices",
  "get_file",
  "list_files",
  "upload_file",
]);

/** Image toolset — fal.ai Flux generation + Gemini Nano Banana 2 edit + transforms. */
export const IMAGE_ALLOWLIST = new Set<string>([
  // "image_generate", // DESACTIVADA hasta nuevo aviso (fal.ai sin saldo)
  "edit_image",
  "describe_image",
  "search_icon", "screenshot_url", "audit_page", "compare_render", "clone_pdf",
  "transform_image",
  "get_file",
  "list_files",
  "upload_file",
]);

export const MAGNET_ALLOWLIST = new Set<string>([
  "create_lead_magnet",
  "create_document", "set_page_html", "get_page_html",
  "get_node_outline", "patch_node",
  "create_website", "deploy_website_file",
  "list_websites", "list_website_files",
  "upload_website_file",
  "create_form", "inject_html",
  "list_forms",
  "upload_file", "get_file",
  "transform_image",
  "list_form_submissions",
  "get_default_brand_kit", "list_brand_kits",
]);

/** Sandbox toolset — Firecracker microVMs para harness de agentes. */
export const SANDBOX_ALLOWLIST = new Set<string>([
  "sandbox_create",
  "sandbox_list",
  "sandbox_status",
  "sandbox_destroy",
  "sandbox_extend",
  "sandbox_suspend",
  "sandbox_resume",
  "sandbox_set_idle",
  "sandbox_snapshot",
  "sandbox_fork",
  "list_snapshots",
  "delete_snapshot",
  "sandbox_template_snapshot",
  "sandbox_list_template_snapshots",
  "sandbox_delete_template_snapshot",
  "sandbox_exec",
  "sandbox_codex_connect",
  "sandbox_codex_save",
  "sandbox_run_code",
  "sandbox_files_write",
  "sandbox_files_read",
  "sandbox_files_list",
  "sandbox_files_delete",
  "sandbox_files_move",
  "sandbox_files_mkdir",
  "sandbox_files_edit",
  "sandbox_logs",
  "sandbox_runtime",
  "sandbox_apply_patch",
  "sandbox_expose_port",
  "sandbox_expose_raw_port",
  "sandbox_unexpose_raw_port",
  "sandbox_set_network_policy",
  "sandbox_get_network_policy",
  "sandbox_ssh_enable",
  "sandbox_ssh_disable",
  "sandbox_domain_add",
  "sandbox_domain_remove",
  "sandbox_domain_list",
  "sandbox_domain_verify",
  "sandbox_exec_background",
  "sandbox_exec_list",
  "sandbox_exec_status",
  "sandbox_exec_kill",
  // Git: sin esto el trabajo del agente muere con la caja.
  "sandbox_set_bootstrap",
  "sandbox_git_clone",
  "sandbox_git_status",
  "sandbox_git_commit",
  "sandbox_git_push",
  "sandbox_git_pull",
  "sandbox_git_checkout",
  "sandbox_git_log",
  "sandbox_run_cell",
  "sandbox_kernel_restart",
  "agent_run",
  "agent_run_status",
  "agent_run_destroy",
  "templates_list",
  "agent_create",
  "agent_message",
  "agent_list",
  "agent_install_skill",
  "agent_record",
  "agent_recording_start",
  "agent_recording_stop",
  "agent_recording_list",
  "call_create",
  "call_record",
  "call_stop",
  "call_status",
  "call_files",
  "call_transcript",
  "call_destroy",
  "service_start",
  "service_stop",
  "service_status",
  "ghosty_spawn",
  "goose_spawn",
  "sandbox_admin",
  // Rampa de salida de lo efímero a lo permanente. `make_permanent` toma una caja
  // que este grupo YA sabe crear, así que sin ella el ciclo queda cortado: el agente
  // tendría que recargar el conector con `hosting` para no perder su propia caja.
  // `list_machine_tiers` la acompaña porque hay que elegir tier al hacerlo.
  // Mismo patrón por el que `hosting` duplica expose_port / domain_* / logs.
  "make_permanent",
  "list_machine_tiers",
]);

/**
 * Hosting — always-on machines (sandboxes permanentes): catalog, lifecycle,
 * releases (reproducibility) and backups (data).
 *
 * There is no `resize_machine`: `redeploy_machine` IS the resize, by recreating
 * the box at another tier from a release — which is also how a dead machine
 * comes back. `add_machine_disk` still waits on the host contract.
 *
 * Three ways to put new code or config on a machine, cheapest first:
 * `restart_machine` (seconds, nothing downloaded — applies secrets/runspec),
 * `rollback_machine` (fetches a release tarball onto the SAME box) and
 * `redeploy_machine` (a whole new box).
 */
export const FLEET_ALLOWLIST = new Set<string>([
  "fleet_agent_list",
  "fleet_agent_capabilities",
  "fleet_agent_configure",
]);

export const HOSTING_ALLOWLIST = new Set<string>([
  "list_machine_tiers",
  "create_machine",
  "set_machine_sleep",
  "make_permanent",
  "list_machines",
  "release_machine",
  "restore_machine",
  // One-shot: box → code → build → serve → release → domain.
  "launch_app",
  // Releases: the app code, versioned and recoverable.
  "set_machine_runspec",
  "get_machine_runspec",
  "deploy_machine",
  "list_machine_releases",
  "rollback_machine",
  // git push → redeploy (webhook de GitHub).
  "push_deploy",
  "restart_machine",
  "redeploy_machine",
  "delete_machine_release",
  // Las variables de entorno de la app. Sin esto, un agente puede montar la
  // máquina pero no darle su DATABASE_URL — media app en producción.
  "set_machine_secrets",
  "list_machine_secrets",
  "get_machine_logs",
  "unset_machine_secret",
  // Backups: the app data, off-host, included in the price.
  "list_backups",
  "create_backup",
  "restore_machine_from_backup",
  // Serving it. These also live in the `sandbox` group, but a hosting-only
  // agent that can provision and deploy a machine yet cannot put a domain on
  // it is missing the point of hosting — the customer's domain IS the product.
  "sandbox_expose_port",
  "sandbox_domain_add",
  "sandbox_domain_verify",
  "sandbox_domain_list",
  "sandbox_domain_remove",
  "sandbox_logs",
  "grant_access",
  "revoke_access",
  "list_access",
  "list_machine_templates",
  "sandbox_admin",
]);

/** Payments toolset — MercadoPago BYO payment links. */
export const PAYMENTS_ALLOWLIST = new Set<string>([
  "create_payment_link",
  "list_payment_links",
]);

/**
 * Email toolset — transactional send + audience + broadcasts. Includes
 * create_payment_link so an agent can nurture and sell in one flow.
 */
export const EMAIL_ALLOWLIST = new Set<string>([
  "send_email",
  "add_contact",
  "list_contacts",
  "create_broadcast",
  "send_broadcast",
  "list_broadcasts",
  "create_payment_link",
]);

/**
 * Public-safe toolset — minimal surface for B2C / WhatsApp customer-facing
 * agents. Just 3 tools: store a user's attachment, mint a share link for it,
 * and query a known catalog DB read-only. db_select is hard-locked to
 * SELECT-only with anti-stacking, anti-cross-join, anti-schema-enumeration
 * guards (see server.ts:db_select).
 *
 * Deliberately excludes: list_files, db_list (workspace enumeration);
 * db_query (full SQL access); get_file (would need explicit per-tenant
 * file ID injection — easy to expand later); generate_image, voice_tts_create
 * (cost vectors — enable per-tenant via override when paid use case warrants);
 * every delete_* / update_* (destructive); webhooks / websites / secrets
 * (admin surface); research_search / research_scrape (open internet).
 *
 * To grant a specific tenant more reach, override container_config.env in
 * NanoClaw — don't expand this default set.
 */
/**
 * Perfil del directorio de conectores de Claude (`/api/mcp/claude`). Lo que Anthropic
 * revisa y lo que un usuario conecta con un clic, así que se decide lo conservador:
 *
 * - FUERA la generación de imagen, video y audio con IA (`create_or_edit_image`,
 *   `image_generate`, `edit_image`, `video_create`, `avatar_video_create`, `voice_tts_create`,
 *   personajes, proyectos de video con narración, subtítulos): el directorio la prohíbe.
 * - FUERA lo que mueve dinero o factura (links de pago, hosting/máquinas, `make_permanent`,
 *   cajas y `agent_run`, flota, llamadas) y lo que envía correo a terceros.
 * - FUERA lo que guarda o devuelve credenciales (secrets, llaves de IA, webhooks con su
 *   secreto de firma, secrets de máquina).
 *
 * Strict: `run_tool` no puede alcanzar nada de lo de arriba. La URL de siempre (`/api/mcp`)
 * no cambia para nadie.
 */
export const CLAUDE_DIRECTORY_ALLOWLIST = new Set<string>([
  // Archivos (transform/optimize son recortes y compresión deterministas, no IA generativa)
  "list_files", "get_file", "search_files", "upload_file", "update_file", "duplicate_file",
  "delete_file", "restore_file", "list_deleted_files",
  "transform_image", "optimize_image", "describe_image",
  "create_share_link", "list_share_links", "revoke_share_link",
  // Documentos
  "get_docs", "list_documents", "get_document", "create_document", "update_document", "delete_document",
  "duplicate_document", "add_page", "delete_page", "reorder_pages",
  "get_page_html", "set_page_html", "replace_html", "get_section_html", "set_section_html",
  "pdf_to_images", "regenerate_document_page",
  "get_node_outline", "patch_node", "structured_doc", "change_document_format", "apply_brand_kit",
  "wait_for_document", "get_page_screenshot", "get_document_pdf", "export_document",
  "deploy_document", "unpublish_document",
  // Sitios (sin comprar ni dar de alta dominios)
  "list_websites", "get_website", "create_website", "update_website", "delete_website",
  "list_website_files", "upload_website_file", "deploy_website_file", "inject_html", "list_domains",
  // Formularios
  "create_form", "list_forms", "list_form_submissions",
  // Brand kits
  "list_brand_kits", "get_default_brand_kit", "create_brand_kit", "update_brand_kit", "delete_brand_kit",
  "extract_brand_kit_from_url",
  // Bases de datos
  "db_list", "db_get", "db_create", "db_select", "db_query",
  // Investigación web y ojos
  "web_search", "web_linkedin_contacts", "web_fetch", "web_extract", "web_extract_status", "web_crawl", "web_crawl_status", "web_map", "web_interact", "web_monitor_create", "web_monitor_list", "web_monitor_delete",
  "research_search", "research_scrape", "search_stock_photo", "search_icon", "screenshot_url", "audit_page",
  // Cuenta
  "get_usage_stats",
]);

/**
 * Retoques de descripción SÓLO en `/api/mcp/claude`: la definición de la tool es una y la
 * misma, aquí sólo se quita la frase que manda al modelo a una tool que este endpoint no
 * tiene (generar imágenes, llaves) o que nombra a un proveedor. El directorio lo cuenta como
 * instrucción a fuentes externas. `test/claudeDirectoryGroup.test.ts` falla si vuelve a pasar.
 */
export const CLAUDE_DIRECTORY_DESCRIPTION_EDITS: Record<string, Array<[string, string]>> = {
  search_files: [["Requires an AI key (set_ai_key).", "Requires an AI key configured in the EasyBits dashboard."]],
  create_document: [[" TIP: For quotations/invoices use create_quotation — single-step tool.", ""]],
  describe_image: [
    [" Usa gemini-2.5-flash (vision).", ""],
    [", describir un asset antes de editarlo con edit_image.", "."],
  ],
  search_stock_photo: [[" (para generar usa `create_or_edit_image`)", ""]],
  search_icon: [["; para ilustraciones generadas, `create_or_edit_image`.", "."]],
};

export const PUBLIC_SAFE_ALLOWLIST = new Set<string>([
  "upload_file",
  "create_share_link",
  "db_select",
]);

// ── Capability buckets para los PERFILES de la flota ──
// Bloques humanos componibles (Imágenes/Documentos/Investigación). Un perfil = la
// unión de unos cuantos. Reusan tools ya existentes; el bucket "archivos" no se
// define aparte porque SCRIPTING_ALLOWLIST ya trae list/get/upload_file.

/** Imágenes — generar/editar/describir/transformar + IO para traer el resultado. */
export const IMAGENES_ALLOWLIST = new Set<string>([
  "create_or_edit_image", // router: boceto → MAI Flash, final → OpenAI gpt-image-2
  "edit_image", // MAI Image 2.7 Flash edit (OpenAI si hay máscara o stage final)
  "transform_image",
  "optimize_image",
  "describe_image",
  // Fotos de stock: buscar una foto real es distinto de generarla con IA, y es lo
  // que la gente pide la mayor parte de las veces.
  "search_stock_photo",
  // Ojos del agente + iconos: ver lo que hizo y vestirlo. search_icon devuelve SVG
  // inline (sin host externo); screenshot_url captura HTML sin publicar.
  "search_icon", "screenshot_url", "audit_page", "compare_render", "clone_pdf",
  "get_file", "list_files", "upload_file",
]);

/** Documentos — granular por nivel (cumulativo), como DB. Sin tocar DB/sitios.
 * Lectura = listar/consultar/exportar; Escritura = + crear/editar/publicar/páginas;
 * Borrado = + eliminar doc/página/share link. */
export const DOCUMENTOS_READ_ALLOWLIST = new Set<string>([
  "get_document", "list_documents", "get_page_html",
  "export_document", "get_document_pdf",
  "list_share_links",
  "get_file", "list_files",
]);
export const DOCUMENTOS_WRITE_ALLOWLIST = new Set<string>([
  "create_document", "update_document", "open_design_in_editor",
  "add_page", "reorder_pages", "set_page_html",
  "get_node_outline", "patch_node",
  "structured_doc", "deploy_document",
  "create_share_link", "upload_file",
]);
export const DOCUMENTOS_DEL_ALLOWLIST = new Set<string>([
  "delete_document", "delete_page", "revoke_share_link",
]);
/** Compat: el set completo (algún consumidor legacy lo espera). */
export const DOCUMENTOS_ALLOWLIST = new Set<string>([
  ...DOCUMENTOS_READ_ALLOWLIST, ...DOCUMENTOS_WRITE_ALLOWLIST, ...DOCUMENTOS_DEL_ALLOWLIST,
]);

/**
 * Web — buscar, leer, extraer y rastrear. Medido en consultas (bucket propio).
 * `investigacion` (bucket de la flota) es alias del mismo set.
 */
export const WEB_ALLOWLIST = new Set<string>([
  "web_search", "web_linkedin_contacts", "web_fetch", "web_extract", "web_extract_status", "web_crawl", "web_crawl_status", "web_map", "web_interact", "web_monitor_create", "web_monitor_list", "web_monitor_delete", "research_scrape", "research_search",
  "list_files", "upload_file",
]);
export const INVESTIGACION_ALLOWLIST = WEB_ALLOWLIST;

/** Bases de datos — granular por nivel (cumulativo). Administrativo.
 * Lectura = listar/consultar; Escritura = + crear/exec/import; Borrado = + db_delete. */
export const DB_READ_ALLOWLIST = new Set<string>([
  "db_list", "db_get", "db_query", "db_select",
]);
export const DB_WRITE_ALLOWLIST = new Set<string>([
  "db_create", "db_exec", "db_import",
]);
export const DB_DEL_ALLOWLIST = new Set<string>(["db_delete"]);
/** Compat: el set completo (algún consumidor legacy lo espera). */
export const DB_ALLOWLIST = new Set<string>([
  ...DB_READ_ALLOWLIST, ...DB_WRITE_ALLOWLIST, ...DB_DEL_ALLOWLIST,
]);

/** Sitios — websites CRUD + deploy de archivos + inyección de HTML. Administrativo. */
export const SITIOS_ALLOWLIST = new Set<string>([
  "list_sites", "site_set_theme", "site_set_engine",
  "list_websites", "create_website", "update_website", "delete_website",
  "deploy_website_file", "upload_website_file", "list_website_files", "inject_html",
  "list_domains", "add_domain", "verify_domain", "set_domain_website", "delete_domain",
  "configure_domain_dns", "undo_domain_dns",
  "get_file", "list_files", "upload_file",
]);

/** Agente que atiende y mantiene FancyFiles (fancyfiles.app): documentos vivos y leer la web. Nada de
 *  archivos, cajas, cobros ni hosting: es un agente de soporte, no de operación. */
export const FANCYFILES_ALLOWLIST = new Set<string>([
  "live_doc_create", "live_doc_list", "live_doc_get", "live_doc_edit", "live_doc_share", "live_doc_history", "live_doc_export", "live_doc_schedule", "live_doc_delete",
  "web_search", "web_fetch", "web_extract", "web_extract_status", "web_map",
]);

/** Copiloto del panel de crons: leer estado/historial y PROPONER correr o pausar (el humano
 *  aprueba con su sesión). Las tools exigen superusuario; ver mcp/tools/adminCrons.ts. */
export const ADMIN_CRONS_ALLOWLIST = new Set<string>([
  "list_crons", "get_cron_runs", "run_cron", "pause_cron",
  // Crons del propio superusuario: con la llave del copiloto sólo PROPONEN (userCrons.ts).
  "list_my_crons", "create_cron", "update_cron", "delete_cron", "run_my_cron", "wait_cron_run",
]);

/** Bittor de «Mis crons»: los crons propios (con su llave sólo PROPONEN), los NOMBRES de la
 *  bóveda para armar un `exec`/`http` con secretos y leer sus bases. Nada de la plataforma. */
export const MY_CRONS_ALLOWLIST = new Set<string>([
  "list_my_crons", "create_cron", "update_cron", "delete_cron", "run_my_cron", "wait_cron_run",
  "secret_list",
  // Sus bases de EasyBits, SÓLO lectura (databaseOperations rechaza escribir con la llave del copiloto).
  "db_list", "db_query",
]);

/**
 * Scripting (Code Mode) toolset — la superficie MÍNIMA. La idea: el agente
 * descubre y ejecuta cualquier tool vía `discover_tools` + `run_tool` (siempre
 * instalados por server.ts, sobreviven a cualquier disable), o llama la REST
 * API v2 directo desde su Bash con $EASYBITS_API_KEY + $EASYBITS_BASE_URL. Así
 * el contexto NO carga las ~140 schemas (el impuesto fijo que DeepSeek no
 * tolera). Solo dejamos visible el IO de archivos porque el upload multipart es
 * incómodo de armar a mano en un script; todo lo demás se alcanza sin
 * reconectar. Ver memoria todo_pool_agent_scripting_over_tools.
 */
export const SCRIPTING_ALLOWLIST = new Set<string>([
  "list_files",
  "get_file",
  "upload_file",
]);

/**
 * Dynamic-only tools — registradas (así `discover_tools`/`run_tool` las siguen
 * alcanzando) pero ocultas de `tools/list` en TODOS los grupos, incluido `all`
 * y los grupos sin allowlist (`docs`/`sites`/`brand`). Son tools redundantes o
 * legacy que conservamos por compatibilidad pero que no queremos floodeando el
 * selector de tool de ningún agente. NO se borran — se degradan a la vía
 * dinámica. server.ts las deshabilita incondicionalmente tras el allowlist.
 */
/**
 * Scope OCULTO por grupo: tools ALCANZABLES por `run_tool`/`discover_tools` en modo strict,
 * pero NUNCA visibles en `tools/list`.
 *
 * No se suman a `activeAllowlist` — sólo al scope de las meta-tools (ver `server.ts`). Así
 * el pase de `.disable()` las sigue escondiendo, el selector de tool del modelo no engorda,
 * y `toolCount` (que se deriva del allowlist, más abajo) sigue diciendo la verdad.
 *
 * `ghostyapp`: la caja del teléfono publica sitios desde una skill de code-mode, que llama
 * `run_tool`. No necesita las nueve schemas en su contexto para eso.
 *
 * ⚠️ Set propio y no `SITIOS_ALLOWLIST`: aquél trae además `get_file`/`list_files`/
 * `upload_file`, o sea que metería IO de archivos en el scope del teléfono sin quererlo.
 */
export const GROUP_HIDDEN_SCOPE: Partial<Record<ToolGroupKey, Set<string>>> = {
  ghostyapp: new Set<string>([
    "create_website",
    "get_website",
    "update_website",
    "delete_website",
    "deploy_website_file",
    "upload_website_file",
    "list_website_files",
    "inject_html",
    "list_websites",
  ]),
};

export const DYNAMIC_ONLY_TOOLS = new Set<string>([
  // Sistema viejo de share-token — superado por create/list/revoke_share_link
  "generate_share_token", "list_share_tokens", "revoke_share_token",
  "list_permissions", "revoke_permission",
  // Duplicados exactos de tools más nuevas
  "extract_brand_kit", // → extract_brand_kit_from_url
  "generate_document", // → create_document (path streaming)
]);

/**
 * Map of group key → allowlist. Groups without an entry load the full tool
 * set of their registered categories (no name-level filtering).
 */
export const GROUP_ALLOWLISTS: Partial<Record<ToolGroupKey, Set<string>>> = {
  core: CORE_ALLOWLIST,
  ghosty: GHOSTY_ALLOWLIST,
  ghostyapp: GHOSTYAPP_ALLOWLIST,
  design: DESIGN_ALLOWLIST,
  magnet: MAGNET_ALLOWLIST,
  video: VIDEO_ALLOWLIST,
  sandbox: SANDBOX_ALLOWLIST,
  fleet: FLEET_ALLOWLIST,
  hosting: HOSTING_ALLOWLIST,
  payments: PAYMENTS_ALLOWLIST,
  email: EMAIL_ALLOWLIST,
  "public-safe": PUBLIC_SAFE_ALLOWLIST,
  claude: CLAUDE_DIRECTORY_ALLOWLIST,
  scripting: SCRIPTING_ALLOWLIST,
  imagenes: IMAGENES_ALLOWLIST,
  documentos: DOCUMENTOS_READ_ALLOWLIST,
  "documentos-write": DOCUMENTOS_WRITE_ALLOWLIST,
  "documentos-del": DOCUMENTOS_DEL_ALLOWLIST,
  web: WEB_ALLOWLIST,
  investigacion: INVESTIGACION_ALLOWLIST,
  db: DB_READ_ALLOWLIST,
  "db-write": DB_WRITE_ALLOWLIST,
  "db-del": DB_DEL_ALLOWLIST,
  sitios: SITIOS_ALLOWLIST,
  "admin-crons": ADMIN_CRONS_ALLOWLIST,
  "my-crons": MY_CRONS_ALLOWLIST,
  fancyfiles: FANCYFILES_ALLOWLIST,
};

// Keep `toolCount` honest: derive it from the real allowlist size for every
// group that has one (kills metadata drift — a tool added to an allowlist is
// reflected automatically). Groups without a curated allowlist keep the manual
// count set above.
for (const g of TOOL_GROUPS) {
  const al = GROUP_ALLOWLISTS[g.key];
  if (al) g.toolCount = al.size;
}
// ⚠️ `toolCount` sale SÓLO de `GROUP_ALLOWLISTS`, jamás de `GROUP_HIDDEN_SCOPE`: aquéllas
// son las que el usuario ve en `tools/list`, y sumar las ocultas haría que el catálogo
// prometiera más tools de las que enseña.

/** ¿Este grupo acota `run_tool` por sí solo? (no confundir con el bucket `scripting`). */
/** Buckets strict que NO son grupos de conector (no salen en TOOL_GROUPS ni en el menú). */
const STRICT_BUCKETS = new Set<string>(["admin-crons", "my-crons", "fancyfiles"]);

export function isStrictGroup(key: string): boolean {
  if (STRICT_BUCKETS.has(key)) return true;
  return TOOL_GROUPS.some((g) => g.key === key && g.strict === true);
}

// ─────────────────────────────────────────────────────────────────────────────
// PERFILES de la flota (Tool Profiles)
//
// Un perfil = un set nombrado de capability buckets, presentado al user como un
// preset (ej. "Público" = creativo sin admin). Se ENTREGA al worker como la lista
// de grupos que su MCP easybits pide (`--tools scripting,imagenes,documentos,…`):
// `scripting` da la superficie lean (Code Mode) y el enforcement bound de
// run_tool; los buckets definen qué alcanza. v1 ships un solo preset; más
// presets (Creativo/Admin/Lectura) y edición tool-level llegan después.
// ─────────────────────────────────────────────────────────────────────────────

export interface ToolProfile {
  key: string;
  label: string;
  description: string;
  /** Capability buckets que el agente PUEDE usar (además del `scripting` base). */
  buckets: ToolGroupKey[];
}

export const TOOL_PROFILES: Record<string, ToolProfile> = {
  publico: {
    key: "publico",
    label: "Público",
    description:
      "Creativo, sin administración. Crea imágenes y documentos, investiga, maneja archivos y envía correo (send_email) — pero NO bases de datos, sitios, secrets ni sandboxes. Ideal para un agente de cara al cliente.",
    buckets: ["imagenes", "documentos", "documentos-write", "investigacion", "email"],
  },
};

export const DEFAULT_PROFILE = "publico";

/**
 * Buckets de capacidad que un user de la flota puede prender/apagar por agente
 * (la UI los muestra como checkboxes). `admin: true` = capacidad sensible
 * (escribe/borra/infra) — la UI la pinta aparte y apagada por defecto en Público.
 * Orden = orden en la UI.
 */
// `levels` (cumulativo, opcional) → el bucket se rinde como selector Off/…/… en vez
// de un switch. Cada nivel activa un SET de bucket keys (unión de allowlists).
export const FLEET_BUCKETS: Array<{
  key: ToolGroupKey; label: string; description: string; admin?: boolean;
  levels?: { key: string; label: string; buckets: ToolGroupKey[] }[];
}> = [
  { key: "imagenes", label: "Imágenes", description: "Generar, editar y describir imágenes." },
  {
    key: "documentos", label: "Documentos", description: "Consultar, crear, editar y publicar documentos.",
    levels: [
      { key: "read", label: "Lectura", buckets: ["documentos"] },
      { key: "write", label: "Escritura", buckets: ["documentos", "documentos-write"] },
      { key: "del", label: "Borrado", buckets: ["documentos", "documentos-write", "documentos-del"] },
    ],
  },
  { key: "investigacion", label: "Web", description: "Buscar, leer, extraer registros y rastrear sitios." },
  { key: "video", label: "Video", description: "Generar video y personajes." },
  { key: "email", label: "Email", description: "Enviar correos y newsletters." },
  // "Pagos" (bucket nativo EasyBits) se solapa con el conector MercadoPago code-mode
  // (llave del tenant, lo que usa la flota) → quitado del menú para no duplicar.
  {
    key: "db", label: "Bases de datos", description: "Consultar y administrar bases de datos.", admin: true,
    levels: [
      { key: "read", label: "Lectura", buckets: ["db"] },
      { key: "write", label: "Escritura", buckets: ["db", "db-write"] },
      { key: "del", label: "Borrado", buckets: ["db", "db-write", "db-del"] },
    ],
  },
  { key: "sitios", label: "Sitios web", description: "Crear y publicar sitios.", admin: true },
];

/** Inverso de profileToToolsParam: extrae los buckets activos de un `?tools=` value. */
export function toolsParamToBuckets(param?: string | null): Set<string> {
  const parts = (param ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return new Set(parts.filter((p) => p !== "scripting"));
}

/** Arma el `?tools=` value desde un set de buckets (siempre antepone scripting). */
export function bucketsToToolsParam(buckets: string[]): string {
  return ["scripting", ...buckets].join(",");
}

/**
 * Resuelve un perfil al valor de `EASYBITS_TOOL_GROUP` / `?tools=` que consume el
 * worker: SIEMPRE antepone `scripting` (superficie lean + enforcement) seguido de
 * los buckets del perfil. Desconocido → solo `scripting` (lo más restrictivo).
 */
export function profileToToolsParam(profileKey: string): string {
  const p = TOOL_PROFILES[profileKey];
  return ["scripting", ...(p?.buckets ?? [])].join(",");
}
