// Reventa de tokens e inferencia de EasyBits: retiradas el 14-dic-2026.
// Las rutas viejas (/api/v2/llm/*, /api/v2/compute/v1/chat/completions) se quedan
// respondiendo 410 para que un cliente viejo reciba un error claro y no un 404.
// Plan completo: docs/deprecacion-tokens-plan.md
export const LLM_RETIRED_AT = "2026-12-14";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

export const LLM_RETIRED_MESSAGE =
  "EasyBits dejó de vender tokens de IA el 14 de diciembre de 2026: este endpoint ya no existe. " +
  "Usa la llave de tu propio proveedor de modelos (Anthropic, DeepSeek, OpenAI o Gemini).";

/** Respuesta única (formato de error OpenAI) para todo endpoint de inferencia retirado. */
export function llmRetiredResponse(request: Request): Response {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  return Response.json(
    {
      error: {
        message: LLM_RETIRED_MESSAGE,
        type: "invalid_request_error",
        code: "llm_proxy_retired",
        retiredAt: LLM_RETIRED_AT,
      },
    },
    { status: 410, headers: CORS },
  );
}
