# Plan: deprecar la reventa de tokens y la inferencia de EasyBits (apagado 14-dic-2026)

Aviso enviado a toda la base (47 cuentas, 13-dic-2026, correo «EasyBits está mutando»).

## Avance
- **13-dic, fase 1 hecha**: 410 en `/api/v2/llm/*`, `/api/v2/compute/v1/chat/completions` y `/api/llms/devstral` (`app/.server/llmRetired.ts`, test `test/llmRetired.test.ts`); sin ComputeKey en sandboxes; paquetes de tokens fuera de `/dash/packs`, de `generation-packs` y de `createPackCheckout`; la recarga automática de tokens nunca cobra.
- **Fase 2 a medias**: `ghosty-lite` sin llave → 400 (default ahora DeepSeek BYOK); provider `easybits` → error; `ghosty-gc` sólo con `DEEPSEEK_API_KEY` del dueño; default de `agent_create` (MCP) = `rust-ghosty`; regalo de tokens de Sitios apagado. Falta migrar los 3 agentes `ghosty-gc`.
- Decisión de bliss (13-dic): el motor `easybits` (Haiku con OAuth de la plataforma) se queda para Sitios y el piloto de crons.

- **13-dic, fases 2–5 hechas**: borrados los 3 agentes `ghosty-gc` (sus 11 cajas ya no existían en el host); fuera el código de tokens (`llmTokenLimit`, `llmProxyBilling`, `compute/gateway`, `LLMUsageCard`, packs `LLM_TOKEN_PACKS`, `llmTokensIncluded`, precios de proxy/compute, contador de tokens del editor de Sitios, columna del admin, calculadora y planes); los `exec` de sandbox ya no inyectan `OPENAI_API_KEY`; docs ES/EN, OpenAPI, skills (easybits-agent 1.4, easybits-mcp 1.3, easybits-sandbox 1.5, easybits 1.13), curso y blogs al día. SDK: `eb.compute` marcado `@deprecated` (sin publicar). Los campos `llmTokens*` siguen en Prisma.
- Pendiente manual: `npm run skills:publish`, publicar SDK si se quiere el aviso en npm, PR #22 de ghostycode.

## Estado medido (13-dic-2026)
- `llm.proxy` (proxy `/api/v2/llm`): último uso de un cliente 24-oct (alberto@ideashappy.com). Cero llamadas en nov–dic.
- `compute.chat` (ComputeKey auto-inyectada en sandboxes): último uso 17-sep.
- Ningún motor de `fleetEngines.ts` está marcado `metered`. El motor `easybits` (Haiku 5.5 con el OAuth Max de la plataforma) es el que usan el builder de Sitios y el piloto de crons.
- 3 FleetAgents con `workerTemplate: "ghosty-gc"` (cerebro GhostyCode contra el proxy): «prueba deepseek» (bliss), «Sitios Builder» ×2 (cuentas de Brenda).
- 14 cuentas con `llmTokensUsed`/`llmTokensBonus` > 0.

## Decisión pendiente de bliss
**¿El motor `easybits` (Haiku gratis con el OAuth de la plataforma) se queda?** No es reventa: es lo que mueve el builder de Sitios y el piloto de crons. Recomendación: se queda como pieza interna de esos dos productos y sólo se quita como opción elegible para agentes del usuario. El correo dice que «la llave de EasyBits para el motor de tus agentes» se retira; con esta recomendación eso se cumple.

## Fase 1 — Apagar (14-dic, un solo deploy)
1. `routes/api/v2/llm-proxy.ts`, `llm-models.ts`, `llm-balance.ts`, `llm-recharge.ts` → responden **410 Gone** con `{error:"llm_proxy_retired", message, docs}`. Se dejan las rutas 30 días para que un cliente viejo reciba un error claro y no un 404.
2. `routes/api/v2/compute-chat.ts` + `.server/compute/gateway.ts` → 410. `sandboxOperations.ts`: dejar de auto-inyectar `OPENAI_API_KEY` (`COMPUTE_AUTOINJECT_TEMPLATES`).
3. Paquetes: quitar `LLM_TOKEN_PACKS` de `routes/dash/packs.tsx` y `api/v2/generation-packs.ts`; `stripe.ts` rechaza `type: "llm_token_pack"`. El webhook sigue aceptando el tipo (eventos tardíos), no se borra.
4. Auto-recarga: `maybeAutoTopup(userId, "tokens")` deja de disparar (`llmTokenLimit.ts`).

## Fase 2 — Agentes y Sitios
1. `mcp/server.ts:3182`: el default `ghosty-gc` pasa a `claude-worker` (motor `claude`/BYOK); se quita `ghosty-gc` del enum. Mismo cambio en `sandboxOperations.ts:3870` (ya no exige llave para «LLM medido»).
2. Migrar los 3 agentes `ghosty-gc` a `claude-worker` con el motor `easybits` (Sitios Builder) o borrarlos (prueba deepseek). Backup del `persona` antes.
3. `siteOperations.ts`: quitar `grantStarterTokensIfNeeded` y el gate `checkLLMTokenLimit`; `sites.$id.chat.ts`: quitar el 402 `insufficient_quota` (ningún motor es medido).
4. `fleetUsage.ts`: quitar la rama `incrementLLMTokens` (la analítica `logAiUsage` se queda).

## Fase 3 — UI, precios, docs
- Quitar `components/LLMUsageCard.tsx` y su uso; columna de tokens en `dash/admin/users.tsx` + `pagination/admin.ts`; `dash/developer/keys.tsx`; `plans/HostingAndUsage.tsx`; `lib/calculadora.ts`; `llmTokensIncluded` de `lib/plans.ts` y el pricing LLM de `lib/credits.ts:190`.
- Docs: `.server/docs/reference.ts` + `reference.en.agents-hosting.ts`, `routes/docs.tsx`, `routes/mcp-page.tsx`, `public/openapi.yaml` (marcar `deprecated` y luego quitar), `docs/adding-a-brain-provider.md`. Correr `check:docs`.
- Skills que hablan de «EasyBits metered key» (`easybits-agent`): quitar la opción, subir `metadata.version`, `skills:pack` + `check:skills` + `skills:publish`.
- Blog (`2026-06-25…`, `2026-09-16…`): no reescribir la historia; agregar una nota arriba «Desde el 14-dic-2026 el proxy de tokens ya no existe».

## Fase 4 — Datos y dinero
- Stripe: listar pagos con `metadata.type = "llm_token_pack"`. Por cada cuenta con saldo comprado sin usar: reembolso o créditos (lo que pida en su respuesta al correo).
- Prisma: los campos `llmTokens*` se quedan (MongoDB, sin migración). Se borran en 2027 cuando nada los lea.
- `scripts/grant-llm-tokens.ts` y `scripts/trial-usage.mts` (si sólo mide tokens): borrar.

## Fase 5 — Tests y deploy
- Borrar `test/llmProxyBill.test.ts`, `test/llmTokenLimit.test.ts`; ajustar `test/autoTopup.test.ts`, `test/openapi-undocumented.json`.
- Test nuevo: las 5 rutas responden 410 con `llm_proxy_retired`.
- `npm run typecheck && npm test && npm run build` → push a `main` → `/api/version` = SHA → `curl -X POST https://www.easybits.cloud/api/v2/llm/v1/chat/completions` da 410.

## GhostyCode
- PR #22 (blissito/ghostycode): aviso «ya no se mantiene» en README, README de npm y CHANGELOG. Sin mergear.
- Pendiente: quitar `--provider easybits` de «Primer uso» del README y de `docs/PROVIDERS.md`; `npm deprecate` del paquete con el mismo mensaje.
