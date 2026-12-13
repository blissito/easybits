// Tools de los documentos vivos: vienen definidas en el paquete (`packages/live-docs/src/tools.ts`);
// aquí sólo se registran con el servicio de la cuenta. Grupo `core`.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { liveDocTools } from "../../../../packages/live-docs/src/tools";
import type { AuthContext } from "../../apiAuth";
import { liveDocs } from "../../core/liveDocOperations";
import { shapeOf } from "../jsonSchemaShape";
import { ok } from "../responses";

export const LIVE_DOC_TOOLS = liveDocTools.map((t) => t.name);

type Wrap = <T>(fn: (params: T, extra: any) => Promise<any>) => (params: T, extra: any) => Promise<any>;

const authOf = (extra: any): AuthContext => {
  const ctx = extra?.authInfo as AuthContext | undefined;
  if (!ctx?.user) throw Response.json({ error: "Unauthorized" }, { status: 401 });
  return ctx;
};

export function registerLiveDocTools(server: McpServer, wrapHandler: Wrap) {
  for (const tool of liveDocTools) {
    server.tool(
      tool.name,
      tool.description,
      shapeOf(tool.inputSchema as any),
      wrapHandler(async (params: any, extra) => ok(await tool.run(liveDocs(authOf(extra)), params)))
    );
  }
}
