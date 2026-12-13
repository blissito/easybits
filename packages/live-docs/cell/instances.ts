// Instancias del DO de la app. En Ghosty Células `env.<binding>` es un namespace de Durable Objects:
// cada nombre es una instancia con su propio SQLite. El nombre "" es la instancia default.

export type Stub = { fetch(request: Request): Promise<Response> };
export type Namespace = { getByName?(name: string): Stub; get(id: unknown): Stub; idFromName(name: string): unknown };
export type HasState = { STATE?: Namespace; LOCAL_STATE?: Namespace };

/** Una instancia por nombre (getByName en la célula; get(idFromName) donde no exista). */
export function instance(env: HasState, name: string): Stub {
  const ns = env.STATE ?? env.LOCAL_STATE;
  if (!ns) throw new Error("falta el binding del Durable Object (STATE)");
  return ns.getByName ? ns.getByName(name) : ns.get(ns.idFromName(name));
}

/** Cada documento vive en su instancia: su SQLite, sus sockets y su alarma. */
export const docInstance = (env: HasState, id: string) => instance(env, `doc:${id}`);

/** La instancia default hace de reloj para las instancias que no pueden poner alarmas propias. */
export const clockInstance = (env: HasState) => instance(env, "");
