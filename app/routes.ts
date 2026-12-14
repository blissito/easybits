import {
  type RouteConfig,
  index,
  layout,
  prefix,
  route,
} from "@react-router/dev/routes";

export default [
  // public tienda
  // index("routes/tienda.tsx"),
  route("/inicio?", "routes/home/home.tsx"), // this is gold ⭐️
  route("/propuesta-home", "routes/home/propuesta.tsx"), // borrador de estrategia, no enlazado
  // public assetLanding
  ...prefix("tienda", [
    index("routes/assets/publicStore.tsx"),
    route(":assetSlug", "routes/assets/PublicCustomLanding.tsx"),
  ]),

  route("/dominio-personalizado", "routes/domains.tsx"),
  route("/login/revisor", "routes/login.revisor.tsx"),
  route("/login/:success?", "routes/login.tsx"),
  route("/logout", "routes/logout.tsx"),
  route("/preview", "routes/preview.tsx"),
  route("/onboarding", "routes/onboarding/onboarding.tsx"),
  // Aterrizaje del checkout del trial: siembra el perfil mínimo y deja al
  // usuario en su panel de developer, sin pasar por el onboarding.
  route("/trial-welcome", "routes/trial-welcome.ts"),
  route("/planes", "routes/planes.tsx"),
  // /precios es el nombre que la gente teclea; la página es /planes.
  route("/precios", "routes/precios.ts"),
  route("/funcionalidades", "routes/funcionalidades.tsx"),
  // Una página por pilar vendible. /funcionalidades es el índice que las enlaza;
  // estas son las que aterrizan una búsqueda o un anuncio. Comparten andamio en
  // routes/product/ProductPage.tsx y sus precios salen del catálogo, no de prosa.
  route("/sandboxes", "routes/sandboxes.tsx"),
  route("/hosting", "routes/hosting.tsx"),
  route("/web", "routes/web.tsx"),
  route("/flota", "routes/flota.tsx"),
  route("/bases-de-datos", "routes/bases-de-datos.tsx"),
  route("/eve", "routes/eve.tsx"),
  route("/cuanto-cuesta-mi-agente", "routes/cuanto-cuesta-mi-agente.tsx"),
  route("/calculadora", "routes/calculadora.ts"),
  route("/developers", "routes/developers.tsx"),
  route("/brand", "routes/brand.tsx"),
  route("/mcp", "routes/mcp-page.tsx"),
  route("/mcp/apps", "routes/mcp-apps.tsx"),
  route("/mcp/apps/:appName", "routes/mcp-apps-demo.tsx"),
  // Cada sección de /docs en markdown crudo (agent-first). Declarada ANTES de /docs.
  route("/docs.md", "routes/docs.$section.md.ts", { id: "docs-md-full" }),
  route("/docs/:section.md", "routes/docs.$section.md.ts"),
  route("/docs", "routes/docs.tsx"),
  // Referencia OpenAPI (Scalar por CDN). La spec es estática: /openapi.yaml en public/.
  route("/docs/api", "routes/docs.api.tsx"),
  // Docs en inglés ("lo que vende"): página desde markdown + gemelos .md + índice.
  route("/en/docs", "routes/en.docs.tsx"),
  route("/en/docs.md", "routes/docs.$section.md.ts", { id: "en-docs-md-full" }),
  route("/en/docs/:section.md", "routes/docs.$section.md.ts", { id: "en-docs-md" }),
  route("/en/llms.txt", "routes/llms.txt.ts", { id: "en-llms" }),
  // MCP de la documentación (JSON-RPC sin auth): search_docs / read_doc / list_docs / tools_catalog.
  route("/mcp/docs", "routes/mcp.docs.ts"),
  route("/status", "routes/status.tsx"),
  route("/blog", "routes/blog.tsx"),
  route("/aprende.md", "routes/aprende.md.ts", { id: "aprende-md-index" }),
  route("/aprende/:curso.md", "routes/aprende.md.ts", { id: "aprende-md-course" }),
  route("/aprende/:curso/:leccion.md", "routes/aprende.md.ts", { id: "aprende-md-lesson" }),
  route("/aprende", "routes/aprende.tsx"),
  route("/aprende/:curso", "routes/aprende.$curso.tsx"),
  route("/aprende/:curso/certificado", "routes/aprende.$curso.certificado.tsx"),
  route("/aprende/:curso/certificado/:token", "routes/aprende.$curso.certificado.$token.tsx"),
  route("/aprende/:curso/:leccion", "routes/aprende.$curso.$leccion.tsx"),
  route("/blog/:slug", "routes/blog.$slug.tsx"),
  route("/sitemap.xml", "routes/sitemap.xml.ts"),
  route("/robots.txt", "routes/robots.txt.ts"),
  route("/llms.txt", "routes/llms.txt.ts"),
  // Buzones de eventos: receptor público (el token de la URL es la autorización).
  route("/hooks/:token", "routes/hooks/receive.ts"),
  // Índice → secciones sueltas (1-12 KB) y volcado completo. Ver llms.txt.ts.
  route("/llms-full.txt", "routes/llms-full.txt.ts"),
  route("/llms/:section", "routes/llms.$section.txt.ts"),
  // Catálogo de tools SIN auth: evaluar el producto no debería exigir cuenta.
  route("/api/tools.json", "routes/api/tools.json.ts"),
  route("/terminos-y-condiciones", "routes/terminos.tsx"),
  route("/aviso-de-privacidad", "routes/aviso.tsx"),
  // public video link @todo revisit private only? tokens?
  route("/videos/:storageKey", "routes/videos/public.tsx"),
  // Hosted standalone form (intake) — served at /f/:slug
  route("/f/:slug", "routes/f.$slug.tsx"),
  route("/replay/:token", "routes/replay.$token.tsx"),
  // embed share
  route("/embed/video/:storageKey", "routes/videos/video.tsx"),
  // AI Chat
  route("/ai-chat", "routes/ai-chat.tsx"),
  // POC público: visualización de la flota (cajas + agentes) con textura de fieltro
  route("/flota-poc", "routes/flota-poc.tsx"),

  // user dash
  ...prefix("dash", [
    route("compras/:assetId", "routes/purchase_detail.tsx"),
    route("compras/:assetSlug/review", "routes/assets/ReviewAsset.tsx"),
    layout("components/DashLayout/DashLayout.tsx", [
      index("routes/dash-redirect.tsx"),
      route("estadisticas", "routes/stats.tsx"),
      ...prefix("assets", [
        index("routes/assets/assets.tsx"),
        route(":assetId/edit", "routes/assets/EditAsset.tsx"),
        // Book editor
        route(":assetId/book-editor", "routes/dash/assets/book-editor.tsx"),
        route(":assetId/book-editor/:chapterId", "routes/dash/assets/book-chapter.tsx"),
      ]),
      route("tienda", "routes/store.tsx"),

      route("ventas", "routes/sales.tsx"),
      route("clientes", "routes/clients.tsx"),

      route("compras", "routes/purchases.tsx"),
      // Presentations
      ...prefix("presentations", [
        index("routes/dash/presentations/list.tsx"),
        route("new", "routes/dash/presentations/new.tsx"),
        route(":id", "routes/dash/presentations/editor.tsx"),
      ]),
      // Landings
      // Landings v2
      // Landings v3
      // Landings v4
      // Landings v1–v4 se retiraron (2026-09-16): la única superficie es /dash/sitios.
      // Los sitios ya publicados siguen sirviéndose por /s/:slug (Website).
      // Sitios: creador de sitios (static + webapp) — chat + preview + publicar
      ...prefix("sitios", [
        index("routes/dash/sitios/list.tsx"),
        route("new", "routes/dash/sitios/new.tsx"),
        // La conversación vive en /c/:id; la liga vieja redirige.
        route(":id", "routes/dash/sitios/legacy-redirect.ts"),
      ]),
      // Documents
      ...prefix("documents", [
        index("routes/dash/documents/list.tsx"),
        route("new", "routes/dash/documents/new.tsx"),
        route("directions", "routes/dash/documents/directions.tsx"),
        route(":id", "routes/dash/documents/editor.tsx"),
      ]),
      // Videos
      ...prefix("videos", [
        index("routes/dash/videos/list.tsx"),
        route("new", "routes/dash/videos/new.tsx"),
        route(":id", "routes/dash/videos/detail.tsx"),
      ]),
      ...prefix("video-projects", [
        index("routes/dash/video-projects/list.tsx"),
        route(":id", "routes/dash/video-projects/detail.tsx"),
      ]),
      route("characters", "routes/dash/characters.tsx"),
      route("brand-kits", "routes/dash/brand-kits.tsx"),
      route("packs", "routes/dash/packs.tsx"),
      route("forms", "routes/dash/forms.tsx"),
      route("forms/:id", "routes/dash/forms.$id.tsx"),
      route("archivos", "routes/files.tsx"),
      route("chime-poc", "routes/dash/chime-poc.tsx"),
      route("perfil", "routes/profile/profile.tsx"),
      // Ghosty Teams — lanzar/abrir el chat de equipo (redirige a la instancia)
      route("teams", "routes/dash/teams.tsx"),
      // Hosting: el panel del DUEÑO de un sitio (su URL, dominios, versiones,
      // variables y logs). Distinto de /dash/flota, que es el HUD de capacidad
      // de los agentes: ahí una caja de hosting salía como un cuadrito con el
      // nombre de su template y nada más, así que quien tenía un sitio no
      // tenía dónde verlo. La versión anterior (routes/dash/hosting/*, mezclada
      // con WhatsApp) se borró en ce77fcd8; ésta se reescribió desde la API.
      route("hosting", "routes/dash/hosting.tsx"),
      // «Importar desde GitHub»: instalar la App ghosty-studio y volver.
      route("hosting/github/connect", "routes/dash/hosting-github-connect.ts"),
      route("hosting/github/callback", "routes/dash/hosting-github-callback.ts"),
      // Conector Mailmask (EasyBits como cliente OAuth): DNS automático de dominios propios.
      route("integrations/mailmask/connect", "routes/dash/mailmask-connect.ts"),
      route("integrations/mailmask/callback", "routes/dash/mailmask-callback.ts"),
      // Panel de la flota: roster de agentes, canales, capacidades, skills y ensayo.
      route("flota", "routes/dash/flota.tsx"),
      // La vista anterior (acordeón + modal de capacidades) sigue accesible mientras
      // se termina de portar lo que aún sólo vive ahí (tokens, cajas, inbox WABA…).
      route("flota-clasica", "routes/dash/fleet-agents.tsx"),

      // Descarga de un skill como .zip (ruta de RECURSO: el bucket público no manda
      // CORS, así que el zip se arma en el servidor)
      route("flota/skill/:fleetAgentId/:skillId", "routes/dash/flota.skill.tsx"),
      // Poll resiliente del HUD de la flota (JSON, no tumba la página en deploys)
      route("flota/poll", "routes/dash/fleet-agents.poll.tsx"),
      // Cuentas de clientes — roster + "operar como" (impersonation)
      route("cuentas", "routes/dash/cuentas.tsx"),
      // Email — audiencia + newsletters
      route("email", "routes/dash/email/email.tsx"),
      // Developer dashboard
      layout("routes/dash/developer/developer.tsx", [
        ...prefix("developer", [
          index("routes/dash/developer/keys.tsx"),
          route("files", "routes/dash/developer/files.tsx"),
          route("providers", "routes/dash/developer/providers.tsx"),
          route("setup", "routes/dash/developer/setup.tsx"),
          route("mcp", "routes/dash/developer/mcp.tsx"),
          route("websites", "routes/dash/developer/websites.tsx"),
          route("workspaces", "routes/dash/developer/workspaces.tsx"),
          route("webhooks", "routes/dash/developer/webhooks.tsx"),
          route("crons", "routes/dash/developer/crons.tsx"),
          route("inboxes", "routes/dash/developer/inboxes.tsx"),
          route("databases", "routes/dash/developer/databases.tsx"),
          route("domains", "routes/dash/developer/domains.tsx"),
          route("secrets", "routes/dash/developer/secrets.tsx"),
          route("payments", "routes/dash/developer/payments.tsx"),
        ]),
      ]),
      // Admin dashboard
      layout("routes/dash/admin/admin.tsx", [
        ...prefix("admin", [
          index("routes/dash/admin/users.tsx"),
          route("metrics", "routes/dash/admin/metrics.tsx"),
          route("crons", "routes/dash/admin/crons.tsx"),
      route("blog", "routes/dash/admin/blog.tsx"),
        ]),
      ]),
    ]),
  ]),
  // Chat general: /c empieza uno (el prompt del hero) y /c/:id es cada conversación.
  layout("components/DashLayout/DashLayout.tsx", { id: "chat-layout" }, [
    route("c", "routes/dash/inicio.tsx"),
    route("c/:id", "routes/dash/sitios/editor.tsx"),
  ]),
  route("/edicion", "routes/store/storeEdition.tsx"),
  // multipar upload
  route("api/upload", "routes/api/v1/upload.ts"),
  // MCP
  route("api/mcp", "routes/api/mcp.ts"),
  // Mismo endpoint con el toolset en el path: los clientes MCP estrictos comparan
  // el `resource` de la metadata contra la URL registrada, y un `?tools=` en el
  // query nunca coincide. Con el toolset en el path sí.
  route("api/mcp/:tools", "routes/api/mcp.ts", { id: "api-mcp-toolset" }),
  // SSE
  route("api/sse/files", "routes/api/sse/files.ts"),
  // Cron
  route("api/cron/purge-files", "routes/api/cron/purge-files.ts"),
  route("api/cron/purge-machines", "routes/api/cron/purge-machines.ts"),
  route("api/cron/backup-agents", "routes/api/cron/backup-agents.ts"),
  route("api/cron/backup-machines", "routes/api/cron/backup-machines.ts"),
  route("api/cron/expire-work-boxes", "routes/api/cron/expire-work-boxes.ts"),
  route("api/cron/prune-backups", "routes/api/cron/prune-backups.ts"),
  route("api/cron/purge-keys", "routes/api/cron/purge-keys.ts"),
  route("api/cron/reap-embed-agents", "routes/api/cron/reap-embed-agents.ts"),
  route("api/cron/sweep-fleet-memory", "routes/api/cron/sweep-fleet-memory.ts"),
  route("api/cron/reap-service-boxes", "routes/api/cron/reap-service-boxes.ts"),
  route("api/cron/purge-notifications", "routes/api/cron/purge-notifications.ts"),
  route("api/cron/check-hosting", "routes/api/cron/check-hosting.ts"),
  route("api/cron/sweep-web-jobs", "routes/api/cron/sweep-web-jobs.ts"),
  route("api/cron/check-web", "routes/api/cron/check-web.ts"),
  route("api/cron/schedule", "routes/api/cron/schedule.ts"),
  route("api/cron/dispatch-user-crons", "routes/api/cron/dispatch-user-crons.ts"),
  // Webhooks (inbound from external providers)
  route("api/webhooks/mercadopago", "routes/api/webhooks/mercadopago.ts"),
  // Unsubscribe (public)
  route("u/unsubscribe", "routes/u.unsubscribe.tsx"),
  // Health
  route("api/health", "routes/api/health.ts"),
  route("api/health/web", "routes/api/health.web.ts"),
  route("api/version", "routes/api/version.ts"),
  // v2
  ...prefix("api/v2", [
    route("agents", "routes/api/v2/agents.ts"),
    route("agents/ghosty", "routes/api/v2/agents-ghosty.ts"),
    route("agents/autonomous", "routes/api/v2/agents-autonomous.ts"),
    route("agents/lookup", "routes/api/v2/agents-lookup.ts"),
    route("agents/apply", "routes/api/v2/agents-apply.ts"),
    route("studio/ingest", "routes/api/v2/studio-ingest.ts"),
    route("calls", "routes/api/v2/calls.ts"),
    route("calls/files", "routes/api/v2/calls.files.ts"),
    route("calls/transcript", "routes/api/v2/calls.transcript.ts"),
    route("calls/:id/record", "routes/api/v2/calls.$id.record.ts"),
    route("calls/:id/stop", "routes/api/v2/calls.$id.stop.ts"),
    route("calls/:id/list", "routes/api/v2/calls.$id.list.ts"),
    route("calls/:id/status", "routes/api/v2/calls.$id.status.ts"),
    route("calls/:id/transcript", "routes/api/v2/calls.$id.transcript.ts"),
    route("calls/:id/files", "routes/api/v2/calls.$id.files.ts"),
    route("calls/:id/destroy", "routes/api/v2/calls.$id.destroy.ts"),
    route("agents/:id", "routes/api/v2/agent.ts"),
    route("agents/:id/message", "routes/api/v2/agent-message.ts"),
    route("agents/:id/prompt", "routes/api/v2/agent-prompt.ts"),
    route("agents/:id/export", "routes/api/v2/agent-export.ts"),
    route("agents/:id/apply", "routes/api/v2/agent-apply.ts"),
    // Config de agentes con máquina (ghosty-lite / goose), contrato de gs.
    route("agents/:id/files/*", "routes/api/v2/agent-files.ts"),
    route("agents/:id/skills/:slug", "routes/api/v2/agent-skill.ts"),
    route("agents/:id/mcp", "routes/api/v2/agent-mcp.ts"),
    route("agents/:id/restart", "routes/api/v2/agent-restart.ts"),
    // Un turno a texto, sin stream: el "Probar" del panel por token (verificación desde la API).
    route("agents/:id/try", "routes/api/v2/agent-try.ts"),
    route("agents/:id/lost", "routes/api/v2/agent-lost.ts"),
    route("agents/:id/revive", "routes/api/v2/agent-revive.ts"),
    route("agents/:id/extend", "routes/api/v2/agent-extend.ts"),
    route("agents/:id/suspend", "routes/api/v2/agent-suspend.ts"),
    route("agents/:id/resume", "routes/api/v2/agent-resume.ts"),
    route("agents/:id/whatsapp/status", "routes/api/v2/agent-whatsapp-status.ts"),
    route("agents/:id/whatsapp/link", "routes/api/v2/agent-whatsapp-link.ts"),
    route("agents/:id/whatsapp/unlink", "routes/api/v2/agent-whatsapp-unlink.ts"),
    // FleetAgent — superficie WhatsApp always-on que rutea a workers efímeros
    route("fleet-agents", "routes/api/v2/fleet-agents.ts"),
    route("fleet-agents/wa-action", "routes/api/v2/fleet-agents.wa-action.ts"),
    // Aprobaciones de la flota (reglas «preguntar»): el worker pregunta, la persona decide.
    route("fleet-agents/approvals/check", "routes/api/v2/fleet-agents.approvals.check.ts"),
    route("fleet-agents/approvals/:approvalId/:decision", "routes/api/v2/fleet-agents.approvals.$approvalId.$decision.ts"),
    route("fleet-agents/:fleetAgentId/approvals", "routes/api/v2/fleet-agents.$fleetAgentId.approvals.ts"),
    route("fleet-agents/:fleetAgentId/tool-rules", "routes/api/v2/fleet-agents.$fleetAgentId.tool-rules.ts"),
    route("fleet-agents/:fleetAgentId/delete", "routes/api/v2/fleet-agents.$fleetAgentId.delete.ts"),
    route("fleet-agents/:fleetAgentId/message", "routes/api/v2/fleet-agents.$fleetAgentId.message.ts"),
    route("fleet-agents/:fleetAgentId/message-stream", "routes/api/v2/fleet-agents.$fleetAgentId.message-stream.ts"),
    route("fleet-agents/:fleetAgentId/messages", "routes/api/v2/fleet-agents.$fleetAgentId.messages.ts"),
    route("fleet-agents/:fleetAgentId/group", "routes/api/v2/fleet-agents.$fleetAgentId.group.ts"),
    route("fleet-agents/:fleetAgentId/capabilities", "routes/api/v2/fleet-agents.$fleetAgentId.capabilities.ts"),
    route("fleet-agents/:fleetAgentId/tokens", "routes/api/v2/fleet-agents.$fleetAgentId.tokens.ts"),
    route("fleet-agents/:fleetAgentId/session-token", "routes/api/v2/fleet-agents.$fleetAgentId.session-token.ts"),
    route("fleet-agents/:fleetAgentId/voices", "routes/api/v2/fleet-agents.$fleetAgentId.voices.ts"),
    route("fleet-agents/:fleetAgentId/voice-preview", "routes/api/v2/fleet-agents.$fleetAgentId.voice-preview.ts"),
    route("fleet-agents/:fleetAgentId/connect", "routes/api/v2/fleet-agents.$fleetAgentId.connect.ts"),
    route("fleet-agents/:fleetAgentId/groups", "routes/api/v2/fleet-agents.$fleetAgentId.groups.ts"),
    // Export de la sesión Baileys (salud + llaves) para migrar a gs — sólo dueño, sólo lectura
    route("fleet-agents/:fleetAgentId/baileys/export", "routes/api/v2/fleet-agents.$fleetAgentId.baileys.export.ts"),
    // Always-on `render` MCP for fleet agents (PDF/screenshots/audit via the on-demand render-svc box)
    route("fleet-render/:fleetAgentId/mcp", "routes/api/v2/fleet-render.$fleetAgentId.mcp.ts"),
    route("fleet-artifact/:fleetAgentId/mcp", "routes/api/v2/fleet-artifact.$fleetAgentId.mcp.ts"),
    // Always-on `vision` MCP for fleet agents — see_image (Gemini) so a text-only engine SEES an image instead of confabulating
    route("fleet-vision/:fleetAgentId/mcp", "routes/api/v2/fleet-vision.$fleetAgentId.mcp.ts"),
    // Admin MCP for fleet agents — gestiona números/identidad/capacidades; inyectado SOLO en turnos admin
    route("fleet-admin/:fleetAgentId/mcp", "routes/api/v2/fleet-admin.$fleetAgentId.mcp.ts"),
    // WABA channel — Formmy forwards inbound here; partner writes per-number config
    route("fleet-agents/:fleetAgentId/waba/message", "routes/api/v2/fleet-agents.$fleetAgentId.waba.message.ts"),
    route("fleet-agents/:fleetAgentId/waba/trigger-reply", "routes/api/v2/fleet-agents.$fleetAgentId.waba.trigger-reply.ts"),
    route("fleet-agents/:fleetAgentId/waba/config", "routes/api/v2/fleet-agents.$fleetAgentId.waba.config.ts"),
    // Inbox WABA — conversaciones de un número (dashboard, on-demand)
    route("fleet-agents/:fleetAgentId/waba-inbox", "routes/api/v2/fleet-agents.$fleetAgentId.waba-inbox.ts"),
    // WABA connect (EasyBits as Formmy partner) — Embedded Signup popup + callback
    route("fleet-agents/:fleetAgentId/waba/connect/start", "routes/api/v2/fleet-agents.$fleetAgentId.waba.connect-start.ts"),
    route("fleet-agents/:fleetAgentId/waba/connect", "routes/api/v2/fleet-agents.$fleetAgentId.waba.connect.ts"),
    // WhatsApp Business Cloud API (Meta) — webhook de verificación + eventos
    route("whatsapp/webhook", "routes/api/v2/whatsapp-webhook.ts"),
    route("agents/:id/skills", "routes/api/v2/agent-skills.ts"),
    route("agents/:id/skills/import", "routes/api/v2/agent-skills-import.ts"),
    route("agents/:id/mcps", "routes/api/v2/agent-mcps.ts"),
    route("agents/:id/admin", "routes/api/v2/agent-admin.ts"),
    route("sandbox/:id/admin", "routes/api/v2/sandbox-admin.ts"),
    // Adopción formal: transfiere DB + caja del team de plataforma → user (ADMIN).
    route("admin/adopt-team", "routes/api/v2/admin.adopt-team.ts"),
    route("admin/crons", "routes/api/v2/admin.crons.ts"),
    route("admin/crons/:key/:action", "routes/api/v2/admin.crons.$key.$action.ts"),
    // Copiloto del panel de crons (sesión de superusuario) + aprobación humana de sus propuestas.
    route("admin/copilot/chat", "routes/api/v2/admin.copilot.chat.ts"),
    route("copilot/crons/chat", "routes/api/v2/copilot.crons.chat.ts"),
    // Raw sandboxes (microVMs) — backs @easybits.cloud/sdk eb.sandboxes.*
    route("sandboxes", "routes/api/v2/sandboxes-collection.ts"),
    route("sandboxes/:id", "routes/api/v2/sandbox.ts"),
    route("sandboxes/:id/bg", "routes/api/v2/sandbox-bg.ts"),
    route("sandboxes/:id/bg/:execId", "routes/api/v2/sandbox-bg-detail.ts"),
    // Alias del kill: los docs publicaron esta ruta, el código solo tenía DELETE.
    route(
      "sandboxes/:id/bg/:execId/kill",
      "routes/api/v2/sandbox-bg-kill.ts"
    ),
    route("sandboxes/:id/files/:op", "routes/api/v2/sandbox-files.ts"),
    route("sandboxes/:id/git/:op", "routes/api/v2/sandbox-git.ts"),
    route("sandboxes/:id/:action", "routes/api/v2/sandbox-action.ts"),
    // Snapshots catalog (copy-on-write clone sources) — backs eb.sandboxes.snapshots.*
    route("snapshots", "routes/api/v2/snapshots-collection.ts"),
    route("snapshots/:id", "routes/api/v2/snapshot-item.ts"),
    // Plantillas derivadas (template-snapshot) — backs eb.sandboxes.templateSnapshots.*
    route("template-snapshots", "routes/api/v2/template-snapshots-collection.ts"),
    route("template-snapshots/:id", "routes/api/v2/template-snapshot-item.ts"),
    // Always-on hosting (máquinas permanentes) — backs eb.machines.*
    route("machines/tiers", "routes/api/v2/machines-tiers.ts"),
    route("machines", "routes/api/v2/machines-collection.ts"),
    // Una app en producción en UNA llamada (el `fly launch` de EasyBits).
    // Antes de machines/:id para que "launch" no se coma el :id.
    route("machines/launch", "routes/api/v2/machines-launch.ts"),
    route("machines/adopt", "routes/api/v2/machines-adopt.ts"),
    route("machines/:id", "routes/api/v2/machine.ts"),
    // Releases (código reproducible) + backups (datos) de una máquina.
    route("machines/:id/runspec", "routes/api/v2/machine-runspec.ts"),
    route("machines/:id/releases", "routes/api/v2/machine-releases.ts"),
    route("machines/:id/rollback", "routes/api/v2/machine-rollback.ts"),
    // Reinicio en caliente: aplica secretos/runspec sin bajar ni construir nada.
    route("machines/:id/restart", "routes/api/v2/machine-restart.ts"),
    route("machines/:id/backups", "routes/api/v2/machine-backups.ts"),
    // Secretos de la app: valores al vault, sólo sus nombres al runspec.
    route("machines/:id/secrets", "routes/api/v2/machine-secrets.ts"),
    route("machines/:id/logs", "routes/api/v2/machine-logs.ts"),
    // Push-deploy: webhook de GitHub → redeploy desde el repo de la máquina.
    route("machines/:id/push-deploy", "routes/api/v2/machine-push-deploy.ts"),
    route("machines/:id/github-hook", "routes/api/v2/machine-github-hook.ts"),
    // Webhook ÚNICO de la GitHub App: push de cualquier repo importado.
    route("github/app-hook", "routes/api/v2/github-app-hook.ts"),
    // Colección aparte a propósito: recrear desde un release debe funcionar
    // cuando la máquina original YA NO EXISTE.
    route("machine-releases/:id/redeploy", "routes/api/v2/machine-release-redeploy.ts"),
    // eb.compute / eb.llm — retirados el 14-dic-2026: responden 410 (ver app/.server/llmRetired.ts)
    route("compute/v1/chat/completions", "routes/api/v2/compute-chat.ts"),
    route("llm/v1/chat/completions", "routes/api/v2/llm-proxy.ts"),
    route("llm/v1/models", "routes/api/v2/llm-models.ts"),
    route("llm/balance", "routes/api/v2/llm-balance.ts"),
    route("llm/recharge", "routes/api/v2/llm-recharge.ts"),
    route("public-stats", "routes/api/v2/public-stats.ts"),
    route("templates", "routes/api/v2/templates.ts"),
    route("files", "routes/api/v2/files.ts"),
    route("files/search", "routes/api/v2/file-search.ts"),
    route("stock-photos", "routes/api/v2/stock-photos.ts"),
    route("icons", "routes/api/v2/icons.ts"),
    route("screenshots", "routes/api/v2/screenshots.ts"),
    route("audits", "routes/api/v2/audits.ts"),
    route("render/compare", "routes/api/v2/render-compare.ts"),
    route("files/bulk-delete", "routes/api/v2/files-bulk-delete.ts"),
    route("files/bulk-upload", "routes/api/v2/files-bulk-upload.ts"),
    route("files/:fileId", "routes/api/v2/file.ts"),
    route("files/:fileId/permissions", "routes/api/v2/file-permissions.ts"),
    route("files/:fileId/duplicate", "routes/api/v2/file-duplicate.ts"),
    route("files/:fileId/share", "routes/api/v2/fileShare.ts"),
    route("files/:fileId/restore", "routes/api/v2/file-restore.ts"),
    route("files/:fileId/transform", "routes/api/v2/file-transform.ts"),
    route("files/:fileId/optimize", "routes/api/v2/file-optimize.ts"),
    route("files/:fileId/share-token", "routes/api/v2/file-share-token.ts"),
    route("share-tokens", "routes/api/v2/share-tokens.ts"),
    route("providers", "routes/api/v2/providers.ts"),
    route("websites", "routes/api/v2/websites-collection.ts"),
    route("websites/:websiteId", "routes/api/v2/websites.ts"),
    route("websites/:websiteId/files", "routes/api/v2/website-files.ts"),
    route("workspaces", "routes/api/v2/workspaces-collection.ts"),
    route("workspaces/:workspaceId", "routes/api/v2/workspace.ts"),
    route("workspaces/:workspaceId/usage", "routes/api/v2/workspace-usage.ts"),
    route("workspaces/:workspaceId/keys", "routes/api/v2/workspace-keys.ts"),
    route("keys", "routes/api/v2/keys.ts"),
    route("keys/:keyId", "routes/api/v2/key.ts"),
    route("me", "routes/api/v2/me.ts"),
    route("presentations", "routes/api/v2/presentations.ts"),
    route("presentations/:id", "routes/api/v2/presentation.ts"),
    route("presentations/:id/deploy", "routes/api/v2/presentation-deploy.ts"),
    route("presentations/:id/generate", "routes/api/v2/presentation-generate.ts"),
    route("presentations/:id/outline", "routes/api/v2/presentation-outline.ts"),
    route("presentations/:id/variant", "routes/api/v2/presentation-variant.ts"),
    route("presentations/:id/add-slide", "routes/api/v2/presentation-add-slide.ts"),
    route("landing-generate", "routes/api/v2/landing-generate.ts"),
    route("landing-refine-section", "routes/api/v2/landing-refine-section.ts"),
    route("landing2-generate", "routes/api/v2/landing2-generate.ts"),
    route("landing2-refine-block", "routes/api/v2/landing2-refine-block.ts"),
    route("landing3-generate", "routes/api/v2/landing3-generate.ts"),
    route("landing3-refine", "routes/api/v2/landing3-refine.ts"),
    route("document-directions", "routes/api/v2/document-directions.ts"),
    route("document-generate", "routes/api/v2/document-generate.ts"),
    route("document-refine", "routes/api/v2/document-refine.ts"),
    route("document-enhance", "routes/api/v2/document-enhance.ts"),
    route("documents", "routes/api/v2/documents.ts"),
    route("documents/:id", "routes/api/v2/document.ts"),
    route("documents/:id/deploy", "routes/api/v2/document-deploy.ts"),
    route("documents/:id/pdf", "routes/api/v2/document-pdf.ts"),
    route("documents/:id/docx", "routes/api/v2/document-docx.ts"),
    route("documents/:id/images", "routes/api/v2/document-images.ts"),
    route("documents/:id/thumbnail", "routes/api/v2/document-thumbnail.ts"),
    route("presentations/:id/pdf", "routes/api/v2/presentation-pdf.ts"),
    route("documents/:id/unpublish", "routes/api/v2/document-unpublish.ts"),
    route("documents/:id/clone", "routes/api/v2/document-clone.ts"),
    route("document-from-cfdi", "routes/api/v2/document-from-cfdi.ts"),
    route("documents/from-office", "routes/api/v2/documents.from-office.ts"),
    route("documents/office-to-html", "routes/api/v2/documents.office-to-html.ts"),
    route("documents/md-to-docx", "routes/api/v2/documents.md-to-docx.ts"),
    route("artifacts", "routes/api/v2/artifacts.ts"),
    route("artifacts/:id", "routes/api/v2/artifacts.$id.ts"),
    route("public/cfdi-preview", "routes/api/v2/public-cfdi-preview.ts"),
    route("documents/:id/pages", "routes/api/v2/document-pages.ts"),
    route("documents/:id/pages/reorder", "routes/api/v2/document-pages-reorder.ts"),
    route("documents/:id/pages/:pageId", "routes/api/v2/document-page.ts"),
    route("documents/:id/pages/:pageId/element", "routes/api/v2/document-page-element.ts"),
    route("documents/:id/slots", "routes/api/v2/document-slots.ts"),
    route("documents/:id/fill", "routes/api/v2/document-fill.ts"),
    route("document-watch", "routes/api/v2/document-watch.ts"),
    route("book-generate", "routes/api/v2/book-generate.ts"),
    route("video-generate", "routes/api/v2/video-generate.ts"),
    route("videos/render", "routes/api/v2/videos-render.ts"),
    route("videos", "routes/api/v2/videos.ts"),
    route("videos/:id", "routes/api/v2/video.ts"),
    route("video-projects", "routes/api/v2/video-projects.ts"),
    route("video-projects/:id", "routes/api/v2/video-project.ts"),
    route("video-projects/:id/scenes", "routes/api/v2/video-project-scenes.ts"),
    route("video-projects/:id/scenes/:sceneId", "routes/api/v2/video-project-scene.ts"),
    route("video-projects/:id/audio", "routes/api/v2/video-project-audio.ts"),
    route("video-projects/:id/render", "routes/api/v2/video-project-render.ts"),
    route("characters", "routes/api/v2/characters.ts"),
    route("characters/:id", "routes/api/v2/character.ts"),
    route("web/:op/:jobId?", "routes/api/v2/web.ts"),
    route("secrets/:name?", "routes/api/v2/secrets.ts"),
    route("webhooks", "routes/api/v2/webhooks.ts"),
    route("webhooks/:webhookId", "routes/api/v2/webhook.ts"),
    // Crons del usuario (userCronOperations.ts): CRUD + ejecutar ahora + historial.
    route("crons", "routes/api/v2/crons.ts"),
    route("crons/:id", "routes/api/v2/cron.ts"),
    route("crons/:id/run", "routes/api/v2/cron-run.ts"),
    route("crons/:id/runs", "routes/api/v2/cron-runs.ts"),
    route("crons/:id/runs/next", "routes/api/v2/cron-runs-next.ts"),
    route("live-docs", "routes/api/v2/live-docs.ts"),
    route("live-docs/invite", "routes/api/v2/live-docs-invite.ts"),
    route("live-docs/team-invite", "routes/api/v2/live-docs-team-invite.ts"),
    route("live-docs/alert", "routes/api/v2/live-docs-alert.ts"),
    route("live-docs/notify", "routes/api/v2/live-docs-notify.ts"),
    route("live-docs/mail", "routes/api/v2/live-docs-mail.ts"),
    route("live-docs/purge", "routes/api/v2/live-docs-purge.ts"),
    route("live-docs/export", "routes/api/v2/live-docs-export.ts"),
    route("live-docs/upload", "routes/api/v2/live-docs-upload.ts"),
    route("live-docs/files", "routes/api/v2/live-docs-files.ts"),
    route("live-docs/privatize", "routes/api/v2/live-docs-privatize.ts"),
    route("live-docs/:id", "routes/api/v2/live-doc.ts", { id: "live-doc" }),
    route("live-docs/:id/:op", "routes/api/v2/live-doc.ts", { id: "live-doc-op" }),
    route("live-docs/:id/:op/:alarmId", "routes/api/v2/live-doc.ts", { id: "live-doc-alarm" }),
    route("inboxes", "routes/api/v2/inboxes.ts"),
    route("inboxes/:id", "routes/api/v2/inbox.ts", { id: "inbox" }),
    route("inboxes/:id/:op", "routes/api/v2/inbox.ts", { id: "inbox-op" }),
    route("inboxes/:id/events", "routes/api/v2/inbox-events.ts"),
    route("inboxes/:id/events/stream", "routes/api/v2/inbox-stream.ts"),
    route("notifications", "routes/api/v2/notifications.ts"),
    route("databases", "routes/api/v2/databases.ts"),
    route("databases/:dbId", "routes/api/v2/database.ts"),
    route("databases/:dbId/query", "routes/api/v2/database-query.ts"),
    route("usage", "routes/api/v2/usage.ts"),
    route("svc-usage", "routes/api/v2/svc-usage.ts"),
    route("svc-instances", "routes/api/v2/svc-instances.ts"),
    route("generation-packs", "routes/api/v2/generation-packs.ts"),
    route("sandbox-reservations", "routes/api/v2/sandbox-reservations.ts"),
    route("docs", "routes/api/v2/docs.ts"),
    route("learn/progress", "routes/api/v2/learn.progress.ts"),
    route("domains", "routes/api/v2/domains.ts"),
    route("domains/:domainId/verify", "routes/api/v2/domain-verify.ts"),
    route("domains/:domainId/apex", "routes/api/v2/domain-apex.ts"),
    // DNS automático vía el conector Mailmask: POST configura, DELETE deshace.
    route("domains/:domainId/dns-auto", "routes/api/v2/domain-dns-auto.ts"),
    route("themes", "routes/api/v2/themes.ts"),
    route("brand-kits", "routes/api/v2/brand-kits.ts"),
    route("brand-kits/:id", "routes/api/v2/brand-kit.ts"),
    route("forms", "routes/api/v2/forms.ts"),
    route("forms/:formId", "routes/api/v2/forms.$formId.ts"),
    route("forms/:formId/submit", "routes/api/v2/forms.$formId.submit.ts"),
    route("forms/:formId/enrich", "routes/api/v2/forms.$formId.enrich.ts"),
    route("forms/:formId/upload", "routes/api/v2/forms.$formId.upload.ts"),
    route("forms/:formId/submissions", "routes/api/v2/forms.$formId.submissions.ts"),
    route("quiz-checkout", "routes/api/v2/quiz-checkout.tsx"),
    route("quiz-cotizacion-pdf", "routes/api/v2/quiz-cotizacion-pdf.tsx"),
    route("quiz-lead-submit", "routes/api/v2/quiz-lead-submit.tsx"),
  ]),
  // v1
  ...prefix("api/v1", [
    // Lectura del blog (vistas, profundidad, segundos). Nombre neutral a
    // propósito: los bloqueadores filtran "analytics"/"telemetry" por patrón.
    route("blog-read", "routes/api/v1/blog-read.ts"),
    // AI & LLMs
    ...prefix("llms", [route("devstral", "routes/api/llms/devstral.ts")]), // LLMs communication Jun25
    // route("tokens", "routes/api/v1/tokens.tsx"),
    route("tokens/:token?", "routes/api/v1/tokens.tsx"),
    route("user", "routes/api/v1/user.tsx"),
    route("assets", "routes/api/v1/assets.tsx"),
    route("clients", "routes/api/v1/clients.tsx"),
    route("files", "routes/api/v1/files.tsx"),
    route("utils", "routes/api/v1/utils.tsx"),
    route("downloads", "routes/api/v1/downloads.tsx"),
    route("uploads", "routes/api/v1/direct-upload-edit.ts"),
    route("reviews", "routes/api/v1/reviews.tsx"),
    route("store-config", "routes/api/v1/store-config.tsx"),
    ...prefix("ai", [
      route("sugestions", "routes/api/v1/ai/sugestions.tsx"),
      route("chat", "routes/api/v1/ai/chat.tsx"),
    ]),
    ...prefix("stripe", [
      route("account", "routes/api/v1/stripe/account.tsx"),
      route("account_session", "routes/api/v1/stripe/account_session.tsx"),
      route("plans", "routes/api/v1/stripe/plans.tsx"),
      route("webhook", "routes/api/v1/stripe/webhook.tsx"),
      route("webhook/merchant", "routes/api/v1/stripe/webhook/merchant.tsx"),
      route("checkout", "routes/api/v1/stripe/checkout.tsx"),
      route("success", "routes/api/v1/stripe/success.tsx"),
    ]),
  ]),

  // Static site proxy
  route("s/:slug/*", "routes/s.$slug.$.tsx"),

  // Magic share link entry point — validates JWT, sets share cookie, redirects to editor
  route("share/:token", "routes/share.$token.tsx"),
  // Lightweight share editor for documents (edit permission only — view/download still go to PDF)
  route("share/document/:token", "routes/share.document.$token.tsx"),
  // Persistence endpoint for share-edit sessions
  route("api/v2/share/documents/:token/section", "routes/api/v2/share.documents.$token.section.ts"),

  // Collab (Yjs) — the collab-svc box calls these server-to-server (Bearer COLLAB_SECRET):
  // auth gate for a room + Yjs binary state persistence (externalized to storage).
  // Chat del creador de sitios (sesión del dueño; SSE)
  route("api/v2/sites/:id/chat", "routes/api/v2/sites.$id.chat.ts"),
  route("api/v2/sites/:id/replay", "routes/api/v2/sites.$id.replay.ts"),
  route("api/v2/sites/:id/takeover", "routes/api/v2/sites.$id.takeover.ts"),
  route("api/v2/sites/:id/browser-answer", "routes/api/v2/sites.$id.browser-answer.ts"),
  route("api/v2/sites/:id/watch", "routes/api/v2/sites.$id.watch.ts"),
  route("api/v2/sites/:id/takeover/:pass/:op", "routes/api/v2/sites.$id.takeover.$pass.$op.ts"),
  // Tema del sitio (botón «Tema», API/SDK/MCP)
  route("api/v2/sites/:id/theme", "routes/api/v2/sites.$id.theme.ts"),
  route("api/v2/sites/:id/engine", "routes/api/v2/sites.$id.engine.ts"),
  route("api/v2/sites/engines", "routes/api/v2/sites.engines.ts"),
  // Lista de sitios para API/SDK/CLI (Bearer)
  route("api/v2/sites", "routes/api/v2/sites-collection.ts"),
  route("api/v2/collab/authenticate", "routes/api/v2/collab.authenticate.ts"),
  route("api/v2/collab/:docId/state", "routes/api/v2/collab.$docId.state.ts"),
  // Simple (server-less) document editor — instant seed, no Hocuspocus box. The
  // artifact in Teams opens THIS; co-editing (cursors) is the "Compartir" surface below.
  route("document/:token", "routes/document.$token.tsx"),
  // Collaborative Tiptap+Yjs editor (embeddable) + the client's room-resolver
  // (spawns/resumes the owner's collab box, returns the ws URL).
  route("collab/document/:token", "routes/collab.document.$token.tsx"),
  route("api/v2/collab/:token/room", "routes/api/v2/collab.$token.room.ts"),
  // GTeams calls this when @ghosty makes a doc → mints an embeddable collab editor URL.
  route("api/v2/documents/collab-embed-link", "routes/api/v2/documents.collab-embed-link.ts"),

  // OAuth 2.1 (MCP connector flow for Claude.ai / Cowork)
  route("/.well-known/oauth-protected-resource", "routes/api/wellknown/oauth-protected-resource.ts"),
  route("/.well-known/oauth-protected-resource/*", "routes/api/wellknown/oauth-protected-resource.ts", { id: "oauth-protected-resource-suffix" }),
  route("/.well-known/oauth-authorization-server", "routes/api/wellknown/oauth-authorization-server.ts"),
  // Prueba de dominio del MCP Registry oficial (namespace cloud.easybits/*).
  route("/.well-known/mcp-registry-auth", "routes/api/wellknown/mcp-registry-auth.ts"),
  route("/.well-known/openai-apps-challenge", "routes/api/wellknown/openai-apps-challenge.ts"),
  // Cierre del flujo OAuth para clientes MCP: el CLI redirige aquí al terminar.
  route("/oauth/listo", "routes/oauth/listo.tsx"),
  route("/oauth/register", "routes/api/oauth/register.ts"),
  route("/oauth/authorize", "routes/oauth/authorize.tsx"),
  route("/oauth/token", "routes/api/oauth/token.ts"),
  route("/oauth/revoke", "routes/api/oauth/revoke.ts"),

  // Skills instalables: `npx skills add https://easybits.cloud` (RFC 8615). Alias agent-skills.
  // RFC 9727 y SEP-2127: catálogo de APIs y tarjeta del MCP (Agent Readiness).
  route("/.well-known/api-catalog", "routes/api/wellknown/api-catalog.ts"),
  route("/.well-known/mcp-server-card", "routes/api/wellknown/mcp-server-card.ts"),
  route("/.well-known/mcp/server-card.json", "routes/api/wellknown/mcp-server-card.ts", { id: "mcp-server-card-cf" }),
  route("/.well-known/skills/*", "routes/api/wellknown/skills.ts"),
  route("/.well-known/agent-skills/*", "routes/api/wellknown/skills.ts", { id: "agent-skills" }),
  route("/.well-known/*", "components/common/NoContent.tsx"),
  route("experiment", "components/experimental/multiple_livekit_test.tsx"),
  route("webinar", "routes/webinar/webinar.tsx"),

  // Plugin APIs
  route("/kit/*", "routes/api/v1/kit/kit_endpoint.tsx"),
  // aws SES SNS enpoint (suscription)
  route("/sns", "routes/api/v1/sns.tsx"),
] satisfies RouteConfig;
