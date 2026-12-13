// Tipos del archivo que genera drizzle-kit (migrations.js); este .d.ts no lo toca `drizzle-kit generate`.
declare const migrations: {
  journal: { entries: { idx: number; when: number; tag: string; breakpoints: boolean }[] };
  migrations: Record<string, string>;
};
export default migrations;
