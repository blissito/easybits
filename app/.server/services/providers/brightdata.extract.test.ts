import { describe, expect, it } from "vitest";
import { extractRunningHint, parseExtractProgress } from "./brightdata";

// Respuesta real de GET /datasets/v3/progress/sd_mx40q47qt3kduiu3d (google_maps discover, 30-nov-2026).
const READY = {
  status: "ready",
  snapshot_id: "sd_mx40q47qt3kduiu3d",
  dataset_id: "gd_m8ebnr0q2qlklc02fz",
  records: 28,
  errors: 0,
  collection_duration: 306099,
  avg_duration_per_input: 102033,
};

describe("parseExtractProgress", () => {
  it("un snapshot listo de google_maps sale ready con sus registros", () => {
    expect(parseExtractProgress(READY)).toEqual({ state: "ready", records: 28 });
  });

  it("starting/running siguen corriendo; failed es error", () => {
    expect(parseExtractProgress({ status: "starting", snapshot_id: "x" }).state).toBe("running");
    expect(parseExtractProgress({ status: "running", snapshot_id: "x" }).state).toBe("running");
    expect(parseExtractProgress({ status: "failed", snapshot_id: "x" }).state).toBe("failed");
    expect(parseExtractProgress(null).state).toBe("running");
  });
});

describe("extractRunningHint", () => {
  it("google_maps avisa que tarda minutos, para que el agente no se rinda", () => {
    const hint = extractRunningHint("google_maps", 90);
    expect(hint).toContain("90 s");
    expect(hint).toContain("3-8 min");
  });

  it("una fuente por URL promete menos", () => {
    expect(extractRunningHint("instagram_profiles", 20)).toContain("30 s a 3 min");
  });
});
