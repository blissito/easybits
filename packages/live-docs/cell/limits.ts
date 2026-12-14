// Límites de uso con ventana fija, guardados en el SQLite del Durable Object dueño del recurso.
// Las células no tienen el binding de Rate Limiting de Cloudflare; dentro del DO todo va en serie, así que
// contar aquí no tiene carreras y vale para todos los isolates (a diferencia de un Map en memoria).
// Mini-sistema: no importa nada de la app; recibe la base y la tabla.
import { eq, lt } from "drizzle-orm";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import type { SQLiteTableWithColumns } from "drizzle-orm/sqlite-core";

export interface Hit {
  ok: boolean;
  /** Segundos para volver a intentar (0 si pasó). */
  retryAfter: number;
  /** Cuántas quedan en esta ventana. */
  left: number;
}

type Db = BaseSQLiteDatabase<"sync", unknown, any>;
/** La tabla `rate(key, window, n)` de quien lo use (se inyecta: este módulo no conoce el schema). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RateTable = SQLiteTableWithColumns<any>;

/** La cuenta pura (sin base): con lo guardado, decide si pasa y qué guardar. */
export function decide(row: { window: number; n: number } | undefined, max: number, windowMs: number, now: number): Hit & { save?: { window: number; n: number } } {
  const start = now - (now % windowMs);
  const n = row && row.window === start ? row.n : 0;
  if (n >= max) return { ok: false, retryAfter: Math.max(1, Math.ceil((start + windowMs - now) / 1000)), left: 0 };
  return { ok: true, retryAfter: 0, left: max - n - 1, save: { window: start, n: n + 1 } };
}

/** Cuenta un uso de `key`; si ya van `max` en la ventana de `windowMs`, no lo cuenta y dice cuándo reintentar. */
export function hit(db: Db, rate: RateTable, key: string, max: number, windowMs: number, now = Date.now()): Hit {
  const d = decide(db.select().from(rate).where(eq(rate.key, key)).get() as { window: number; n: number } | undefined, max, windowMs, now);
  if (!d.save) return d;
  db.insert(rate).values({ key, ...d.save }).onConflictDoUpdate({ target: rate.key, set: d.save }).run();
  // Limpieza barata: de vez en cuando se borran ventanas viejas (más de un día).
  if (Math.random() < 0.01) db.delete(rate).where(lt(rate.window, now - 86_400_000)).run();
  return { ok: true, retryAfter: 0, left: d.left };
}

/** Respuesta única para un límite: 429 con `retryAfter` (y el header estándar). */
export const tooMany = (h: Hit, what = "Vas muy rápido") =>
  new Response(JSON.stringify({ error: `${what}; espera ${h.retryAfter} s`, code: "rate_limited", retryAfter: h.retryAfter }), {
    status: 429,
    headers: { "content-type": "application/json; charset=utf-8", "retry-after": String(h.retryAfter) },
  });

/** Límites de FancyFiles en un solo lugar (máximo, ventana en ms). */
export const LIMITS = {
  invitePerDoc: [20, 3_600_000],
  invitePerIp: [5, 3_600_000],
  uploadPerDoc: [60, 3_600_000],
  checkPerDoc: [120, 60_000],
  agentWrites: [120, 60_000],
  linkJoinPerIp: [30, 60_000],
  newPerUser: [20, 3_600_000],
  teamInvitePerUser: [30, 86_400_000],
  checkoutPerUser: [10, 3_600_000],
} as const satisfies Record<string, readonly [number, number]>;
export type LimitName = keyof typeof LIMITS;
