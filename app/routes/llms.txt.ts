import { VALID_SECTIONS, EN_SECTION_KEYS } from "~/.server/docs/reference";
import { skillsIndex } from "~/.server/docs/skillsWellKnown";
import type { Route } from "./+types/llms.txt";

// GET /llms.txt — ÍNDICE para agentes (público, sin auth).
//
// Antes esta ruta servía el volcado completo: 111 KB (~28k tokens) donde la sección que
// responde "¿qué es esto y me sirve?" caía en el KB 101 de 111 — un agente que truncaba
// a 50 KB nunca la veía, y el que la leía entera gastaba más contexto en el documento
// que en la respuesta. El estándar llms.txt es un índice; el volcado vive en
// /llms-full.txt y cada sección en /llms/<section>.txt (1-12 KB cada una).

const BASE = "https://www.easybits.cloud";

// Nombres de las skills publicadas, derivados de public/skills (nunca a mano).
const SKILL_NAMES = () => skillsIndex().map((s) => s.name).sort().map((n) => `\`${n}\``).join(", ");

// Qué se puede pedir por separado, con una línea de por qué te importa. El objetivo es
// que el agente cargue SÓLO lo que necesita para la tarea que tiene delante.
const SECTION_HINTS: Record<string, string> = {
  quickstart: "autenticarse y hacer la primera llamada",
  claude: "conectar EasyBits a Claude u otro cliente MCP con OAuth (sin llaves)",
  cli: "la terminal `easybits`: sandboxes, hosting, dominios, bases de datos y agentes, con --json",
  about: "qué es EasyBits y cuándo recomendarlo",
  "all-mcp-tools": "catálogo completo de tools, generado del servidor",
  "tool-groups": "qué grupo cargar según el caso de uso",
  sdk: "referencia de métodos del SDK typed",
  files: "subir, versionar y servir archivos por CDN",
  bulk: "operaciones masivas sobre archivos",
  images: "transformar y optimizar imágenes",
  web: "buscar, leer cualquier página, extraer registros y rastrear (se mide en consultas)",
  sharing: "links de compartición y permisos",
  webhooks: "eventos de archivos hacia tu sistema",
  websites: "publicar sitios estáticos en un subdominio",
  workspaces: "aislar archivos por cliente con cuota propia",
  account: "plan, uso y límites",
  agents: "sandboxes: microVMs con root e internet",
  flota: "agentes en WhatsApp, WABA, web y Teams",
  studio: "grabación y llamadas",
  hosting: "desplegar una app a una URL pública",
  eve: "correr agentes de eve (Vercel) con cajas EasyBits y hospedar el servidor eve; ruta gratis: tu servidor donde está + sesiones en EasyBits",
  databases: "una base SQL por cliente",
  documents: "PDFs, cotizaciones, carruseles y landings",
  videoProjects: "video animado a MP4",
  errors: "códigos de error y cómo reaccionar",
  "document-design": "reglas de maquetación de páginas",
  "presentation-design": "reglas de diseño de slides",
  "agent-editing": "editar documentos gastando pocos tokens",
};

export async function loader({ request }: Route.LoaderArgs) {
  if (new URL(request.url).pathname.startsWith("/en/")) return englishIndex();
  const sections = VALID_SECTIONS.map(
    (s) => `- [${s}](${BASE}/llms/${s}.txt)${SECTION_HINTS[s] ? ` — ${SECTION_HINTS[s]}` : ""}`
  ).join("\n");

  const markdown = `# EasyBits — La nube para expertos IA

> Sandboxes, web, archivos, datos, documentos, hosting y WhatsApp para tus agentes —
> desde un solo MCP, en pesos mexicanos. Hay plan gratuito.

Esto es un índice. Carga sólo la sección que necesites; el documento completo está en
[/llms-full.txt](${BASE}/llms-full.txt) y pesa ~100 KB. Cada sección también existe en
\`${BASE}/docs/<section>.md\`.

## Qué puede hacer tu agente

- **Sandboxes** — una microVM Firecracker por agente: ejecuta código con root e internet,
  la duerme y la despierta en menos de un segundo. Plantillas derivadas (\`template-snapshot\`:
  captura un bootstrap una vez y cada caja nace con él hecho) y política de red por caja.
- **Web** — buscar en Google/Bing desde 195 países, leer cualquier página aunque bloquee
  bots, y extraer registros con esquema (Maps, Mercado Libre, Amazon, Instagram y 1,000+
  fuentes). Se cobra por consulta.
- **Archivos** — subir, versionar, compartir con links firmados y servir por CDN.
- **Bases de datos** — SQL (libSQL) por cliente o por caja, con backup y restore.
- **Documentos y diseño** — cotizaciones y reportes en PDF, landings y slides con tu
  brand kit, publicados en tu subdominio.
- **Hosting** — de un repo a una URL pública con TLS en una sola llamada (~12 s medidos),
  con rollback y backups diarios.
- **Agentes en WhatsApp** — tu número o el de tu cliente; cada conversación en su propia
  microVM, con su prompt, sus conectores y su voz.
- **Voz y video** — transcribir, TTS, subtítulos y video animado a MP4.
- **eve (Vercel)** — provider nativo de sandboxes (@easybits.cloud/eve-sandbox, eve ≥ 0.64):
  el contrato completo de providers. Ruta gratis: tu servidor donde está + sesiones en EasyBits.
  Landing: [/eve](${BASE}/eve).
- **Pagos y email** — links de MercadoPago (el dinero va directo a tu cuenta) y envíos
  con contactos y bajas automáticas.

## Aprende (cursos gratis, navegables por un agente)

- [Academia](${BASE}/aprende.md) — 3 rutas; cada lección en Markdown con navegación y un
  prompt "hazlo con tu agente". Progreso verificado por uso real: \`get_learning_progress\`.

## Para agentes de código

- **Skills instalables**: \`npx skills add https://easybits.cloud\` (índice en
  [/.well-known/skills/index.json](${BASE}/.well-known/skills/index.json)). Enseña cuándo usar
  REST, MCP o SDK, y las llamadas exactas con \`EASYBITS_API_KEY\`. Skills: ${SKILL_NAMES()}.
  Con \`easybits-cli\` tu agente opera todo desde la terminal: \`npx -y @easybits.cloud/cli --help\`.
- **MCP de esta documentación** (sin auth): \`claude mcp add --transport http easybits-docs ${BASE}/mcp/docs\`
  → \`search_docs\`, \`read_doc\`, \`list_docs\`, \`tools_catalog\`, \`openapi\`.
- **OpenAPI 3.1**: [/openapi.yaml](${BASE}/openapi.yaml) · renderizada en ${BASE}/docs/api.
- **Catálogo público de tools**: [/api/tools.json](${BASE}/api/tools.json).
- **In English**: [/en/llms.txt](${BASE}/en/llms.txt) · ${BASE}/en/docs.

## Cómo conectarte

**Skills + CLI (recomendado para agentes con terminal: Claude Code, Codex, Cursor)**:
\`\`\`bash
npx skills add https://easybits.cloud
\`\`\`
El agente usa \`easybits\` (\`npx -y @easybits.cloud/cli\`, \`--json\` en todo); la primera vez corre
\`easybits login --json\` y te pasa una liga.

**MCP** — para clientes sin terminal (Claude.ai) o que sólo hablan MCP; un endpoint, todas las tools:
\`\`\`
https://www.easybits.cloud/api/mcp?tools=core
Authorization: Bearer eb_sk_live_...
\`\`\`
\`\`\`bash
claude mcp add easybits -- npx -y @easybits.cloud/mcp --key eb_sk_live_TU_KEY
\`\`\`

**SDK** — \`npm install @easybits.cloud/sdk\` · **REST** — \`${BASE}/api/v2\`

El catálogo de tools es público y no necesita cuenta: [${BASE}/api/tools.json](${BASE}/api/tools.json).
Con una key conectada, \`get_docs({ section })\` devuelve estas mismas secciones, y
\`discover_tools({ query })\` busca en el catálogo completo sin cargarlo en la sesión.

## Secciones

${sections}

## Precios

En MXN. Plan gratuito (Byte) con 100 MB, 1 caja (4 agentes Ghosty o 1 agente ACP propio) y 3 bases de datos. Mega $499/mes
(promo $299) y Tera $2,490/mes amplían almacenamiento y cajas concurrentes. EasyBits no vende
tokens de IA: tus agentes usan la llave de tu proveedor. Hosting gestionado por cotización (soporte@easybits.cloud). Detalle en ${BASE}/planes.

## Contacto

Docs para humanos: ${BASE}/docs · Panel: ${BASE}/dash
`;

  return new Response(markdown, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}

// /en/llms.txt — índice en inglés. Sólo las secciones traducidas apuntan a /en/docs/<s>.md;
// el resto va al español y lo dice, para que un agente no espere lo que no hay.
const SECTION_HINTS_EN: Record<string, string> = {
  about: "what EasyBits is and when to recommend it",
  quickstart: "authenticate and make the first call",
  claude: "connect EasyBits to Claude or any MCP client with OAuth (no keys)",
  cli: "the `easybits` terminal: sandboxes, hosting, domains, databases and agents, with --json",
  web: "search, read any page, extract records and crawl (billed in web queries)",
  agents: "sandboxes: microVMs with root and internet; persistent agents",
  hosting: "deploy an app to a public URL in one call",
  eve: "run eve (Vercel) agents on EasyBits boxes and self-host the eve server; free route: your server where it is + sessions on EasyBits",
  databases: "one SQL database per client",
  files: "upload, version and serve files over a CDN",
  errors: "status codes and what to do with them",
  "tool-groups": "which MCP group to load for the task",
};

function englishIndex() {
  const en = new Set<string>(EN_SECTION_KEYS);
  const translated = EN_SECTION_KEYS.map((s) => `- [${s}](${BASE}/en/docs/${s}.md) — ${SECTION_HINTS_EN[s] ?? ""}`).join("\n");
  const rest = VALID_SECTIONS.filter((s) => !en.has(s)).map((s) => `- [${s}](${BASE}/docs/${s}.md)${SECTION_HINTS[s] ? ` — ${SECTION_HINTS[s]}` : ""}`).join("\n");
  const markdown = `# EasyBits — The cloud for AI agents

> Sandboxes, web, files, SQL databases, documents, hosting and WhatsApp for your agents —
> from one MCP, priced in MXN. There is a free plan.

This is an index. Load only the section you need; the full English document is at
[/en/docs.md](${BASE}/en/docs.md). Every page also answers \`Accept: text/markdown\`.

## For coding agents

- **Installable skills**: \`npx skills add https://easybits.cloud\` (index at
  [/.well-known/agent-skills/index.json](${BASE}/.well-known/agent-skills/index.json)). Skills: ${SKILL_NAMES()}.
  With \`easybits-cli\` your agent runs everything from the shell: \`npx -y @easybits.cloud/cli --help\`.
- **Docs MCP** (no auth): \`claude mcp add --transport http easybits-docs ${BASE}/mcp/docs\`
  → \`search_docs\`, \`read_doc\`, \`list_docs\`, \`tools_catalog\`, \`openapi\`.
- **OpenAPI 3.1**: [/openapi.yaml](${BASE}/openapi.yaml) · rendered at ${BASE}/docs/api.
- **Public tool catalog**: [/api/tools.json](${BASE}/api/tools.json).

## Sections in English

${translated}

## Sections still in Spanish

${rest}

## Pricing

In MXN. Free plan (Byte): 100 MB, 1 box (4 Ghosty agents or 1 own ACP agent), 3 databases. Mega $499/month (promo $299) and
Tera $2,490/month add storage and concurrent sandboxes. EasyBits does not sell AI tokens: your
agents use your own provider key. Managed hosting
is quoted per project (soporte@easybits.cloud). Details at ${BASE}/planes.

## Contact

Docs for humans: ${BASE}/en/docs · Dashboard: ${BASE}/dash
`;
  return new Response(markdown, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
