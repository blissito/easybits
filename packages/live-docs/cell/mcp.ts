// MCP de UN documento: la liga «Conectar un agente» del editor. Streamable HTTP sin estado con el SDK
// oficial (`WebStandardStreamableHTTPServerTransport`, el patrón documentado para Workers), autenticado
// con un ticket `via: "agent"` que se revoca desde el editor. Las tools son las MISMAS del paquete
// (`src/tools.ts`) sin el parámetro `id`: el documento lo fija la liga.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createLiveDocsClient } from "../src/client";
import { createLiveDocsService } from "../src/service";
import { liveDocTools } from "../src/tools";
import type { Ticket } from "../src/ticket";

/** Lo que un agente puede hacer con su liga: leer, editar y ver el historial. Ni borrar ni compartir. */
const AGENT_TOOLS = ["live_doc_get", "live_doc_edit", "live_doc_history"];

const tools = liveDocTools
  .filter((t) => AGENT_TOOLS.includes(t.name))
  .map((t) => {
    const { id: _id, ...properties } = t.inputSchema.properties;
    const required = (t.inputSchema.required || []).filter((r) => r !== "id");
    return { ...t, inputSchema: { ...t.inputSchema, properties, ...(required.length ? { required } : { required: undefined }) } };
  });

export interface AgentMcpDeps {
  secret: string;
  origin: string;
  /** El propio worker: las tools hablan con la API de la célula sin salir a la red. */
  self: (req: Request) => Promise<Response>;
  title: string;
}

export async function handleAgentMcp(req: Request, t: Ticket, deps: AgentMcpDeps): Promise<Response> {
  const doc = t.doc;
  const name = t.name || "Agente";
  const client = createLiveDocsClient({ baseUrl: deps.origin, secret: deps.secret, timeoutMs: 90_000, fetch: ((u: string, init?: RequestInit) => deps.self(new Request(u, init))) as typeof fetch });
  const rec = { id: doc, docId: doc, title: deps.title };
  const service = createLiveDocsService({
    client,
    author: () => name,
    list: async () => [rec],
    find: async () => rec,
    save: async () => rec,
    remove: async () => {
      throw Object.assign(new Error("Un agente no puede borrar el documento"), { status: 403 });
    },
  });

  const server = new Server(
    { name: "fancyfiles", version: "1.0.0" },
    {
      capabilities: { tools: {} },
      instructions: `Eres «${name}» en el documento «${deps.title}» de FancyFiles. Lo editan personas en vivo al mismo tiempo que tú: lee con live_doc_get antes de editar y edita por id de bloque con live_doc_edit (nunca reescribas lo que escribieron otros). Todo lo que escribas queda firmado con tu nombre.`,
    },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((x) => ({ name: x.name, description: x.description, inputSchema: x.inputSchema as any })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => {
    const tool = tools.find((x) => x.name === r.params.name);
    if (!tool) return { isError: true, content: [{ type: "text", text: `Tool desconocida: ${r.params.name}` }] };
    try {
      const data = await tool.run(service, { ...(r.params.arguments || {}), id: doc });
      return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data as Record<string, unknown> };
    } catch (e) {
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: (e as Error).message }) }] };
    }
  });

  // Sin estado: un servidor y un transporte por petición (no hay sesión que guardar entre llamadas).
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
