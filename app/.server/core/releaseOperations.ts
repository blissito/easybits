/**
 * Releases: making a permanent machine REPRODUCIBLE.
 *
 * Fly, Vercel and Netlify can treat a machine's disk as disposable because a
 * deploy rebuilds it from an image. Here the customer's app is written INTO the
 * box by an agent (files/write + exec), so a dead box loses the app itself, not
 * just its data. A release fixes that: a versioned tarball of the app code in
 * object storage, plus a `runspec` describing how to build and run it. With
 * both, any box is recreatable — which also makes "resize" possible (recreate
 * at another tier) without a host-side resize primitive.
 *
 * Release = CODE. Backups (machineBackupOperations) = DATA. A box recreated
 * from a release starts empty; restoring data is a separate, explicit step.
 *
 * TRANSPORT — two rules learned the hard way, do not "simplify" them away:
 *  1. Never `tar | base64` through exec stdout. backupOperations.ts:11-13
 *     documents the truncation cap; a silently-cut tarball is a fake backup.
 *  2. Never `tar | curl -T -`. Piping makes curl send Transfer-Encoding:
 *     chunked with no Content-Length, and S3/Tigris rejects presigned PUTs
 *     without one. Always tar to a FILE, then `curl -T <file>`.
 * So the bytes go straight from the box to Tigris over a presigned URL, and
 * only ~80 bytes (sha + size) come back through exec.
 */

import { z } from "zod";
import type { AuthContext } from "../apiAuth";
import { requireScope } from "../apiAuth";
import { db } from "../db";
import {
  addSandboxDomain,
  effectiveOwnerId,
  execSandboxRaw,
  exposeSandboxPort,
  getSandbox,
  readFile,
  readLogs,
  runtimeControl,
  shQuote,
  resumeSandbox,
  waitUntilRunning,
  writeFile,
} from "./sandboxOperations";
import { buyMachine, releasePermanent } from "./machineOperations";
import { assertNotExternal } from "./externalMachine";
import { copyMachineSecrets, createSecret, listSecrets, machineSecretName, SECRET_REF_RE } from "./secretOperations";
import { getPlatformDefaultClient } from "../storage";
import { nanoid } from "nanoid";

/** Where the tarball is staged inside the box before upload. */
const TMPDIR = process.env.RELEASE_TMPDIR || "/tmp";
/** Refuse to publish anything bigger than this (bytes). Checked BEFORE upload. */
const MAX_BYTES = Number(process.env.RELEASE_MAX_BYTES || 2 * 1024 * 1024 * 1024);
/** Releases kept per machine; older ones are pruned. */
const KEEP_PER_SANDBOX = Number(process.env.RELEASE_KEEP || 10);
/** Presigned PUT lifetime. Short — the URL is a write capability on our bucket. */
const PUT_TTL_SECONDS = 3600;

/** What a prebuilt release must KEEP: the built output and the runtime deps. */
const PREBUILT_KEEP = new Set(["node_modules", "dist", "build", ".next"]);

/**
 * Dónde se materializan los secretos de la app dentro de la máquina. Vive en
 * el appDir para que el build y el arranque lo tengan a mano, con permisos
 * 0600, y está en los excludes: nunca viaja dentro de un release.
 *
 * La definición vive en `secretsFile.ts` — el lado de agentes usa la misma. Se
 * re-exporta aquí porque `DEFAULT_EXCLUDES` y media docena de imports la
 * esperan en este módulo.
 */
export { SECRETS_FILE } from "./secretsFile";
import { SECRETS_FILE, sourceSecrets, writeSecretsFile } from "./secretsFile";
import { assertNoInlineCredentials, gitFailure, runGit } from "./gitOperations";
import { installationToken, repoPathFromUrl } from "./githubApp";

/** Dónde se anota el pid de la app, para poder pararla en el siguiente deploy. */
export const PID_FILE = ".easybits-app.pid";

/** Adónde va la salida de una app arrancada por `startCommand` (sin unit). */
export const APP_LOG_FILE = "/var/log/easybits-app.log";

const DEFAULT_EXCLUDES = [
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".cache",
  "__pycache__",
  ".venv",
  "target",
  SECRETS_FILE,
  PID_FILE,
];

// Secrets must NOT live in the runspec: it is stored in Mongo AND embedded in
// every release tarball. They keep coming from the owner's vault and get
// injected at boot, the way createPermanent already does with `env`.
const SECRETISH = /(_KEY|_TOKEN|_SECRET|PASSWORD|_PWD|_DSN|CREDENTIAL)$/i;

export const runspecSchema = z.object({
  appDir: z.string().min(1).startsWith("/"),
  buildCommand: z.string().optional(),
  startCommand: z.string().optional(),
  unit: z.string().optional(),
  port: z.number().int().positive().max(65535).optional(),
  buildTimeoutSec: z.number().int().positive().max(3600).optional(),
  /**
   * The release carries the app ALREADY BUILT (dist + node_modules), so a
   * deploy is download → extract → start, with no npm ci and no bundler in the
   * box. This is what makes deploys sub-minute for a real app, and it is how
   * Fly gets its speed: the image is built before it ever reaches the machine.
   *
   * Costs a bigger artifact. Worth it: the build runs once, not on every box.
   */
  prebuilt: z.boolean().optional(),
  excludes: z.array(z.string()).optional(),
  /** Paths (relative to appDir, or absolute) the daily backup captures. */
  dataPaths: z.array(z.string()).optional(),
  env: z
    .record(z.string())
    .optional()
    .refine(
      (env) => !env || Object.keys(env).every((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)),
      { message: "runspec.env keys must be shell identifiers (letters, digits, _; not starting with a digit)." }
    )
    .refine(
      (env) => !env || !Object.keys(env).some((k) => SECRETISH.test(k)),
      {
        message:
          "runspec.env must not carry secrets (it is stored in the DB and baked into every release tarball). Put secrets in the vault with PUT /api/v2/machines/:id/secrets and list their names in runspec.secretNames.",
      }
    ),
  /**
   * Nombres —no valores— de los secretos del vault del dueño que esta app
   * necesita. Los nombres sí pueden vivir aquí: viajan en el runspec y en el
   * tarball sin exponer nada, y son lo que permite volver a materializarlos
   * al reconstruir la máquina desde un release.
   */
  secretNames: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).optional(),
  /**
   * De qué repo salió la app. Sin esto nadie podía redesplegar "lo último de
   * main" (push-deploy): el repo sólo quedaba en el mensaje del release.
   * `tokenRef` es el NOMBRE del secreto del vault con el token de git, nunca
   * el valor — misma regla que `secretNames`.
   */
  source: z
    .object({
      repo: z.string().min(1),
      branch: z.string().optional(),
      tokenRef: z.string().regex(/^[A-Z_][A-Z0-9_]*$/).optional(),
      /**
       * Instalación de la GitHub App que cubre el repo. Con esto no se guarda
       * token alguno: cada clone mina uno de 1 h, recortado al repo y de sólo
       * lectura. Excluyente con `tokenRef`.
       */
      installationId: z.number().int().positive().optional(),
      /** Id numérico del repo en GitHub: sobrevive a un renombre (el webhook matchea por él). */
      repoId: z.number().int().positive().optional(),
    })
    .optional(),
});

export type Runspec = z.infer<typeof runspecSchema>;

export interface ReleaseRecord {
  releaseId: string;
  sandboxId: string;
  version: number;
  sizeBytes: number;
  sha256: string | null;
  status: string;
  message: string | null;
  tier: string | null;
  template: string | null;
  runspec: Runspec | null;
  createdAt: Date;
}

function toRecord(r: any): ReleaseRecord {
  return {
    releaseId: r.releaseId,
    sandboxId: r.sandboxId,
    version: r.version,
    sizeBytes: Number(r.sizeBytes ?? 0),
    sha256: r.sha256 ?? null,
    status: r.status,
    message: r.message ?? null,
    tier: r.tier ?? null,
    template: r.template ?? null,
    runspec: (r.runspec as Runspec) ?? null,
    createdAt: r.createdAt,
  };
}

/** Strip the signature out of anything we might log or hand back. */
function redact(s: string): string {
  return s.replace(/X-Amz-Signature=[^&\s"']+/g, "X-Amz-Signature=REDACTED");
}

/**
 * The publish command, as a pure function so the transport rules can be pinned
 * by a test. Both of them are counter-intuitive enough that someone WILL try to
 * "clean them up" into a one-liner:
 *  - tar goes to a FILE, never through stdout as base64 (exec truncates);
 *  - curl uploads with -T <file>, never from a pipe (a pipe means chunked
 *    encoding with no Content-Length, which a presigned PUT rejects).
 * The signed URL is read from a file so it never lands on a command line.
 */
export function buildPublishScript(args: {
  spec: Runspec;
  tarball: string;
  urlFile: string;
  maxBytes?: number;
}): string {
  const { spec, tarball, urlFile } = args;
  const maxBytes = args.maxBytes ?? MAX_BYTES;
  // A prebuilt release must SHIP the build output and the runtime deps —
  // excluding them is exactly what forces a slow rebuild on the other side.
  const base = spec.prebuilt
    ? DEFAULT_EXCLUDES.filter((x) => !PREBUILT_KEEP.has(x))
    : DEFAULT_EXCLUDES;
  const excludes = [...base, ...(spec.excludes ?? [])]
    .map((x) => `--exclude=${shQuote(x)}`)
    .join(" ");
  return [
    "set -e",
    `cd ${shQuote(spec.appDir)}`,
    `tar czf ${shQuote(tarball)} ${excludes} .`,
    `SIZE=$(stat -c%s ${shQuote(tarball)})`,
    // Bail BEFORE spending bandwidth on something we would reject anyway.
    `if [ "$SIZE" -gt ${maxBytes} ]; then rm -f ${shQuote(tarball)} ${shQuote(urlFile)}; echo "TOOBIG:$SIZE"; exit 0; fi`,
    `SHA=$(sha256sum ${shQuote(tarball)} | cut -d" " -f1)`,
    `curl -fsS -X PUT -T ${shQuote(tarball)} -H "Content-Type: application/gzip" "$(cat ${shQuote(urlFile)})"`,
    `rm -f ${shQuote(tarball)} ${shQuote(urlFile)}`,
    `echo "OK:$SHA:$SIZE"`,
  ].join("\n");
}

async function requireMachine(ctx: AuthContext, sandboxId: string) {
  const owner = await effectiveOwnerId(ctx, sandboxId);
  const row = await db.sandbox.findUnique({ where: { sandboxId } });
  if (!row || row.ownerId !== owner) {
    // Una Response y no un Error: React Router convierte cualquier excepción
    // en 500, así que pedir una máquina inexistente contestaba "error del
    // servidor" en runspec, releases, backups y secrets. Con esto todas
    // devuelven 404 sin que cada ruta tenga que acordarse de mapearlo.
    throw new Response(
      JSON.stringify({
        error: "MachineNotFound",
        message: `Machine ${sandboxId} not found`,
      }),
      { status: 404, headers: { "content-type": "application/json" } }
    );
  }
  return { row, owner };
}

// --- runspec ---------------------------------------------------------------

export async function getRunspec(ctx: AuthContext, sandboxId: string): Promise<Runspec | null> {
  requireScope(ctx, "READ");
  const { row } = await requireMachine(ctx, sandboxId);
  return (row.runspec as Runspec) ?? null;
}

/**
 * Merge-and-persist. The DB is the source of truth; the copy written into the
 * box (`<appDir>/easybits.json`) only makes the tarball self-describing.
 */
/**
 * Mezcla un patch sobre el runspec guardado.
 *
 * `env` se mezcla por LLAVE: relanzar con `--env TZ=…` agrega TZ, no borra
 * DATABASE_URL y el resto (antes el mapa nuevo reemplazaba al viejo y la app
 * arrancaba sin su configuración).
 */
export function mergeRunspec(current: unknown, defined: Partial<Runspec>): Runspec {
  const base = ((current as Partial<Runspec>) ?? {}) as Partial<Runspec>;
  const env = defined.env ? { ...(base.env ?? {}), ...defined.env } : base.env;
  return runspecSchema.parse({ ...base, ...defined, ...(env ? { env } : {}) });
}

export async function setRunspec(
  ctx: AuthContext,
  sandboxId: string,
  patch: Partial<Runspec>
): Promise<Runspec> {
  requireScope(ctx, "WRITE");
  const { row } = await requireMachine(ctx, sandboxId);
  // Las claves con `undefined` se quitan del patch antes de mezclar: en JS
  // `{...{a:1}, ...{a:undefined}}` deja `a` en undefined, así que un patch
  // parcial —que es lo normal, y lo que arma launchApp con sus params
  // opcionales— BORRABA lo que no mencionaba. Así se perdían los secretNames
  // cargados aparte, y con ellos los secretos de la app al reconstruirla.
  const defined = Object.fromEntries(
    Object.entries(patch).filter(([, v]) => v !== undefined)
  );
  // En una adoptada sólo valen secretNames y unit (el reinicio); construir o arrancar
  // por comando pisaría el arranque de su runbook.
  if (Object.keys(defined).some((k) => k !== "secretNames" && k !== "unit")) {
    assertNotExternal(row, "runspec set");
  }
  const merged = mergeRunspec(row.runspec, defined);
  await db.sandbox.update({ where: { sandboxId }, data: { runspec: merged } });
  // Best-effort mirror — a suspended box must not block a config change.
  try {
    await writeFile(ctx, sandboxId, {
      path: `${merged.appDir.replace(/\/$/, "")}/easybits.json`,
      content: JSON.stringify(merged, null, 2),
    });
  } catch (e) {
    console.warn(`setRunspec: could not mirror easybits.json into ${sandboxId}:`, e);
  }
  return merged;
}

// --- secretos de la app ----------------------------------------------------

export interface SecretsResult {
  ok: true;
  secretNames: string[];
  restarted: boolean;
  /** Los valores están guardados pero el proceso sigue con el env viejo. */
  pendingRestart: boolean;
  restartError?: string;
}

/**
 * Aplica el cambio al proceso vivo, salvo que quien llama pida diferirlo.
 *
 * Un fallo del reinicio NO se propaga: los secretos ya quedaron guardados y
 * perder eso sería peor que arrancar tarde. Se devuelve `restartError` para
 * que quien llama lo vea. La excepción es `SecretsMissing` (422), que sí sube:
 * ahí el arranque es inválido y callarlo dejaría a la app rota sin decirlo.
 */
async function applyNow(
  ctx: AuthContext,
  sandboxId: string,
  restart: boolean | undefined
): Promise<{ restarted: boolean; pendingRestart: boolean; restartError?: string }> {
  if (restart === false) return { restarted: false, pendingRestart: true };
  try {
    const r = await restartMachine(ctx, sandboxId);
    return {
      restarted: r.restarted,
      pendingRestart: !r.restarted,
      ...(r.restarted ? {} : { restartError: r.startOutput || `exitCode ${r.exitCode}` }),
    };
  } catch (e: any) {
    if (e?.code === "SecretsMissing") throw e;
    return { restarted: false, pendingRestart: true, restartError: String(e?.message ?? e) };
  }
}

/**
 * Guarda secretos para la app de una máquina.
 *
 * Los valores van al vault del dueño (cifrados, `db.secret`) y en el runspec
 * queda sólo la lista de nombres. Así el runspec y el tarball del release
 * siguen sin llevar nada sensible, y aun así una máquina reconstruida sabe
 * qué tiene que volver a pedirle al vault.
 *
 * Surten efecto AL ESCRIBIRLOS: por default se reinicia el proceso (segundos,
 * sin build) para que lo reciba. Un secreto guardado que no llega al proceso
 * es el peor fallo posible — silencioso, y el síntoma aparece lejos de la
 * causa. Con `restart: false` se difiere: cargar varios y cerrar con
 * `restartMachine`.
 */
export async function setMachineSecrets(
  ctx: AuthContext,
  sandboxId: string,
  secrets: Record<string, string>,
  opts: { restart?: boolean } = {}
): Promise<SecretsResult> {
  requireScope(ctx, "WRITE");
  // Bóveda del DUEÑO, no del que actúa: el staff (delegado) carga secretos que la caja
  // debe poder leer, y al arrancar se buscan bajo su dueño (getMachineSecretValue).
  const { owner } = await requireMachine(ctx, sandboxId);

  const names = Object.keys(secrets);
  if (!names.length) {
    const e: any = new Error("Manda al menos un secreto, con la forma { NOMBRE: valor }.");
    e.code = "NoSecrets";
    e.status = 400;
    throw e;
  }

  // Con alcance de ESTA máquina: otra app del mismo dueño puede usar el mismo
  // nombre con otro valor (ver machineSecretName).
  for (const name of names) {
    await createSecret(owner, { name: machineSecretName(sandboxId, name), value: secrets[name] });
  }

  // La lista se acumula: cargar un secreto nuevo no debe desactivar los que
  // la app ya estaba usando.
  const { row } = await requireMachine(ctx, sandboxId);
  const current = ((row.runspec as Runspec)?.secretNames ?? []) as string[];
  const secretNames = [...new Set([...current, ...names])].sort();
  await setRunspec(ctx, sandboxId, { secretNames });

  return { ok: true, secretNames, ...(await applyNow(ctx, sandboxId, opts.restart)) };
}

/** Qué secretos usa esta app. Devuelve nombres, nunca valores. */
export async function listMachineSecrets(
  ctx: AuthContext,
  sandboxId: string
): Promise<{ secretNames: string[]; inVault: string[] }> {
  requireScope(ctx, "READ");
  const { row, owner } = await requireMachine(ctx, sandboxId);
  const secretNames = ((row.runspec as Runspec)?.secretNames ?? []) as string[];
  // Lo que ESTA máquina puede recibir: los globales del dueño y los suyos (con
  // su nombre de app), nunca los de otras máquinas.
  const suffix = machineSecretName(sandboxId, "");
  const inVault = new Set<string>();
  for (const { name } of await listSecrets(owner)) {
    if (name.endsWith(suffix)) inVault.add(name.slice(0, -suffix.length));
    else if (!/__M_[A-Z0-9]+$/.test(name)) inVault.add(name);
  }
  return { secretNames, inVault: [...inVault].sort() };
}

/**
 * Deja de inyectar un secreto en esta app (no lo borra del vault).
 *
 * Reinicia por default, igual que `setMachineSecrets`: quitar una variable
 * tampoco debería requerir un deploy. Si la app la necesitaba para arrancar,
 * NO volverá — que es exactamente lo que se pidió, y mejor verlo ahora que en
 * el siguiente release.
 */
export async function unsetMachineSecret(
  ctx: AuthContext,
  sandboxId: string,
  name: string,
  opts: { restart?: boolean } = {}
): Promise<SecretsResult> {
  requireScope(ctx, "WRITE");
  const { row } = await requireMachine(ctx, sandboxId);
  const current = ((row.runspec as Runspec)?.secretNames ?? []) as string[];
  const secretNames = current.filter((n) => n !== name);
  await setRunspec(ctx, sandboxId, { secretNames });
  return { ok: true, secretNames, ...(await applyNow(ctx, sandboxId, opts.restart)) };
}

// --- adopt -----------------------------------------------------------------

/**
 * Lee un dotenv tal como lo consume `docker --env-file`: `KEY=VALUE` por renglón,
 * el valor LITERAL. Por eso un valor que empieza con comillas no se adivina (docker
 * las pasaría tal cual y un dotenv de node las quitaría): se rechaza y se dice cuál.
 */
export function parseAdoptEnv(text: string): { values: Record<string, string>; problems: string[] } {
  const values: Record<string, string> = {};
  const problems: string[] = [];
  for (const [i, raw] of text.split(/\r?\n/).entries()) {
    // Como docker: sólo se quita el espacio de la IZQUIERDA del renglón.
    const line = raw.trimStart();
    if (!line.trim() || line.startsWith("#")) continue;
    const m = /^(?:export\s+)?([^=\s]+)=(.*)$/.exec(line);
    if (!m) {
      problems.push(`renglón ${i + 1}: se esperaba NOMBRE=valor`);
      continue;
    }
    const [, name, value] = m;
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) problems.push(`${name}: el nombre debe ir en MAYÚSCULAS_CON_GUION_BAJO`);
    else if (/^["']/.test(value)) problems.push(`${name}: el valor empieza con comillas`);
    else if (name in values) problems.push(`${name}: viene dos veces`);
    else values[name] = value;
  }
  return { values, problems };
}

export interface AdoptResult {
  ok: true;
  dryRun: boolean;
  sandboxId: string;
  name: string;
  tier: string;
  template: string;
  unit?: string;
  /** Nombres importados al vault desde `importEnvFrom`. Nunca valores. */
  imported: string[];
}

/**
 * Registra en EasyBits una caja que ya corre y no tiene fila (p. ej. migrada desde
 * Fly por runbook), para que sus secretos vivan en el vault del dueño.
 *
 * NO toca la caja: ni la reinicia, ni la vuelve a cobrar, ni le cambia el arranque.
 * Queda con `managedBy: "external"` (ver externalMachine.ts). Si se pide
 * `importEnvFrom`, el SERVIDOR lee ese archivo dentro de la caja y lo copia al vault:
 * los valores nunca pasan por el cliente, y la respuesta sólo lleva nombres.
 */
export async function adoptMachine(
  ctx: AuthContext,
  params: { sandboxId: string; name: string; tier?: string; unit?: string; importEnvFrom?: string; dryRun?: boolean }
): Promise<AdoptResult> {
  requireScope(ctx, "WRITE");
  const { sandboxId } = params;
  const notFound = () => {
    const e: any = new Error(`Machine ${sandboxId} not found`);
    e.code = "MachineNotFound";
    e.status = 404;
    return e;
  };

  const existing = await db.sandbox.findUnique({ where: { sandboxId } });
  if (existing && existing.status !== "destroyed") {
    // Sin oráculo: a quien no es dueño le da igual 404 que «ya existe».
    if (existing.ownerId !== ctx.user.id) throw notFound();
    const e: any = new Error(`Machine ${sandboxId} ya está registrada en EasyBits.`);
    e.code = "AlreadyRegistered";
    e.status = 409;
    throw e;
  }

  // Sin fila, el host contesta con el dueño de la sesión: si la caja no es suya, 404.
  const host = await getSandbox(ctx, sandboxId).catch(() => null);
  if (!host || host.ownerId !== ctx.user.id) throw notFound();

  const tier = params.tier ?? host.metadata?.eb_tier ?? "mini";
  const template = String(host.template ?? "app-host");

  let imported: Record<string, string> = {};
  if (params.importEnvFrom) {
    const file = await readFile(ctx, sandboxId, { path: params.importEnvFrom }).catch(() => null);
    if (!file) {
      const e: any = new Error(`No se pudo leer ${params.importEnvFrom} dentro de la caja.`);
      e.code = "ImportEnvUnreadable";
      e.status = 400;
      throw e;
    }
    const { values, problems } = parseAdoptEnv(file.content);
    if (problems.length) {
      const e: any = new Error(`${params.importEnvFrom} no se importó: ${problems.join("; ")}`);
      e.code = "ImportEnvInvalid";
      e.status = 400;
      throw e;
    }
    imported = values;
  }

  const result: AdoptResult = {
    ok: true,
    dryRun: !!params.dryRun,
    sandboxId,
    name: params.name,
    tier,
    template,
    ...(params.unit ? { unit: params.unit } : {}),
    imported: Object.keys(imported).sort(),
  };
  if (params.dryRun) return result;

  const runspec = runspecSchema.parse({
    appDir: "/app",
    ...(params.unit ? { unit: params.unit } : {}),
    ...(result.imported.length ? { secretNames: result.imported } : {}),
  });
  const data = {
    ownerId: ctx.user.id,
    persistent: true,
    tier,
    template,
    cpuMode: "shared",
    name: params.name,
    status: "running",
    managedBy: "external",
    runspec,
  };
  // Una fila `destroyed` con el mismo sandboxId se reusa (sandboxId es único).
  if (existing) await db.sandbox.update({ where: { sandboxId }, data });
  else await db.sandbox.create({ data: { sandboxId, ...data } });

  for (const name of result.imported) {
    await createSecret(ctx.user.id, { name: machineSecretName(sandboxId, name), value: imported[name] });
  }
  console.warn(
    `[machines-adopt] ${ctx.user.id} adoptó ${sandboxId} (${params.name}); secretos importados: ${result.imported.join(", ") || "ninguno"}`
  );
  return result;
}

// --- publish ---------------------------------------------------------------

/**
 * Fail loudly if the box lacks the tooling, instead of producing a corrupt
 * tarball that only reveals itself on the day someone needs to restore.
 */
async function preflight(owner: string, sandboxId: string): Promise<void> {
  const res = await execSandboxRaw(
    owner,
    sandboxId,
    "for b in tar gzip curl sha256sum; do command -v $b >/dev/null || echo MISSING:$b; done",
    30
  );
  const missing = (res.stdout || "")
    .split("\n")
    .filter((l) => l.startsWith("MISSING:"))
    .map((l) => l.slice(8));
  if (missing.length) {
    const e: any = new Error(
      `Box is missing required tooling: ${missing.join(", ")}. Install it (e.g. apt-get install -y ${missing.join(" ")}) and retry.`
    );
    e.code = "ReleaseToolingMissing";
    throw e;
  }
}

export async function publishRelease(
  ctx: AuthContext,
  sandboxId: string,
  params: { message?: string; prebuilt?: boolean } = {}
): Promise<ReleaseRecord> {
  requireScope(ctx, "WRITE");
  const { row, owner } = await requireMachine(ctx, sandboxId);
  assertNotExternal(row, "releases publish");
  const machineSpec = (row.runspec as Runspec) ?? null;
  // `prebuilt` aquí es POR RELEASE: el tarball lleva el build y el runspec
  // guardado en la fila lo dice, así que rollback/redeploy no reconstruyen.
  // El runspec de la MÁQUINA no cambia: un launch posterior desde repo
  // sigue buildeando tras el clone.
  const spec: Runspec | null =
    machineSpec && params.prebuilt ? { ...machineSpec, prebuilt: true } : machineSpec;
  if (!spec) {
    const e: any = new Error(
      "This machine has no runspec — call set_machine_runspec first (at minimum appDir, plus buildCommand/startCommand or unit)."
    );
    e.code = "RunspecMissing";
    throw e;
  }

  // One publish at a time per box: two concurrent tars of the same tree would
  // race on the staging file and produce garbage.
  const inflight = await db.machineRelease.findFirst({
    where: {
      sandboxId,
      status: "pending",
      createdAt: { gt: new Date(Date.now() - 10 * 60_000) },
    },
  });
  if (inflight) {
    const e: any = new Error(`A release is already being published for ${sandboxId}`);
    e.code = "ReleaseInProgress";
    throw e;
  }

  await preflight(owner, sandboxId);

  const releaseId = `rel_${nanoid(12)}`;
  const storageKey = `releases/${owner}/${sandboxId}/${releaseId}.tar.gz`;
  const last = await db.machineRelease.findFirst({
    where: { sandboxId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  const version = (last?.version ?? 0) + 1;

  const created = await db.machineRelease.create({
    data: {
      ownerId: owner,
      releaseId,
      sandboxId,
      version,
      storageKey,
      runspec: spec,
      tier: row.tier,
      template: row.template,
      message: params.message ?? null,
      status: "pending",
    },
  });

  const storage = getPlatformDefaultClient({ prefix: "" });

  try {
    const putUrl = await storage.getPutUrl(storageKey, { timeout: PUT_TTL_SECONDS });
    // The presigned URL is a write capability on our bucket, so it never goes
    // on a command line (journald, ps, exec logs). It lands in a file we always
    // remove, and is read back with $(cat).
    const urlFile = `${TMPDIR}/.eb-${releaseId}.url`;
    await writeFile(ctx, sandboxId, { path: urlFile, content: putUrl });

    const tarball = `${TMPDIR}/${releaseId}.tar.gz`;
    const script = buildPublishScript({ spec, tarball, urlFile });

    const timeout = Math.min(spec.buildTimeoutSec ?? 600, 600);
    const res = await execSandboxRaw(owner, sandboxId, script, timeout);
    // Cleanup is best-effort: if the script died mid-way the staging file and
    // the URL file would otherwise linger inside the customer's box.
    if (res.exitCode !== 0) {
      await execSandboxRaw(
        owner,
        sandboxId,
        `rm -f ${shQuote(`${TMPDIR}/${releaseId}.tar.gz`)} ${shQuote(urlFile)}`,
        30
      ).catch(() => {});
    }

    const out = (res.stdout || "").trim();
    const tooBig = out.split("\n").find((l) => l.startsWith("TOOBIG:"));
    if (tooBig) {
      const e: any = new Error(
        `App tarball is ${tooBig.slice(7)} bytes, over the ${MAX_BYTES} limit. Tighten runspec.excludes.`
      );
      e.code = "ReleaseTooLarge";
      throw e;
    }
    if (res.exitCode !== 0 || res.truncated) {
      throw new Error(
        redact(`Publish failed (exit ${res.exitCode}): ${(res.stderr || res.stdout || "").slice(-800)}`)
      );
    }
    const ok = out.split("\n").find((l) => l.startsWith("OK:"));
    if (!ok) throw new Error(redact(`Publish produced no result marker: ${out.slice(-400)}`));
    const [, sha256, sizeStr] = ok.split(":");
    const reported = Number(sizeStr);

    // The box says it uploaded N bytes. Confirm against the bucket before this
    // release is allowed to look usable — an unverified release is exactly the
    // kind of thing that "works" until the day it has to.
    const head = await storage.headObject(storageKey);
    if (!head) throw new Error("Upload reported success but the object is not in storage");
    if (head.size !== reported) {
      throw new Error(`Size mismatch: box reported ${reported} bytes, storage has ${head.size}`);
    }

    const updated = await db.machineRelease.update({
      where: { id: created.id },
      data: { status: "available", sha256, sizeBytes: BigInt(reported) },
    });
    await db.sandbox.update({ where: { sandboxId }, data: { currentReleaseId: releaseId } });
    await pruneOldReleases(owner, sandboxId);
    return toRecord(updated);
  } catch (err: any) {
    await db.machineRelease
      .update({
        where: { id: created.id },
        data: { status: "failed", error: redact(String(err?.message ?? err)).slice(0, 900) },
      })
      .catch(() => {});
    // Never leave a half-written object behind pretending to be a release.
    await storage.deleteObject(storageKey).catch(() => {});
    throw err;
  }
}

/** Keep the newest N releases per machine; drop object + row for the rest. */
async function pruneOldReleases(ownerId: string, sandboxId: string): Promise<void> {
  const rows = await db.machineRelease.findMany({
    where: { sandboxId, status: "available" },
    orderBy: { version: "desc" },
    skip: KEEP_PER_SANDBOX,
  });
  if (!rows.length) return;
  const storage = getPlatformDefaultClient({ prefix: "" });
  for (const r of rows) {
    await storage.deleteObject(r.storageKey).catch(() => {});
    await db.machineRelease.delete({ where: { id: r.id } }).catch(() => {});
  }
}

// --- read ------------------------------------------------------------------

export async function listReleases(
  ctx: AuthContext,
  params: { sandboxId?: string; limit?: number; cursor?: string } = {}
): Promise<{ items: ReleaseRecord[]; nextCursor?: string }> {
  requireScope(ctx, "READ");
  const limit = Math.min(params.limit ?? 20, 100);
  const ownerId = params.sandboxId
    ? (await requireMachine(ctx, params.sandboxId)).owner
    : ctx.user.id;
  const offset = params.cursor ? Number(params.cursor) : 0;
  const rows = await db.machineRelease.findMany({
    where: { ownerId, ...(params.sandboxId ? { sandboxId: params.sandboxId } : {}) },
    orderBy: [{ sandboxId: "asc" }, { version: "desc" }],
    skip: offset,
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(toRecord);
  return {
    items,
    nextCursor: rows.length > limit ? String(offset + limit) : undefined,
  };
}

export async function getRelease(
  ctx: AuthContext,
  releaseId: string,
  opts: { withDownloadUrl?: boolean } = {}
): Promise<ReleaseRecord & { downloadUrl?: string }> {
  requireScope(ctx, "READ");
  const row = await findOwnedRelease(ctx, releaseId);
  const rec = toRecord(row);
  if (!opts.withDownloadUrl) return rec;
  const url = await getPlatformDefaultClient({ prefix: "" }).getReadUrl(row.storageKey, 900);
  return { ...rec, downloadUrl: url };
}

async function findOwnedRelease(ctx: AuthContext, releaseId: string) {
  const row = await db.machineRelease.findUnique({ where: { releaseId } });
  if (!row) {
    const e: any = new Error(`Release ${releaseId} not found`);
    e.code = "ReleaseNotFound";
    throw e;
  }
  // Delegated access is granted per-machine, so authorize through the machine.
  await requireMachine(ctx, row.sandboxId).catch(() => {
    if (row.ownerId !== ctx.user.id) {
      const e: any = new Error(`Release ${releaseId} not found`);
      e.code = "ReleaseNotFound";
      throw e;
    }
  });
  return row;
}

export async function deleteRelease(ctx: AuthContext, releaseId: string): Promise<{ ok: true }> {
  requireScope(ctx, "DELETE");
  const row = await findOwnedRelease(ctx, releaseId);
  const inUse = await db.sandbox.findFirst({
    where: { currentReleaseId: releaseId, status: { notIn: ["destroyed"] } },
  });
  if (inUse) {
    const e: any = new Error(
      `Release ${releaseId} is the one currently deployed on ${inUse.sandboxId}. Deploy or roll back to another release first.`
    );
    e.code = "ReleaseInUse";
    throw e;
  }
  await getPlatformDefaultClient({ prefix: "" }).deleteObject(row.storageKey).catch(() => {});
  await db.machineRelease.delete({ where: { id: row.id } });
  return { ok: true };
}

// --- deploy / rollback -----------------------------------------------------

/**
 * Download + unpack a release into a box, atomically: it lands in a sibling
 * directory and only swaps in once the untar succeeded, so a failed download
 * can't leave the app half-overwritten.
 */
async function unpackInto(
  ctx: AuthContext,
  sandboxId: string,
  ownerId: string,
  storageKey: string,
  appDir: string
): Promise<void> {
  const url = await getPlatformDefaultClient({ prefix: "" }).getReadUrl(storageKey, 900);
  const stamp = nanoid(8);
  const urlFile = `${TMPDIR}/.eb-get-${stamp}.url`;
  await writeFile(ctx, sandboxId, { path: urlFile, content: url });
  const dir = appDir.replace(/\/$/, "");
  const staging = `${dir}.new-${stamp}`;
  const old = `${dir}.old-${stamp}`;
  // appDir is usually the machine's data volume (`diskMb` mounts an ext4 at
  // /app), and you cannot rename a mount point — `mv /app /app.old` fails with
  // EBUSY. So: swap the DIRECTORY when it is a plain dir, and swap its CONTENTS
  // when it is a mount. Both paths stage first and only touch the live tree
  // once the download and untar succeeded.
  const script = [
    "set -e",
    `rm -rf ${shQuote(staging)} && mkdir -p ${shQuote(staging)}`,
    `curl -fsSL -o ${shQuote(`${TMPDIR}/${stamp}.tgz`)} "$(cat ${shQuote(urlFile)})"`,
    `tar xzf ${shQuote(`${TMPDIR}/${stamp}.tgz`)} -C ${shQuote(staging)}`,
    `if mountpoint -q ${shQuote(dir)} 2>/dev/null || ! [ -d ${shQuote(dir)} ]; then`,
    // Mount point (or missing): replace what's inside, keeping the mount.
    // lost+found belongs to the filesystem, not to the app — never delete it.
    `  mkdir -p ${shQuote(dir)}`,
    `  find ${shQuote(dir)} -mindepth 1 -maxdepth 1 ! -name 'lost+found' -exec rm -rf {} +`,
    `  cp -a ${shQuote(staging)}/. ${shQuote(dir)}/`,
    `  rm -rf ${shQuote(staging)}`,
    "else",
    // Plain directory: atomic rename, the old tree survives until the swap.
    `  mv ${shQuote(dir)} ${shQuote(old)}`,
    `  mv ${shQuote(staging)} ${shQuote(dir)}`,
    `  rm -rf ${shQuote(old)}`,
    "fi",
    `rm -f ${shQuote(`${TMPDIR}/${stamp}.tgz`)} ${shQuote(urlFile)}`,
    "echo UNPACK_OK",
  ].join("\n");
  const res = await execSandboxRaw(ownerId, sandboxId, script, 300);
  if (res.exitCode !== 0 || !(res.stdout || "").includes("UNPACK_OK")) {
    await execSandboxRaw(
      ownerId,
      sandboxId,
      `rm -rf ${shQuote(staging)} ${shQuote(`${TMPDIR}/${stamp}.tgz`)} ${shQuote(urlFile)}`,
      30
    ).catch(() => {});
    throw new Error(
      redact(`Unpack failed (exit ${res.exitCode}): ${(res.stderr || res.stdout || "").slice(-800)}`)
    );
  }
}

/** Build + start, honouring the runspec. Prefers a systemd unit over a raw command. */
/**
 * Baja los secretos que la app declaró y los deja en un archivo dentro de la
 * máquina, legible solo por root.
 *
 * Es el paso que le faltaba a una máquina normal: provisionRuntime inyecta
 * `env` sólo para los templates con runtime gestionado (ghostyclaw y
 * compañía) y se sale antes en cualquier otro, así que una app cualquiera no
 * tenía forma de recibir su DATABASE_URL. Los valores nunca tocan el runspec
 * ni el tarball: se resuelven del vault en cada build y en cada arranque, de
 * modo que rotar un secreto es cambiarlo en el vault y redesplegar.
 */
async function materializeSecrets(
  ctx: AuthContext,
  sandboxId: string,
  spec: Runspec
): Promise<boolean> {
  const { written } = await writeSecretsFile(ctx, sandboxId, {
    dir: spec.appDir,
    names: spec.secretNames ?? [],
    hint: `Cárgalos con PUT /api/v2/machines/${sandboxId}/secrets.`,
  });
  return written;
}

/**
 * Envuelve un comando para que corra con los secretos ya en el entorno.
 *
 * `exec` va pegado al comando final, nunca delante de todo: `exec set -a`
 * revienta porque `set` es un builtin del shell y no un ejecutable, y el
 * arranque muere antes de llegar a la app.
 */
function withSecrets(
  command: string,
  spec: Runspec,
  hasSecrets: boolean,
  opts: { exec?: boolean } = {}
) {
  // runspec.env se guardaba pero nunca llegaba al proceso: la app arrancaba
  // con sus defaults de código (PORT, URLs) aunque el runspec dijera otra
  // cosa. Van primero; los secretos del vault, después, ganan por nombre.
  const exports = Object.entries(spec.env ?? {})
    .map(([k, v]) => `export ${k}=${shQuote(String(v))};`)
    .join(" ");
  return sourceSecrets(hasSecrets ? `${spec.appDir}/${SECRETS_FILE}` : "", command, {
    exec: opts.exec,
    exports,
  });
}

/** Unit de systemd que sostiene la app arrancada por `startCommand`. */
export const APP_UNIT = "easybits-app";

/** Script de arranque que la unit ejecuta (secretos + runspec.env + exec). */
export const START_SCRIPT_FILE = ".easybits-start.sh";

/**
 * Arranca la app bajo una unit de systemd, REEMPLAZANDO la que ya estuviera
 * corriendo.
 *
 * Antes era `nohup … &` con un pidfile. Funcionaba hasta que la caja
 * reiniciaba (resume tras suspensión, reboot del fierro): nadie volvía a
 * arrancar la app y el sitio quedaba en 502 hasta que alguien lo notara —
 * brendago.studio estuvo ~5h caído así el 2026-09-12. Con la unit
 * (`Restart=always`, enabled) la app vuelve sola tras un crash o un boot.
 *
 * Sigue parando a mano lo que ocupe el puerto: cajas anteriores a esto tienen
 * el proceso suelto de `nohup`, y ese es justo el que hay que reemplazar.
 */
export function buildStartScript(spec: Runspec, hasSecrets: boolean): string {
  const dir = shQuote(spec.appDir);
  const pid = shQuote(PID_FILE);
  const port = spec.port ?? 3000;
  const command = withSecrets(spec.startCommand!, spec, hasSecrets, { exec: true });
  const startScript = `${spec.appDir}/${START_SCRIPT_FILE}`;
  const unit = [
    "[Unit]",
    "Description=EasyBits hosted app",
    "After=network.target app.mount",
    "",
    "[Service]",
    `WorkingDirectory=${spec.appDir}`,
    `Environment=PORT=${port} NODE_ENV=production PATH=/usr/local/bin:/usr/bin:/bin`,
    `ExecStart=/bin/sh ${startScript}`,
    "Restart=always",
    "RestartSec=3",
    // Tope de memoria sobre la RAM REAL de la caja (no la del catálogo: una
    // nano trae 496 MB aunque el catálogo diga 256). Sin tope, una app que
    // crece dispara el OOM global, que puede matar a sandbox-agent en vez de
    // a ella; la bitácora de Normi estuvo ~31 h caída así el 2026-10-11. Con
    // tope el OOM pega dentro de la unit y Restart=always la relanza en 3 s.
    // Sin MemoryHigh a propósito: las cajas de 232 MB ya corren su app al
    // ~74 %, y un MemoryHigh por debajo las frenaría todo el tiempo.
    "MemoryMax=85%",
    // Un servidor Node que atiende SIGTERM con server.close() espera a que se
    // cierren las conexiones keep-alive del proxy, y systemd lo aguantaba 90 s
    // (su default). El exec que arranca el deploy también dura 90 s: todo
    // redeploy de una app así moría por timeout ("exit -1", sin salida).
    "TimeoutStopSec=10",
    `StandardOutput=append:${APP_LOG_FILE}`,
    `StandardError=append:${APP_LOG_FILE}`,
    "",
    "[Install]",
    "WantedBy=multi-user.target",
    "",
  ].join("\n");
  return [
    `cd ${dir}`,
    // 0. La unit, si ya existe: se para antes de tocar el puerto.
    //    Con tope: una unit instalada antes de TimeoutStopSec=10 tarda hasta
    //    90 s en soltar una app Node, y este exec entero dura 90.
    `timeout 15 systemctl stop ${APP_UNIT} 2>/dev/null || systemctl kill -s KILL ${APP_UNIT} 2>/dev/null || true`,
    // 1. La instancia suelta (cajas anteriores a la unit), por su pid.
    `if [ -f ${pid} ]; then OLD=$(cat ${pid}); kill "$OLD" 2>/dev/null || true; rm -f ${pid}; fi`,
    // 2. Y quien siga ocupando el puerto, venga de donde venga. El pid sale de
    //    `ss`, que está en el template; con `fuser` no funcionaba porque
    //    psmisc no viene instalado.
    `killPortHolders() { ss -ltnp 2>/dev/null | grep ":${port} " | grep -o "pid=[0-9]*" | cut -d= -f2 | sort -u | while read P; do [ -n "$P" ] && kill $1 "$P" 2>/dev/null || true; done; }`,
    `killPortHolders`,
    `for i in 1 2 3 4 5; do ss -ltn 2>/dev/null | grep -q ":${port} " || break; sleep 1; done`,
    `killPortHolders -9`,
    `for i in 1 2 3; do ss -ltn 2>/dev/null | grep -q ":${port} " || break; sleep 1; done`,
    // 3. Script de arranque (secretos + exec) y unit que lo sostiene.
    `printf '%s\n' ${shQuote("#!/bin/sh")} ${shQuote(`cd ${shQuote(spec.appDir)}`)} ${shQuote(command)} > ${shQuote(startScript)}`,
    `chmod 700 ${shQuote(startScript)}`,
    `printf '%s' ${shQuote(unit)} > /etc/systemd/system/${APP_UNIT}.service`,
    `: > ${APP_LOG_FILE}`,
    `systemctl daemon-reload`,
    `systemctl enable ${APP_UNIT} >/dev/null 2>&1 || true`,
    `systemctl restart ${APP_UNIT}`,
    `sleep 3`,
    // Que la unit siga viva Y escuchando; si no, el log dice por qué.
    `if systemctl is-active --quiet ${APP_UNIT}; then echo STARTED; else echo "NO_ARRANCO"; tail -30 ${APP_LOG_FILE}; exit 1; fi`,
  ].join("\n");
}

/**
 * El log de LA APP, no del sistema. Con unit systemd es el journal de esa
 * unit; sin unit es el archivo al que `buildStartScript` redirige la salida.
 * `readLogs` a secas (journalctl) no ve ese archivo, y por eso la pestaña
 * Registro salía vacía para todo lo que arrancaba por `startCommand`.
 */
export async function readMachineLogs(
  ctx: AuthContext,
  sandboxId: string,
  params: { lines?: number; grep?: string } = {}
): Promise<{ source: "unit" | "file"; command: string; output: string; exitCode: number }> {
  requireScope(ctx, "READ");
  const { row, owner } = await requireMachine(ctx, sandboxId);
  const spec = (row.runspec as Runspec | null) ?? null;
  const lines = Math.min(Math.max(params.lines ?? 200, 1), 5000);
  if (spec?.unit) {
    const r = await readLogs(ctx, sandboxId, { unit: spec.unit, lines, grep: params.grep });
    return { source: "unit", command: r.command, output: r.output, exitCode: r.exitCode };
  }
  let command = `tail -n ${lines} ${shQuote(APP_LOG_FILE)} 2>/dev/null || true`;
  if (params.grep) command += ` | grep -- ${shQuote(params.grep)}`;
  const res = await execSandboxRaw(owner, sandboxId, command, 30);
  return { source: "file", command, output: res.stdout || res.stderr || "", exitCode: res.exitCode };
}

async function buildAndStart(
  ctx: AuthContext,
  sandboxId: string,
  ownerId: string,
  spec: Runspec
): Promise<{ buildOutput?: string; startOutput?: string; exitCode: number }> {
  let buildOutput: string | undefined;
  // Antes de construir: el build también los necesita (prisma generate lee
  // DATABASE_URL, los bundlers leen sus tokens).
  const hasSecrets = await materializeSecrets(ctx, sandboxId, spec);
  // Prebuilt: the artifact already contains dist/ and node_modules, so building
  // again would only burn a minute of the customer's downtime for nothing.
  if (spec.prebuilt) {
    if (spec.unit) {
      const r = await runtimeControl(ctx, sandboxId, { action: "restart", unit: spec.unit });
      return { startOutput: r.output, exitCode: r.exitCode };
    }
  } else if (spec.buildCommand) {
    const r = await runtimeControl(ctx, sandboxId, {
      action: "rebuild",
      buildCommand: withSecrets(spec.buildCommand, spec, hasSecrets),
      cwd: spec.appDir,
      unit: spec.unit,
    });
    buildOutput = r.buildOutput;
    // A failed build must NOT be followed by a restart — you keep the daemon
    // that currently works. runtimeControl already enforces that; surface it.
    if (r.exitCode !== 0) return { buildOutput, startOutput: r.output, exitCode: r.exitCode };
    if (spec.unit) return { buildOutput, startOutput: r.output, exitCode: 0 };
  } else if (spec.unit) {
    const r = await runtimeControl(ctx, sandboxId, { action: "restart", unit: spec.unit });
    return { startOutput: r.output, exitCode: r.exitCode };
  }
  if (spec.startCommand) {
    const res = await execSandboxRaw(
      ownerId,
      sandboxId,
      buildStartScript(spec, hasSecrets),
      90
    );
    const output = res.stdout || res.stderr || "";
    // Arrancar y no quedarse escuchando es un fallo, aunque el shell devuelva
    // 0: el `nohup … &` sale bien aunque el proceso muera al segundo.
    if (!output.includes("STARTED")) {
      return { buildOutput, startOutput: output, exitCode: res.exitCode || 1 };
    }
    return { buildOutput, startOutput: output, exitCode: res.exitCode };
  }
  return { buildOutput, exitCode: 0 };
}

/**
 * Reinicia el proceso de la app con los secretos y el runspec ACTUALES.
 *
 * Es el paso corto que faltaba: `materializeSecrets` reescribe
 * `.easybits.env` dentro de la caja y el arranque lo vuelve a leer, así que
 * cambiar una variable ya no obliga a un release entero. No descarga ni
 * construye nada — no es `applyRelease` (baja un tarball) ni
 * `recreateFromRelease` (crea otra caja).
 *
 * Reusa `buildAndStart` a propósito, con el spec forzado a no construir: un
 * segundo camino de arranque acabaría desincronizándose del real.
 */
export async function restartMachine(
  ctx: AuthContext,
  sandboxId: string
): Promise<{ ok: boolean; restarted: boolean; startOutput?: string; exitCode: number }> {
  requireScope(ctx, "WRITE");
  const { row, owner } = await requireMachine(ctx, sandboxId);
  const spec = runspecSchema.parse((row.runspec as Runspec) ?? {});
  const started = await buildAndStart(ctx, sandboxId, owner, {
    ...spec,
    prebuilt: true,
    buildCommand: undefined,
  });
  const restarted = started.exitCode === 0;
  return {
    ok: restarted,
    restarted,
    startOutput: started.startOutput,
    exitCode: started.exitCode,
  };
}

/**
 * El runspec de un release con los secretNames que la máquina tiene HOY.
 *
 * Los secretos no son código: se cargan aparte (`machines secrets set`) y un
 * release publicado antes de cargarlos no los lista. Volver a ese release —a
 * mano o por el rollback automático de un launch fallido— los borraba y la app
 * ya no arrancaba (p. ej. "JWT_SECRET es obligatorio").
 */
export function releaseSpecKeepingSecrets(releaseRunspec: unknown, currentRunspec: unknown): Runspec {
  const spec = runspecSchema.parse(releaseRunspec ?? {});
  const current = ((currentRunspec as Partial<Runspec>)?.secretNames ?? []) as string[];
  const names = [...new Set([...(spec.secretNames ?? []), ...current])].sort();
  return names.length ? { ...spec, secretNames: names } : spec;
}

/** Roll the SAME box back (or forward) to a given release, in place. */
export async function applyRelease(
  ctx: AuthContext,
  sandboxId: string,
  releaseId: string
): Promise<{ sandboxId: string; releaseId: string; version: number; exitCode: number; buildOutput?: string }> {
  requireScope(ctx, "WRITE");
  const { owner, row } = await requireMachine(ctx, sandboxId);
  assertNotExternal(row, "releases apply");
  const rel = await findOwnedRelease(ctx, releaseId);
  if (rel.status !== "available") {
    const e: any = new Error(`Release ${releaseId} is ${rel.status}, not available`);
    e.code = "ReleaseNotAvailable";
    throw e;
  }
  const spec = releaseSpecKeepingSecrets(rel.runspec, row.runspec);
  await unpackInto(ctx, sandboxId, owner, rel.storageKey, spec.appDir);
  const started = await buildAndStart(ctx, sandboxId, owner, spec);
  await db.sandbox.update({
    where: { sandboxId },
    data: { currentReleaseId: releaseId, runspec: spec },
  });
  return {
    sandboxId,
    releaseId,
    version: rel.version,
    exitCode: started.exitCode,
    buildOutput: started.buildOutput,
  };
}

/**
 * Build a BRAND NEW box from a release. One code path serves both jobs that
 * matter: recovering a machine that died, and changing tier (the resize the
 * host has no primitive for).
 *
 * `replaceSandboxId` releases the old machine once the new one is confirmed
 * running — without it a "resize" quietly bills the customer twice. The old
 * machine keeps its 7-day soft-delete window, which is the rollback.
 */
export async function recreateFromRelease(
  ctx: AuthContext,
  params: {
    releaseId: string;
    tier?: string;
    name?: string;
    cpuMode?: "shared" | "reserved";
    diskAddonsGB?: number;
    replaceSandboxId?: string;
  }
): Promise<{ sandboxId: string; releaseId: string; exitCode: number; buildOutput?: string; replaced?: string }> {
  requireScope(ctx, "WRITE");
  const rel = await findOwnedRelease(ctx, params.releaseId);
  // Redeploy compra una caja nueva (y puede liberar la vieja): es cobro, sólo el dueño.
  // Sin esto el staff compraba la caja a SU nombre y borraba la del cliente.
  if (rel.ownerId !== ctx.user.id) {
    const e: any = new Error("Sólo el dueño de la máquina puede recrearla o cambiarle el tamaño.");
    e.code = "OwnerOnly";
    e.status = 403;
    throw e;
  }
  if (rel.status !== "available") {
    const e: any = new Error(`Release ${params.releaseId} is ${rel.status}, not available`);
    e.code = "ReleaseNotAvailable";
    throw e;
  }
  const spec = runspecSchema.parse(rel.runspec ?? {});

  // Hosting por cotización: sólo se recrea sin cotizar una máquina que el dueño YA paga a
  // precio de lista (la nueva toma su lugar y la vieja se libera). Una de precio acordado o
  // de suscripción compartida se ajusta a mano: recrearla la cobraría a lista.
  let renewal = false;
  if (params.replaceSandboxId) {
    const old = await db.sandbox.findUnique({ where: { sandboxId: params.replaceSandboxId } });
    if (old && old.ownerId === ctx.user.id) {
      const shared = old.stripeSubscriptionId
        ? (await db.sandbox.count({ where: { stripeSubscriptionId: old.stripeSubscriptionId } })) > 1
        : false;
      if (old.agreedMonthlyMxn != null || shared) {
        const e: any = new Error("Esta máquina tiene un precio acordado; escríbenos a soporte@easybits.cloud para cambiarle el tamaño.");
        e.code = "AgreedPrice";
        e.status = 409;
        throw e;
      }
      renewal = !!(old.stripeSubItemId || old.stripeSubscriptionId);
    }
  }

  const bought = await buyMachine(ctx, {
    renewal,
    tier: params.tier ?? rel.tier ?? "micro",
    template: (rel.template as any) ?? "node",
    name: params.name ?? `${rel.sandboxId}-r${rel.version}`,
    cpuMode: params.cpuMode,
    diskAddonsGB: params.diskAddonsGB,
    env: spec.env,
  });
  if (bought.checkoutUrl) {
    const e: any = new Error(
      `This account has no plan to bill the new machine against. Pay for it first: ${bought.checkoutUrl} — then redeploy onto the machine it creates.`
    );
    e.code = "MachinePaymentRequired";
    e.status = 402;
    e.checkoutUrl = bought.checkoutUrl;
    throw e;
  }
  const created = bought.machine!;

  try {
    const owner = await effectiveOwnerId(ctx, created.sandboxId);
    // Una caja recién comprada dice "provisioning" un momento, y el host
    // responde 503 "sandbox not running" a todo lo que le llegue mientras
    // tanto. Sin esperarla, el primer files/write moría y el redeploy —que es
    // también el resize y la recuperación tras perder una máquina— fallaba
    // siempre. launchApp ya lo hacía; este camino no.
    await waitUntilRunning(ctx, created.sandboxId, { timeoutMs: 90_000 }).catch(() => {
      const e: any = new Error(
        `Machine ${created.sandboxId} did not reach "running" in time; nothing was deployed onto it.`
      );
      e.code = "MachineNotRunning";
      e.status = 503;
      throw e;
    });
    await unpackInto(ctx, created.sandboxId, owner, rel.storageKey, spec.appDir);
    // Los secretos de la máquina original viajan con ella (ver machineSecretName).
    await copyMachineSecrets(ctx.user.id, rel.sandboxId, created.sandboxId, spec.secretNames ?? []);
    const started = await buildAndStart(ctx, created.sandboxId, owner, spec);
    await db.sandbox.update({
      where: { sandboxId: created.sandboxId },
      data: { runspec: spec, currentReleaseId: rel.releaseId, backupScope: "data" },
    });

    let replaced: string | undefined;
    if (params.replaceSandboxId && started.exitCode === 0) {
      // Only after the replacement is actually up. Soft-delete keeps the old
      // box restorable for 7 days if this turns out to be wrong.
      const box = await getSandbox(ctx, created.sandboxId).catch(() => null);
      if (box?.status === "running") {
        await releasePermanent(ctx, params.replaceSandboxId);
        replaced = params.replaceSandboxId;

        // El historial se muda con la máquina. Los releases cuelgan del
        // sandboxId, así que una caja recreada nacía sin ninguno: cero
        // versiones a las que volver, justo después de la operación en la que
        // más falta hace poder volver. Y los de la vieja quedaban colgando de
        // una caja que ya no existe.
        await db.machineRelease
          .updateMany({
            where: { sandboxId: params.replaceSandboxId },
            data: { sandboxId: created.sandboxId },
          })
          .catch((e: unknown) =>
            console.error(
              `recreateFromRelease: el historial de ${params.replaceSandboxId} no se pudo mudar a ${created.sandboxId}:`,
              e
            )
          );
      }
    }
    return {
      sandboxId: created.sandboxId,
      releaseId: rel.releaseId,
      exitCode: started.exitCode,
      buildOutput: started.buildOutput,
      replaced,
    };
  } catch (err) {
    // The box exists and is billed; leaving it orphaned after a failed deploy
    // would charge for nothing. Release it (soft-delete, still restorable).
    //
    // Con el ctx del usuario esto NO limpiaba: releasePermanent exige scope
    // DELETE y una key READ+WRITE lanzaba contra el catch vacío, dejando la
    // caja encendida y facturando. Es limpieza de algo que esta llamada acaba
    // de crear, no una acción del usuario.
    const cleanupCtx = { ...ctx, scopes: [...(ctx.scopes ?? []), "DELETE"] } as AuthContext;
    await releasePermanent(cleanupCtx, created.sandboxId).catch((e) => {
      console.error(
        `recreateFromRelease: no se pudo liberar ${created.sandboxId} tras un fallo; queda encendida:`,
        e?.message ?? e
      );
    });
    throw err;
  }
}

// --- launch: the whole thing in one call ------------------------------------

export interface LaunchResult {
  /**
   * Set INSTEAD of the machine when the account has no plan to bill against:
   * hosting is its own subscription, so the customer pays first and the box is
   * provisioned by the webhook. Nothing was deployed yet — launch again with
   * the resulting sandboxId once it exists.
   */
  checkoutUrl?: string;
  monthlyMxn?: number;
  sandboxId: string;
  url: string;
  releaseId: string;
  version: number;
  exitCode: number;
  buildOutput?: string;
  domain?: { domain: string; url: string; dns: unknown };
  /** Avisos que no impiden el despliegue pero el agente debe pasarle al dueño (p. ej. PHP). */
  warnings?: string[];
}

// El borde (Caddy, snippet bot_shield en sandbox-host) responde 404 a TODA ruta que termine
// en .php/.asp/.jsp y a los dotfiles: es lo que más sondean los escáneres. Una app PHP sólo
// sirve con front controller y URLs limpias (Laravel, Symfony, Slim); WordPress o PHP «de
// archivos» (/contacto.php) no. Se avisa al desplegar para que no lo descubra el cliente.
export const PHP_EDGE_WARNING =
  "Esta app parece PHP. El borde de EasyBits responde 404 a cualquier URL que termine en .php (y a /.env, /.git, wp-admin…) para cortar escáneres. Funciona con front controller y URLs limpias (Laravel, Symfony, Slim: /login, no /login.php); WordPress clásico o páginas como /contacto.php no van a responder.";

async function detectPhpApp(owner: string, sandboxId: string, appDir: string): Promise<boolean> {
  const res = await execSandboxRaw(
    owner,
    sandboxId,
    `cd ${shQuote(appDir)} 2>/dev/null && { [ -f composer.json ] || ls *.php public/*.php >/dev/null 2>&1; } && echo PHP || true`,
    15
  ).catch(() => null);
  return !!res?.stdout?.includes("PHP");
}

/**
 * Deja el token de git en el vault del dueño y devuelve su NOMBRE, para que un
 * redespliegue posterior (push-deploy) pueda volver a clonar sin que nadie
 * tenga que pasarlo otra vez. Un `$secret:NOMBRE` ya vive en el vault: sólo se
 * recuerda el nombre. Sin token (repo público) no hay nada que recordar.
 */
async function rememberRepoToken(
  ownerId: string,
  sandboxId: string,
  token: string | undefined
): Promise<string | undefined> {
  if (!token) return undefined;
  const ref = token.match(SECRET_REF_RE);
  if (ref) return ref[1];
  const name = `GIT_TOKEN_${sandboxId.replace(/[^a-zA-Z0-9]/g, "").slice(-12).toUpperCase()}`;
  await createSecret(ownerId, { name, value: token });
  return name;
}

/** Fases de launchApp, en orden. Las pinta el stepper de /dash/hosting. */
export type LaunchStep = "provision" | "boot" | "clone" | "build" | "release";

/**
 * Put an app in production in ONE call: box → code → runspec → build → start →
 * public URL → release → (optional) custom domain.
 *
 * Why this exists: doing it by hand is six chained calls, and the one an agent
 * skips is `publishRelease` — which is precisely the step that makes the
 * machine recoverable. A box that serves traffic but has no release is a box
 * that dies for good. Same reason `fly launch` is one command.
 *
 * Three sources, because not every customer starts from a repo:
 *  - `repo`: clone it (the reproducible path — like `fly launch`).
 *  - `archiveUrl`: a .tar.gz/.zip of the app, e.g. uploaded straight from the
 *    customer's laptop (what `fly deploy` does with your local directory).
 *  - `sandboxId`: the agent already wrote the app into that box; do the rest.
 * Exactly one of them.
 */
/**
 * Runspec de un launch: lo que dicen los params, luego lo que la máquina ya tiene
 * guardado, y al final los defaults. Pura para poder fijarla en tests.
 */
export function launchSpec(
  params: Partial<Runspec>,
  stored: Partial<Runspec> | null
): Runspec {
  const spec = runspecSchema.parse({
    appDir: params.appDir ?? stored?.appDir ?? "/app",
    // `npm ci` exige package-lock.json y falla en seco sin él — un cliente que
    // no commiteó el lock veía su primer deploy morir sin explicación. El
    // fallback a `npm install` cubre ese caso sin perder el determinismo
    // cuando el lock sí está.
    buildCommand: params.buildCommand ?? stored?.buildCommand ?? "(npm ci || npm install) && npm run build",
    startCommand: params.startCommand,
    unit: params.unit,
    port: params.port ?? stored?.port ?? 3000,
    dataPaths: params.dataPaths,
    prebuilt: params.prebuilt,
    env: params.env,
    secretNames: params.secretNames,
  });
  // Neither a unit nor a start command means nothing would actually serve.
  // (Si la máquina ya tiene unit o startCommand guardados, el merge los conserva.)
  if (!spec.unit && !spec.startCommand && !stored?.unit && !stored?.startCommand) spec.startCommand = "npm start";
  return spec;
}

/** Despierta una caja suspendida; si no lo está (o falla), deja que la espera decida. */
export async function wakeIfAsleep(ctx: AuthContext, sandboxId: string): Promise<void> {
  const box = await getSandbox(ctx, sandboxId).catch(() => null);
  if (box?.status !== "suspended") return;
  await resumeSandbox(ctx, sandboxId).catch((e) =>
    console.error(`[launch] no se pudo despertar ${sandboxId}:`, e instanceof Error ? e.message : e)
  );
}

export async function launchApp(
  ctx: AuthContext,
  params: {
    repo?: string;
    branch?: string;
    /**
     * Token para un repo PRIVADO. Acepta `$secret:NOMBRE`. Se usa sólo durante
     * el clone y no se guarda: ni en el runspec (que viaja en Mongo y se hornea
     * en cada tarball) ni en el `.git/config` de la caja.
     */
    repoToken?: string;
    repoUsername?: string;
    /**
     * Instalación de la GitHub App con acceso al repo. Reemplaza a `repoToken`:
     * el token se mina aquí y se recuerda la instalación, no el token.
     */
    githubInstallationId?: number;
    archiveUrl?: string;
    sandboxId?: string;
    tier?: string;
    name?: string;
    template?: string;
    appDir?: string;
    buildCommand?: string;
    startCommand?: string;
    unit?: string;
    port?: number;
    dataPaths?: string[];
    prebuilt?: boolean;
    env?: Record<string, string>;
    /** Nombres de los secretos del vault que la app necesita. */
    secretNames?: string[];
    domain?: string;
    message?: string;
    /** Avance por fases, para pintar un stepper mientras corre. */
    onStep?: (step: LaunchStep, info?: { sandboxId?: string }) => void;
  }
): Promise<LaunchResult> {
  requireScope(ctx, "WRITE");
  // `sandboxId` es el DESTINO, no una fuente. Tratarlo como tercera fuente
  // excluyente impedía lo que más falta hace: mandar un artefacto ya
  // construido a una máquina que ya existe. Sin eso, el build sólo puede
  // ocurrir DENTRO de la caja del cliente, que es lo que obliga a pagar un
  // tier grande por unos segundos de bundler al mes.
  const sources = [params.repo, params.archiveUrl].filter(Boolean);
  if (sources.length > 1) {
    const e: any = new Error("Pass at most ONE of `repo` or `archiveUrl`.");
    e.code = "LaunchSourceAmbiguous";
    throw e;
  }
  if (!sources.length && !params.sandboxId) {
    const e: any = new Error(
      "Pass a source (`repo` to clone, or `archiveUrl` with a .tar.gz/.zip of the app) and/or a `sandboxId` to deploy onto. With neither there is nothing to deploy and nowhere to put it."
    );
    e.code = "LaunchSourceMissing";
    throw e;
  }
  // Antes de comprar o esperar una caja: un URL con el token adentro se iba a
  // rechazar de todos modos, y el cliente pagaba provisionar + liberar.
  if (params.repo) assertNoInlineCredentials(params.repo);

  // Sólo se compra caja si no dieron una.
  const needsNewBox = !params.sandboxId;

  // Sobre una máquina que ya tiene runspec, lo guardado gana a los defaults: si no,
  // «Publicar» (que sólo manda sandboxId) le quitaba el `--if-present` al build y
  // reimponía el puerto 3000 a una app configurada en otro.
  const target = params.sandboxId
    ? await db.sandbox.findUnique({ where: { sandboxId: params.sandboxId }, select: { runspec: true, workBox: true, managedBy: true, status: true } })
    : null;
  assertNotExternal(target, "launch");
  // Caja de trabajo de una web app sin publicar (la paga EasyBits): publicarla es el botón
  // «Publicar» del dueño, que primero la vuelve máquina cobrada (promoteWorkBox). Sin esto
  // el agente del builder la publicaba solo y quedaba sirviendo producción gratis (16-oct).
  if (target?.workBox) {
    const e: any = new Error(
      "Esta web app todavía no está publicada: la publica su dueño con el botón «Publicar» del editor (ahí empieza a cobrarse su máquina). No la publiques tú; dile que ya puede publicarla."
    );
    e.code = "WorkBoxNotPublished";
    e.status = 402;
    throw e;
  }
  const stored = (target?.runspec as Partial<Runspec> | null) ?? null;
  const spec = launchSpec(params, stored);

  // Only a box WE created gets torn down on failure — never the caller's.
  let sandboxId = params.sandboxId!;
  let createdHere = false;
  // Una caja existente que recibe código nuevo (repo/archivo) pierde el viejo:
  // el appDir se vacía antes de clonar. Si el build nuevo falla, la app
  // quedaría sin código y el sitio se caería en el siguiente reinicio. Con
  // esto se vuelve al release que estaba sirviendo.
  let previousReleaseId: string | null = null;
  let codeReplaced = false;
  if (needsNewBox) {
    params.onStep?.("provision");
    const bought = await buyMachine(ctx, {
      tier: params.tier ?? "micro",
      // El default de build/start es npm: sin Node en la caja (ubuntu) la
      // configuración por defecto no podía funcionar nunca.
      template: (params.template as any) ?? "node",
      name: params.name,
      env: spec.env,
    });
    // No plan to bill against → the customer pays first. Hand back the link
    // instead of an upsell error; the box is born in the webhook, and the
    // caller launches again with its sandboxId.
    if (bought.checkoutUrl) {
      return {
        checkoutUrl: bought.checkoutUrl,
        monthlyMxn: bought.monthlyMxn,
        sandboxId: "",
        url: "",
        releaseId: "",
        version: 0,
        exitCode: 0,
      };
    }
    sandboxId = bought.machine!.sandboxId;
    createdHere = true;
  }

  try {
    const owner = await effectiveOwnerId(ctx, sandboxId);
    // A freshly provisioned box reports "provisioning" for a moment, and the
    // host answers 503 "sandbox not running" to anything sent meanwhile. The
    // webhook path hits this every time: the customer pays and the launch dies
    // on a race. Wait for it before touching the box.
    params.onStep?.("boot", { sandboxId });
    // Una caja dormida por inactividad no despierta sola y waitUntilRunning se rinde al
    // verla. Con la fila en "suspended" está parada por falta de pago: ésa no se despierta.
    if (!needsNewBox && target?.status !== "suspended") await wakeIfAsleep(ctx, sandboxId);
    await waitUntilRunning(ctx, sandboxId, { timeoutMs: 90_000 }).catch(() => {
      const e: any = new Error(
        `Machine ${sandboxId} did not reach "running" in time; nothing was deployed onto it.`
      );
      e.code = "MachineNotRunning";
      e.status = 503;
      throw e;
    });

    // A runspec (and therefore a release, and therefore recoverability) needs a
    // Sandbox row to live on, and only PERMANENT machines have one. Launching
    // onto an ephemeral box used to blow up deep inside setRunspec with an
    // opaque 500; say it here, and say what to do about it.
    if (params.sandboxId) {
      const row = await db.sandbox.findUnique({
        where: { sandboxId },
        select: { persistent: true, status: true, currentReleaseId: true },
      });
      if (!row) {
        const e: any = new Error(
          `${sandboxId} is not a permanent machine — it is an ephemeral sandbox, which cannot hold a runspec or a release (it self-destructs at its TTL). Promote it first with make_permanent({ sandboxId, tier }), then launch.`
        );
        e.code = "NotAPermanentMachine";
        e.status = 422;
        throw e;
      }
      if (row.status === "pending_deletion" || row.status === "destroyed") {
        const e: any = new Error(`Machine ${sandboxId} is ${row.status}. Restore it first.`);
        e.code = "MachineNotLaunchable";
        e.status = 409;
        throw e;
      }
      previousReleaseId = row.currentReleaseId ?? null;
    }

    if (params.repo || params.archiveUrl) codeReplaced = true;

    if (params.repo) {
      let repoToken = params.repoToken;
      if (params.githubInstallationId && !repoToken) {
        const path = repoPathFromUrl(params.repo);
        repoToken = await installationToken(params.githubInstallationId, {
          onlyRepo: path?.split("/")[1],
          readOnly: true,
        });
        spec.source = { repo: params.repo, branch: params.branch, installationId: params.githubInstallationId };
      } else {
        spec.source = {
          repo: params.repo,
          branch: params.branch,
          tokenRef: await rememberRepoToken(owner, sandboxId, params.repoToken),
        };
      }
      // El clone va por gitOperations: es el único sitio que sabe entregar una
      // credencial sin que acabe en `ps` ni en `.git/config`. Antes esto era un
      // `git clone` inline y un repo privado sencillamente no funcionaba.
      assertNoInlineCredentials(params.repo);
      const dest = shQuote(spec.appDir);
      const tmp = `${TMPDIR}/eb-clone-${nanoid(8)}`;
      params.onStep?.("clone", { sandboxId });
      const res = await runGit(ctx, sandboxId, {
        auth: { token: repoToken, username: params.repoUsername },
        timeoutSeconds: 300,
        pre: [
          // Se vacía el CONTENIDO, no el directorio: si appDir es un punto de
          // montaje —/app lo es en varios templates— `rm -rf` sobre él falla con
          // "Device or resource busy" y el deploy muere antes de empezar.
          `mkdir -p ${dest}`,
          `find ${dest} -mindepth 1 -maxdepth 1 ! -name 'lost+found' -exec rm -rf {} +`,
        ],
        // git clone exige un directorio 100% vacío y `lost+found` sobrevive al
        // find (es de la partición). Se clona aparte y se copia el contenido.
        args: `clone --depth 1 ${params.branch ? `-b ${shQuote(params.branch)} ` : ""}${shQuote(params.repo)} ${shQuote(tmp)}`,
        post: [
          `cp -a ${shQuote(tmp)}/. ${dest}/`,
          `rm -rf ${shQuote(tmp)}`,
          "echo CLONE_OK",
        ],
      });
      if (!(res.stdout || "").includes("CLONE_OK")) {
        throw gitFailure(res, "git clone");
      }
    }

    if (params.archiveUrl) {
      // The URL may be presigned, so it is read from a file rather than sitting
      // on a command line. Zip and tarball are both accepted because "what the
      // customer had on their laptop" is not something we get to dictate.
      const tag = nanoid(8);
      const urlFile = `${TMPDIR}/.eb-src-${tag}.url`;
      const archive = `${TMPDIR}/src-${tag}`;
      await writeFile(ctx, sandboxId, { path: urlFile, content: params.archiveUrl });
      const res = await execSandboxRaw(
        owner,
        sandboxId,
        [
          "set -e",
// Se vacía el CONTENIDO, no el directorio: si appDir es un punto de
          // montaje —/app lo es en varios templates— `rm -rf` sobre él falla con
          // "Device or resource busy" y el deploy muere antes de empezar. Es el
          // mismo patrón que usa unpackInto.
          `mkdir -p ${shQuote(spec.appDir)}`,
          `find ${shQuote(spec.appDir)} -mindepth 1 -maxdepth 1 ! -name 'lost+found' -exec rm -rf {} +`,
          `curl -fsSL -o ${shQuote(archive)} "$(cat ${shQuote(urlFile)})"`,
          `if head -c4 ${shQuote(archive)} | grep -q PK; then`,
          `  command -v unzip >/dev/null || (apt-get update -qq && apt-get install -y -qq unzip)`,
          `  unzip -q ${shQuote(archive)} -d ${shQuote(spec.appDir)}`,
          `else tar xzf ${shQuote(archive)} -C ${shQuote(spec.appDir)}; fi`,
          // A zip/tar of a folder usually nests everything one level down; flatten
          // it so appDir is the app, not a directory containing the app.
          `cd ${shQuote(spec.appDir)}`,
          `if [ "$(ls -A | wc -l)" = "1" ] && [ -d "$(ls -A)" ]; then inner="$(ls -A)"; mv "$inner"/* "$inner"/.[!.]* . 2>/dev/null || true; rmdir "$inner" 2>/dev/null || true; fi`,
          `rm -f ${shQuote(archive)} ${shQuote(urlFile)}`,
          "echo UNPACK_SRC_OK",
        ].join("\n"),
        300
      );
      if (!(res.stdout || "").includes("UNPACK_SRC_OK")) {
        await execSandboxRaw(owner, sandboxId, `rm -f ${shQuote(archive)} ${shQuote(urlFile)}`, 30).catch(
          () => {}
        );
        throw new Error(
          redact(
            `Could not unpack the app archive (exit ${res.exitCode}): ${(res.stderr || res.stdout || "").slice(-600)}`
          )
        );
      }
    }

    // Se construye con el runspec MERGEADO, no con el que se armó de los
    // params: la máquina ya puede traer campos que esta llamada no menciona
    // —secretNames, sin ir más lejos— y arrancar con el spec local los
    // perdería. Un relanzamiento sobre una caja existente dejaría la app sin
    // sus secretos aunque estuvieran cargados.
    params.onStep?.("build", { sandboxId });
    const merged = await setRunspec(ctx, sandboxId, spec);
    const started = await buildAndStart(ctx, sandboxId, owner, merged);
    if (started.exitCode !== 0) {
      const e: any = new Error(
        // Si hay salida del arranque, es la que explica el fallo: el build ya
        // pasó y su cola sólo tapa el "NO_ARRANCO" con el log de la app.
        `Build/start failed (exit ${started.exitCode}). Output: ${(started.startOutput || started.buildOutput || "").slice(-1200)}`
      );
      e.code = "LaunchBuildFailed";
      throw e;
    }

    const exposed = await exposeSandboxPort(ctx, sandboxId, spec.port!);

    // Publish AFTER it is confirmed building and serving: a release should
    // represent a state that actually worked, not whatever happened to be on
    // disk. This is the step that makes the box recoverable, so it is not
    // optional and not the caller's job to remember.
    params.onStep?.("release", { sandboxId });
    const release = await publishRelease(ctx, sandboxId, {
      message:
        params.message ??
        (params.repo ? `launch ${params.repo}` : params.archiveUrl ? "launch (upload)" : "launch"),
      // El build corrió DENTRO de la caja (Linux): el artefacto ya sirve tal
      // cual en cualquier caja del mismo template. Publicarlo con el build
      // hace que rollback y redeploy sean bajar + extraer + arrancar.
      prebuilt: !!spec.buildCommand && !spec.prebuilt,
    });

    let domain: LaunchResult["domain"];
    if (params.domain) {
      const d = await addSandboxDomain(ctx, sandboxId, params.domain, spec.port!);
      domain = { domain: d.domain, url: d.url, dns: (d as any).dns };
    }

    const isPhp = await detectPhpApp(owner, sandboxId, merged.appDir);
    return {
      sandboxId,
      url: exposed.url,
      releaseId: release.releaseId,
      version: release.version,
      exitCode: 0,
      buildOutput: started.buildOutput,
      domain,
      ...(isPhp ? { warnings: [PHP_EDGE_WARNING] } : {}),
    };
  } catch (err: any) {
    if (!createdHere && codeReplaced && previousReleaseId) {
      // El release anterior lleva su build (prebuilt): volver es bajar +
      // extraer + arrancar, sin depender del build que acaba de fallar.
      const back = await applyRelease(ctx, sandboxId, previousReleaseId).catch((e) => {
        console.error(`launchApp: no se pudo volver a ${previousReleaseId} en ${sandboxId}:`, e?.message ?? e);
        return null;
      });
      if (back && back.exitCode === 0 && err && typeof err === "object") {
        err.rolledBackTo = { releaseId: previousReleaseId, version: back.version };
        err.message = `${err.message} — the machine is back on release v${back.version}, the site keeps serving the previous version.`;
      }
    }
    // Deshacer una caja que ESTA llamada acaba de crear es limpieza interna,
    // no una acción del usuario: no puede depender de que su key tenga scope
    // DELETE. Con una key READ+WRITE, releasePermanent lanzaba, el catch se lo
    // tragaba y la máquina se quedaba encendida —y facturando— después de un
    // launch fallido, sin que nadie se enterara.
    if (createdHere) {
      const cleanupCtx = { ...ctx, scopes: [...(ctx.scopes ?? []), "DELETE"] } as AuthContext;
      await releasePermanent(cleanupCtx, sandboxId).catch((e) => {
        console.error(
          `launchApp: no se pudo liberar ${sandboxId} tras un fallo; queda encendida:`,
          e?.message ?? e
        );
      });
    }
    throw err;
  }
}
