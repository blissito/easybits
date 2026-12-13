import { db } from "../db";
import { computeRealCostUsd } from "~/lib/credits";
import type { FleetTurnUsage } from "./fleetAgentOperations";

/**
 * Registro contable de un turno de flota.
 *
 * El dato ya se medía —el worker lo emite y `routeMessage` lo compone— pero sólo lo
 * consumía el SSE del navegador y se descartaba; el canal de más volumen (WhatsApp/WABA)
 * ni siquiera pasaba el callback. Resultado: cero visibilidad de quién consume qué, y
 * ninguna base sobre la que vender flota gestionada.
 *
 * REGISTRA una fila de atribución por turno: agente, conversación, tokens y costo real.
 * Responde "cuánto me gasta cada cliente" y permite detectar abuso. Desde el 14-dic-2026
 * (fin de la reventa de tokens) ya no se descuenta cuota de tokens: todo motor es BYOK
 * o la llave de la plataforma.
 */

export type FleetUsageContext = {
  ownerId: string;
  fleetAgentId: string;
  groupId: string;
  /** Motor resuelto del agente (FLEET_ENGINES). */
  engine?: { id: string } | null;
  /** `FleetAgent.billingMode` (sólo atribución). */
  billingMode?: string | null;
};

export function recordFleetTurnUsage(ctx: FleetUsageContext, usage: FleetTurnUsage): void {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const cachedInputTokens = usage.cacheReadInputTokens ?? 0;

  // Un turno sin tokens (worker viejo que no emite `usage`) igual deja rastro: la
  // duración y el número de tools sirven para detectar abuso aunque falte el contaje.
  db.aiGenerationLog
    .create({
      data: {
        userId: ctx.ownerId,
        type: "fleet.turn",
        product: "compute",
        // 1, no el COST_DOC por defecto: estas filas no consumen créditos y un 100
        // cosmético ensucia cualquier reporte que sume `cost` sin filtrar por type.
        cost: 1,
        modelId: usage.model ?? ctx.engine?.id ?? null,
        inputTokens: inputTokens || null,
        outputTokens: outputTokens || null,
        cachedInputTokens: cachedInputTokens || null,
        cacheCreationInputTokens: usage.cacheCreationInputTokens ?? null,
        durationMs: usage.durationMs ?? null,
        fleetAgentId: ctx.fleetAgentId,
        groupId: ctx.groupId,
        realCostUsd:
          inputTokens || outputTokens
            ? computeRealCostUsd(inputTokens, outputTokens, cachedInputTokens)
            : null,
      },
    })
    .catch(() => {}); // fire-and-forget: contabilizar nunca debe tumbar un turno

}
