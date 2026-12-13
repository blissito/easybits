// JSON Schema (el subconjunto que usan las tools agnósticas de los paquetes: string, number, integer,
// boolean, enum, array, object, null) → shape de zod para `server.tool`. Así una tool se define UNA vez
// en su paquete y cada app la registra en su MCP sin reescribir el esquema.
import { z, type ZodTypeAny } from "zod";

type Schema = { type?: string | string[]; enum?: unknown[]; items?: Schema; properties?: Record<string, Schema>; required?: string[]; description?: string };

function toZod(s: Schema): ZodTypeAny {
  const types = Array.isArray(s.type) ? s.type : [s.type];
  const nullable = types.includes("null");
  const t = types.find((x) => x && x !== "null");
  let out: ZodTypeAny;
  if (s.enum?.length && s.enum.every((v) => typeof v === "string")) out = z.enum(s.enum as [string, ...string[]]);
  else if (t === "string") out = z.string();
  else if (t === "integer") out = z.number().int();
  else if (t === "number") out = z.number();
  else if (t === "boolean") out = z.boolean();
  else if (t === "array") out = z.array(s.items ? toZod(s.items) : z.unknown());
  else if (t === "object") out = s.properties ? z.object(shapeOf(s)).passthrough() : z.record(z.unknown());
  else out = z.unknown();
  if (nullable) out = out.nullable();
  return s.description ? out.describe(s.description) : out;
}

export function shapeOf(schema: Schema): Record<string, ZodTypeAny> {
  const req = new Set(schema.required ?? []);
  const shape: Record<string, ZodTypeAny> = {};
  for (const [k, v] of Object.entries(schema.properties ?? {})) shape[k] = req.has(k) ? toZod(v) : toZod(v).optional();
  return shape;
}
