// Fin de la reventa de tokens (14-dic-2026): los endpoints viejos responden 410 claro.
import { describe, it, expect } from "vitest";
import * as proxy from "../app/routes/api/v2/llm-proxy";
import * as models from "../app/routes/api/v2/llm-models";
import * as balance from "../app/routes/api/v2/llm-balance";
import * as recharge from "../app/routes/api/v2/llm-recharge";
import * as compute from "../app/routes/api/v2/compute-chat";
import * as devstral from "../app/routes/api/llms/devstral";
import { maybeAutoTopup } from "../app/.server/core/autoTopup";

const routes = { proxy, models, balance, recharge, compute, devstral };

describe("inferencia retirada", () => {
  for (const [name, mod] of Object.entries(routes)) {
    it(`${name} responde 410 llm_proxy_retired`, async () => {
      for (const fn of [mod.loader, mod.action]) {
        const res = (await (fn as any)({ request: new Request("https://x/api", { method: "POST" }) })) as Response;
        expect(res.status).toBe(410);
        const body = await res.json();
        expect(body.error.code).toBe("llm_proxy_retired");
      }
    });
  }

  it("la recarga automática de tokens nunca cobra", async () => {
    await expect(maybeAutoTopup("000000000000000000000000", "tokens")).resolves.toBeUndefined();
  });
});
