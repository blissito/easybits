// @easybits.cloud/live-docs — documentos vivos agnósticos de la app que los usa.
//   cell/      la app Workers (un DO con SQLite) que se publica en una célula: `dist/cell/worker.js`
//   client     habla con esa app (sin base de datos)
//   service    lo que usa REST/MCP/CLI de una app, con su adaptador (dueño, plan, autor)
//   tools      las tools de agente, definidas una vez con JSON Schema
export * from "./blocks";
export { signTicket, verifyTicket, signBody, verifyBody, type Ticket, type Role } from "./ticket";
export * from "./client";
export * from "./service";
export * from "./tools";
export { effectiveRole, accessFor, isAccess, type Access } from "./access";
