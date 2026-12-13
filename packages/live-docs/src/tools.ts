// Tools de agente de los documentos vivos, definidas UNA vez y agnósticas: nombre, descripción, JSON
// Schema de entrada y un handler que recibe el servicio de la cuenta. Cada app (EasyBits, Ghosty
// Studio, un partner) sólo las registra en su MCP o en su registro de tools.
import type { LiveDocsService } from "./service";

export interface LiveDocTool {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  run(service: LiveDocsService, params: any): Promise<unknown>;
}

const BLOCK_TYPES = ["p", "h1", "h2", "h3", "li", "ol", "todo", "quote", "code", "hr", "table", "img", "gallery"];
const ref = { type: "string", description: "id o título del documento vivo" };

const opSchema = {
  type: "object",
  description:
    "Una op por id de bloque. insert: {op:'insert', after?: id|null (null = al inicio, sin él = al final), block:{type?, md?, status?: 'ok'|'pending', checked?}} · replace: {op:'replace', id, md?, type?, status?, checked?} · delete: {op:'delete', id}",
  properties: {
    op: { type: "string", enum: ["insert", "replace", "delete"] },
    id: { type: "string" },
    after: { type: ["string", "null"] },
    md: { type: "string" },
    type: { type: "string", enum: BLOCK_TYPES },
    status: { type: "string", enum: ["ok", "pending"] },
    checked: { type: "boolean" },
    block: {
      type: "object",
      properties: {
        type: { type: "string", enum: BLOCK_TYPES },
        md: { type: "string" },
        status: { type: "string", enum: ["ok", "pending"] },
        checked: { type: "boolean" },
      },
    },
  },
  required: ["op"],
};

export const liveDocTools: LiveDocTool[] = [
  {
    name: "live_doc_create",
    description:
      "Crea un DOCUMENTO VIVO: una hoja que varias personas (y agentes) editan a la vez en el navegador, con el puntero y el nombre de cada quien en tiempo real, y que se puede actualizar sola (live_doc_schedule). Regresa `share.url`: la liga para editar (quien la abre escribe; pide su nombre al entrar). Escribe el contenido en `markdown` (#, ##, -, - [ ], >, ```; una imagen es `![alt](https://…)` en su propia línea, y 2 a 4 imágenes en la MISMA línea van lado a lado como galería). Para contratos o formatos que llenan clientes usa `access: \"invited\"`: no hay liga anónima y cada quien entra por invitación personal (live_doc_share con `to`), así queda verificado quién escribió qué.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        markdown: { type: "string", description: "contenido inicial en markdown" },
        access: { type: "string", enum: ["edit", "view", "invited"], description: "quién entra con una liga anónima (default edit)" },
      },
    },
    run: (s, p) => s.create(p),
  },
  {
    name: "live_doc_list",
    description: "Tus documentos vivos: { items:[{ id, title, createdAt, updatedAt }] }.",
    inputSchema: { type: "object", properties: {} },
    run: async (s) => {
      const items = await s.list();
      return { items, nextCursor: null, hasMore: false, total: items.length };
    },
  },
  {
    name: "live_doc_get",
    description:
      "Lee un documento vivo tal como está AHORA (lo que hayan escrito otros incluido): { rev, markdown, blocks:[{ id, type, md, status, author }] }. Usa los `id` de los bloques para live_doc_edit y live_doc_schedule.",
    inputSchema: { type: "object", properties: { id: ref }, required: ["id"] },
    run: (s, p) => s.get(p.id),
  },
  {
    name: "live_doc_edit",
    description:
      "Edita un documento vivo; quien lo tenga abierto ve el cambio al instante. `append` agrega markdown al final; `ops` edita por id de bloque sin tocar lo que escribieron otros; `title` lo renombra. Para trabajar en paralelo con otros agentes: inserta bloques `pending` primero (se ven «escribiendo…») y luego llénalos con replace. Regresa { applied, failed:[{ index, ref, reason: missing|empty|invalid }] }.",
    inputSchema: {
      type: "object",
      properties: {
        id: ref,
        append: { type: "string", description: "markdown que se agrega al final" },
        ops: { type: "array", items: opSchema },
        title: { type: "string" },
        baseRev: { type: "integer", description: "falla con 409 si alguien cambió el documento después de esta versión" },
      },
      required: ["id"],
    },
    run: (s, p) => s.edit(p.id, p),
  },
  {
    name: "live_doc_share",
    description:
      "Liga de un documento vivo: `edit` (quien la abre edita) o `view` (sólo lectura, pero en vivo). Vence en `days` (default 30, máx 365). Con `to` (correo) y `name` es una INVITACIÓN personal: la liga se manda a ese correo y NO se regresa; todo lo que esa persona escriba queda a su nombre, verificado (para contratos y formatos que llenan clientes). Pedir una liga sin `to` abre el acceso general a ese rol si estaba más cerrado. Sólo con `access` (sin `to`) cambias el acceso general: `invited` cierra el documento a toda liga anónima (incluso las ya repartidas); las invitaciones personales siguen entrando.",
    inputSchema: {
      type: "object",
      properties: {
        id: ref,
        role: { type: "string", enum: ["edit", "view"] },
        days: { type: "integer" },
        to: { type: "string", description: "correo de la persona invitada (liga personal)" },
        name: { type: "string", description: "nombre con el que aparecerá (con `to`)" },
        access: { type: "string", enum: ["invited", "view", "edit"], description: "acceso general para ligas anónimas (sin `to`)" },
      },
      required: ["id"],
    },
    run: (s, p) => s.share(p.id, p),
  },
  {
    name: "live_doc_export",
    description:
      "Descarga un documento vivo como archivo: `pdf`, `docx` (Word), `xlsx` (Excel: una hoja por tabla del documento) o `csv` (las tablas; sin tablas, un renglón por párrafo). Regresa `url` para descargarlo (privada, vence en 24 h).",
    inputSchema: {
      type: "object",
      properties: { id: ref, format: { type: "string", enum: ["pdf", "docx", "xlsx", "csv"] } },
      required: ["id", "format"],
    },
    run: (s, p) => s.export(p.id, p),
  },
  {
    name: "live_doc_history",
    description:
      "Historial de un documento vivo: quién cambió qué y cuándo (revisiones con autor, si entró verificado por correo, hora y letras agregadas/borradas). Con `evidence: true` regresa la bitácora completa con su cadena de hashes, IP y navegador de cada cambio (para conservar como evidencia).",
    inputSchema: { type: "object", properties: { id: ref, evidence: { type: "boolean" } }, required: ["id"] },
    run: (s, p) => s.history(p.id, p),
  },
  {
    name: "live_doc_schedule",
    description:
      "Hace que un bloque se actualice SOLO: cada `everyMinutes` (o una vez en `at`) trae `url` (https) y escribe el resultado en el bloque `block`. Con `template` armas el texto desde el JSON: \"Dólar: ${{rates.MXN}} · {{now}}\". Ejemplos: tipo de cambio, precios, estado de un servicio, métricas.",
    inputSchema: {
      type: "object",
      properties: {
        id: ref,
        block: { type: "string", description: "id del bloque (live_doc_get)" },
        url: { type: "string", description: "https:// que regresa JSON o texto" },
        template: { type: "string" },
        everyMinutes: { type: "number", description: "mínimo 1" },
        at: { type: "string", description: "ISO 8601; sin everyMinutes = una sola vez" },
      },
      required: ["id", "block", "url"],
    },
    run: (s, p) => s.schedule(p.id, p),
  },
  {
    name: "live_doc_delete",
    description: "Borra un documento vivo y sus alarmas. Las ligas dejan de funcionar.",
    inputSchema: { type: "object", properties: { id: ref }, required: ["id"] },
    run: (s, p) => s.delete(p.id),
  },
];

export const LIVE_DOC_TOOL_NAMES = liveDocTools.map((t) => t.name);
