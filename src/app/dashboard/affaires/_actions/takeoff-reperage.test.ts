import { beforeEach, expect, it, vi } from "vitest";
import type { RiserHeights } from "@/lib/takeoff/reperage/model";
import { confirmDetectedVerticals } from "./takeoff-reperage";

const server = vi.hoisted(() => ({ rpc: vi.fn(), load: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: async () => ({ supabase: { rpc: server.rpc } }) }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/reperage/server", () => ({ writeError: (error: Error) => error }));
vi.mock("@/lib/takeoff/vertical-register-server", () => ({ loadTakeoffVerticalRegister: server.load }));

const uuid = (n: number) => "8ef0c521-7aca-4bf8-94b6-ae6d53634da" + n;
const project = uuid(0), [ground, storey] = [uuid(1), uuid(2)];
const riser: RiserHeights = {
  nature: "EU", number: "1", material: null, diameter: "DN 100",
  runs: [{ bottom: ground, top: storey, typed_height_m: 3.5 }],
};
const level = (id: string, rank: number) =>
  ({ id, rank, building: "", level: "R+" + rank, altitude_m: null, altitude_nature: "unknown", altitude_datum: null });
const own = { id: uuid(5), position: 0, bottom_level_id: storey, bottom_level_label: "R+1", top_level_id: null, top_level_label: null, crosses_top_slab: false,
  typed_height_m: 2.6, extra_length_m: 0, extra_note: "réservation", material: "PVC", diameter: "DN 125" };
const rubric = {
  revision: 4, stack_revision: 2, levels: [level(ground, 0), level(storey, 1)], shafts: [],
  verticals: [{ id: uuid(4), nature: "EU", number: "2", shaft_id: null, rank: 0, note: "vu", set_by: "", set_at: "", runs: [own] }],
};
const marked = { register_revision: 4, stack_revision: 2, verticals: [{ nature: "EU", number: "1" }] };
beforeEach(() => {
  vi.resetAllMocks();
  server.rpc.mockResolvedValue({ error: null });
  server.load.mockResolvedValue(rubric);
});

it("écrit en une fois les repères et toute la rubrique, ses tronçons saisis inchangés et ceux de la colonne ajoutés", async () => {
  expect(await confirmDetectedVerticals(project, marked, [riser])).toMatchObject({ ok: true });
  expect(server.rpc).toHaveBeenCalledExactlyOnceWith("confirm_takeoff_risers", {
    p_project_id: project, p_ops: marked, p_shafts: [],
    p_verticals: [
      { id: uuid(4), nature: "EU", number: "2", shaft: null, note: "vu", runs: [{ id: own.id, bottom_level_id: storey, top_level_id: null, crosses_top_slab: false,
        typed_height_m: 2.6, extra_length_m: 0, extra_note: "réservation", material: "PVC", diameter: "DN 125" }] },
      { id: null, nature: "EU", number: "1", shaft: null, note: null, runs: [{ id: null, bottom_level_id: ground, top_level_id: storey, crosses_top_slab: true,
        typed_height_m: 3.5, extra_length_m: 0, extra_note: "3,50 m par niveau, par défaut", material: null, diameter: "DN 100" }] },
    ],
  });
});

it("ne touche pas aux tronçons quand il n’y a que des repères à poser", async () => {
  expect(await confirmDetectedVerticals(project, marked)).toMatchObject({ ok: true });
  expect(server.rpc).toHaveBeenCalledExactlyOnceWith("confirm_takeoff_detected_verticals", { p_project_id: project, p_ops: marked });
  expect(server.load).not.toHaveBeenCalled();
});

it("propose de confirmer en plusieurs fois quand la base coupe l’écriture trop longue", async () => {
  server.rpc.mockResolvedValue({ error: { code: "57014", message: "canceling statement due to statement timeout" } });
  expect(await confirmDetectedVerticals(project, marked, [riser])).toMatchObject({ ok: false, error: { message: "Trop de colonnes à la fois : rien n’est écrit. Ajoutez-les en plusieurs fois." } });
});

it("échoue en entier, sans second essai, quand l’écriture est refusée", async () => {
  server.rpc.mockResolvedValue({ error: { message: "REPERAGE_ROUTE", details: "EU.1" } });
  expect(await confirmDetectedVerticals(project, marked, [riser])).toMatchObject({ ok: false, error: { message: expect.stringMatching(/^EU\.1 · /u) } });
  expect(server.rpc).toHaveBeenCalledOnce();
});
