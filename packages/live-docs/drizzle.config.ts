import { defineConfig } from "drizzle-kit";

// Migraciones del SQLite de la célula: `npx drizzle-kit generate` tras cambiar cell/db/schema.ts.
export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./cell/db/schema.ts",
  out: "./cell/drizzle",
});
