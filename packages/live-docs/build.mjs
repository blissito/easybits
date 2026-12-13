// Build de la app de la célula: un solo worker.js (la página del visor va embebida como texto).
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { createHash } from "node:crypto";

const here = dirname(fileURLToPath(import.meta.url));
const MAX_BYTES = 10 * 1024 * 1024; // tope de una app en Ghosty Células

// 1) El editor del navegador (TipTap + Yjs) → un solo módulo ES, que el worker sirve en /assets/client.js.
const client = await esbuild.build({
  entryPoints: [join(here, "cell/client.ts")],
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  target: "es2020",
  write: false,
  logLevel: "warning",
});
const clientJs = client.outputFiles[0].text;
const clientVersion = createHash("sha256").update(clientJs).digest("hex").slice(0, 10);
console.log(`client.js ${(clientJs.length / 1024).toFixed(1)} KB`);

const virtualClient = {
  name: "virtual-client",
  setup(b) {
    b.onResolve({ filter: /^virtual:client$/ }, () => ({ path: "client", namespace: "virtual" }));
    b.onLoad({ filter: /.*/, namespace: "virtual" }, () => ({
      contents: `export const CLIENT_JS = ${JSON.stringify(clientJs)}; export const CLIENT_VERSION = ${JSON.stringify(clientVersion)};`,
      loader: "js",
    }));
  },
};

// 2) El worker de la célula, con el editor embebido como texto.
await esbuild.build({
  plugins: [virtualClient],
  entryPoints: [join(here, "cell/worker.ts")],
  outfile: join(here, "dist/cell/worker.js"),
  bundle: true,
  minify: true,
  format: "esm",
  platform: "browser",
  conditions: ["workerd", "worker", "browser"],
  target: "es2022",
  external: ["cloudflare:*", "node:*"],
  // Migraciones de Drizzle (cell/drizzle/*.sql) van dentro del bundle como texto.
  loader: { ".sql": "text", ".webp": "binary" },
  logLevel: "warning",
});

const size = statSync(join(here, "dist/cell/worker.js")).size;
console.log(`worker.js ${(size / 1024).toFixed(1)} KB`);
if (size > MAX_BYTES) {
  console.error("pasa del tope de 10 MB de una app en Ghosty Células");
  process.exit(1);
}
