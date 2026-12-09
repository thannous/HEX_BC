import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { loadTakeoffVerticalRegister, saveTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";

const TENANT = "c7b30000-0000-4000-8000-000000000010";
const PROJECT = "c7b30000-0000-4000-8000-000000000020";
const MEMBER = "c7b30000-0000-4000-8000-000000000001";
const LEVEL = "c7b30000-0000-4000-8000-000000000040";
const stored = { revision: 2, stack_revision: 1, levels: [], shafts: [], verticals: [] };

function session(answer: { data: unknown; error: { code?: string; message: string } | null }) {
  const rpc = vi.fn(async () => answer);
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: { rpc }, tenantId: TENANT, userId: MEMBER } as never);
  return rpc;
}

const run = { id: null, bottom_level_id: LEVEL, top_level_id: null, crosses_top_slab: true, typed_height_m: 2.8, extra_length_m: 0.35,
  extra_note: null, material: "PVC", diameter: "100" };
const save = (overrides: Record<string, unknown> = {}) => ({ projectId: PROJECT, expectedRevision: 2, expectedStackRevision: 1,
  shafts: [{ id: null, number: 1, label: null }], verticals: [{ id: null, nature: "EU", number: "1", shaft: 1, note: null, runs: [run] }], ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined as never);
});

describe("loadTakeoffVerticalRegister", () => {
  it("reads the rubric in one call under the session, after the affaire check, and says whether the member may save", async () => {
    const rpc = session({ data: stored, error: null });
    vi.mocked(assertPreparationProjectAccess).mockImplementation(async (_context, _project, write) => {
      if (write) throw new Error("read only");
    });
    await expect(loadTakeoffVerticalRegister({ projectId: PROJECT })).resolves.toEqual({ ...stored, can_write: false });
    expect(rpc).toHaveBeenCalledWith("read_takeoff_vertical_register", { p_project_id: PROJECT });
    expect(vi.mocked(assertPreparationProjectAccess).mock.calls.map((call) => call[2])).toEqual([undefined, true]);
  });

  it("reads nothing for an affaire the member cannot see", async () => {
    const rpc = session({ data: stored, error: null });
    vi.mocked(assertPreparationProjectAccess).mockRejectedValue(new Error("Projet cible introuvable ou non autorise."));
    await expect(loadTakeoffVerticalRegister({ projectId: PROJECT })).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("saveTakeoffVerticalRegister", () => {
  it("sends the payload as is to the writer under the session", async () => {
    const rpc = session({ data: stored, error: null });
    await expect(saveTakeoffVerticalRegister(save())).resolves.toEqual(stored);
    expect(rpc).toHaveBeenCalledWith("save_takeoff_vertical_register", { p_project_id: PROJECT, p_expected_revision: 2, p_expected_stack_revision: 1,
      p_shafts: save().shafts, p_verticals: save().verticals });
    expect(assertPreparationProjectAccess).toHaveBeenCalledWith(expect.anything(), PROJECT, true);
  });

  it.each([
    ["an unknown key", { tenantId: TENANT }],
    ["a nature in lower case", { verticals: [{ id: null, nature: "eu", number: "1", shaft: null, note: null, runs: [] }] }],
    ["a label not trimmed", { shafts: [{ id: null, number: 1, label: " Noyau " }] }],
    ["three decimals", { verticals: [{ id: null, nature: "EU", number: "1", shaft: null, note: null, runs: [{ ...run, extra_length_m: 0.355 }] }] }],
    ["a height of zero", { verticals: [{ id: null, nature: "EU", number: "1", shaft: null, note: null, runs: [{ ...run, typed_height_m: 0 }] }] }],
    ["a removed flag set to false", { verticals: [{ id: null, nature: "EU", number: "1", shaft: null, note: null, runs: [{ ...run, top_removed: false }] }] }],
    ["13 tronçons", { verticals: [{ id: null, nature: "EU", number: "1", shaft: null, note: null, runs: Array(13).fill(run) }] }],
    ["1,201 tronçons", { verticals: Array.from({ length: 101 }, (_, index) => ({ id: null, nature: "EU", number: String(index + 1), shaft: null, note: null,
      runs: Array(index ? 12 : 1).fill(run) })) }],
  ])("refuses %s before any call", async (_name, overrides) => {
    const rpc = session({ data: stored, error: null });
    await expect(saveTakeoffVerticalRegister(save(overrides))).rejects.toMatchObject({ status: 422, code: "VALIDATION_ERROR" });
    expect(rpc).not.toHaveBeenCalled();
    expect(getAuthenticatedContext).not.toHaveBeenCalled();
  });

  it("accepts 1,200 tronçons", async () => {
    session({ data: stored, error: null });
    const verticals = Array.from({ length: 100 }, (_, index) => ({ id: null, nature: "EU", number: String(index + 1), shaft: null, note: null,
      runs: Array(12).fill(run) }));
    await expect(saveTakeoffVerticalRegister(save({ verticals }))).resolves.toEqual(stored);
  });

  it.each([
    ["TAKEOFF_VERTICAL_REGISTER_CONFLICT", 409, "CONFLICT", /rechargez la rubrique/],
    ["TAKEOFF_VERTICAL_REGISTER_FORBIDDEN", 403, "FORBIDDEN", /Seuls les chiffreurs/],
    ["TAKEOFF_VERTICAL_REGISTER_NOT_FOUND", 404, "NOT_FOUND", /Affaire introuvable/],
    ["TAKEOFF_VERTICAL_REGISTER_INVALID", 422, "VALIDATION_ERROR", /vérifiez les noms/],
  ])("names the writer's refusal %s", async (code, status, apiCode, message) => {
    session({ data: null, error: { code: "P0001", message: code } });
    await expect(saveTakeoffVerticalRegister(save())).rejects.toMatchObject({ status, code: apiCode, message: expect.stringMatching(message) });
  });
});
