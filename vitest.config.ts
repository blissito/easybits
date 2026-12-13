import { defineConfig, configDefaults } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  test: {
    environment: "node",
    globals: true,
    setupFiles: ["./test/setup.ts"],
    // Los *.spec.ts son tests de Playwright (corren con `npm run e2e`),
    // no de vitest. Excluirlos para no fallar el unit suite.
    // Los paquetes con deps propias (eve-world) se prueban en su carpeta; la raíz no las instala.
    // La CLI usa node:test (`npm test` en cli/), no vitest.
    exclude: [...configDefaults.exclude, "**/*.spec.ts", "packages/eve-world/**", "cli/**", "packages/live-docs/**", ".claude/**"],
  },
});
