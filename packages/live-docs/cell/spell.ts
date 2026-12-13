// Ortografía: piezas puras (sin DOM ni Yjs) que comparten el worker, el editor y las pruebas.
// El motor es el LanguageTool de Ghosty Studio (`POST /api/v2/check`), el mismo que usa Ghosty Teams.

export interface SpellMatch {
  offset: number;
  length: number;
  message: string;
  replacements: string[];
  /** misspelling = ortografía (rojo); lo demás = gramática o estilo (ámbar). */
  type: string;
  ruleId: string;
}

/** Huella corta del texto: si cambió desde que se pidió la revisión, los hallazgos ya no aplican. */
export async function textHash(text: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Reglas que en un título o una cita sólo hacen ruido (las mismas que filtra Ghosty Teams). */
const NOT_FOR_HEADINGS = new Set(["UPPERCASE_SENTENCE_START", "PUNCTUATION_PARAGRAPH_END"]);

/** De la respuesta cruda de LanguageTool a hallazgos que el editor sabe pintar. */
export function toMatches(raw: unknown, opts: { heading?: boolean } = {}): SpellMatch[] {
  const list = ((raw as { matches?: unknown[] })?.matches ?? []) as {
    offset: number;
    length: number;
    message?: string;
    shortMessage?: string;
    replacements?: { value: string }[];
    rule?: { id?: string; issueType?: string };
  }[];
  return list
    .filter((m) => Number.isInteger(m.offset) && m.length > 0)
    .filter((m) => !(opts.heading && NOT_FOR_HEADINGS.has(m.rule?.id || "")))
    .map((m) => ({
      offset: m.offset,
      length: m.length,
      message: m.shortMessage || m.message || "",
      replacements: (m.replacements ?? []).slice(0, 3).map((r) => r.value),
      type: m.rule?.issueType || "",
      ruleId: m.rule?.id || "",
    }));
}

/**
 * Del offset en el texto plano de un bloque a posiciones del editor. `segments` son los pedazos del bloque en
 * orden: texto (con su posición inicial) u hojas sin texto (un salto de línea) que ocupan una posición.
 */
export function offsetToPos(segments: { pos: number; text?: string; size: number }[], offset: number): number | null {
  let chars = 0;
  for (const s of segments) {
    const len = s.text?.length ?? 0;
    if (s.text !== undefined && offset <= chars + len) return s.pos + (offset - chars);
    chars += len;
  }
  return null;
}
