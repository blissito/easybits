import { describe, it, expect, vi, beforeEach } from "vitest";

// Una máquina dormida por inactividad hacía fallar el deploy con MachineNotRunning
// y quedaba marcada "lost" para siempre (Acali, 21-dic-2026).
let row: any;
const mockDb = {
  sandbox: {
    findUnique: vi.fn(async () => row),
    update: vi.fn(async ({ data }: any) => (row = { ...row, ...data })),
  },
  agent: { findFirst: vi.fn(async () => null) },
};
vi.mock("~/.server/db", () => ({ db: mockDb }));

let host: any;
const getSandbox = vi.fn(async () => host);
const resumeSandbox = vi.fn(async () => (host = { ...host, status: "running" }));
// Corta el launch justo después de la espera: lo demás no se prueba aquí.
const waitUntilRunning = vi.fn(async () => {
  if (host.status !== "running") throw new Error("is suspended");
  throw Object.assign(new Error("not running"), { reached: true });
});
vi.mock("~/.server/core/sandboxOperations", async (orig) => ({
  ...(await orig<any>()),
  getSandbox,
  resumeSandbox,
  waitUntilRunning,
}));

const { launchApp } = await import("~/.server/core/releaseOperations");
const { getPermanent, sandboxToStatus } = await import("~/.server/core/machineOperations");
const ctx = { user: { id: "owner1" }, scopes: ["READ", "WRITE"] } as any;

beforeEach(() => {
  vi.clearAllMocks();
  row = { sandboxId: "sb_x", ownerId: "owner1", status: "lost", sleep: false, tier: "nano", persistent: true, diskAddonsGB: 0, createdAt: new Date() };
  host = { sandboxId: "sb_x", ownerId: "owner1", status: "suspended", suspendOnIdle: true, metadata: {} };
});

describe("launch sobre una máquina dormida", () => {
  it("la despierta antes de esperar", async () => {
    await launchApp(ctx, { sandboxId: "sb_x" } as any).catch(() => undefined);
    expect(resumeSandbox).toHaveBeenCalledTimes(1);
    expect(resumeSandbox.mock.invocationCallOrder[0]).toBeLessThan(waitUntilRunning.mock.invocationCallOrder[0]);
  });
  it("no despierta una suspendida por falta de pago", async () => {
    row.status = "suspended";
    await expect(launchApp(ctx, { sandboxId: "sb_x" } as any)).rejects.toMatchObject({ code: "MachineNotRunning" });
    expect(resumeSandbox).not.toHaveBeenCalled();
  });
  it("no toca una que ya corre", async () => {
    host.status = "running";
    await launchApp(ctx, { sandboxId: "sb_x" } as any).catch(() => undefined);
    expect(resumeSandbox).not.toHaveBeenCalled();
  });
});

describe("estado de la máquina", () => {
  it("dormida por el host cuenta como running aunque la fila diga sleep:false", async () => {
    expect(sandboxToStatus(host, false)).toBe("running");
    expect(sandboxToStatus({ ...host, suspendOnIdle: false }, false)).toBe("lost");
  });
  it("una fila en lost se corrige sola", async () => {
    expect((await getPermanent(ctx, "sb_x")).status).toBe("running");
    expect(row.status).toBe("running");
  });
  it("la suspendida por falta de pago se queda suspendida", async () => {
    row.status = "suspended";
    expect((await getPermanent(ctx, "sb_x")).status).toBe("suspended");
  });
});
