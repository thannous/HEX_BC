import { beforeEach, expect, it, vi } from "vitest";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { assertPreparationProjectAccess } from "../preparation-repository";
import { readReperage, proposeCalage } from "./server";
import type { Reperage } from "./model";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("../preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));

const page = { source_kind: "plan_file" as const, source_id: "s1", content_hash: "a".repeat(64), page: 1 };
const reference = { ...page, source_id: "s0" };
const body = { page, reference, support: { id: "appui", revision: 2 }, expect: null, building: "", stack_revision: 1 };
const base = (): Reperage => ({
  can_write: true,
  stack_revision: 1,
  register_revision: 0,
  marks: [],
  verticals: [],
  resets: {},
  levels: [
    {
      id: "l",
      level: "RDC",
      building: "",
      rank: 0,
      plans: [page, reference].map((p) => ({ ...p, document_name: "Fictif", file_id: p.source_id, zone: null })),
    },
  ],
  calages: [
    {
      ...reference,
      ...body.support,
      building: "",
      role: "reference",
      method: "reference",
      status: "validated",
      linked: true,
      review: false,
      page_height_pt: 100,
      page_width_pt: 200,
      a: 1,
      b: 0,
      tx: 0,
      ty: 0,
      frame_denominator: null,
      evidence: {},
    },
  ],
});
const rpc = vi.fn(),
  from = vi.fn();
const answer = (data: unknown, error: unknown = null) =>
  Object.assign(Promise.resolve({ data, error }), { abortSignal: () => Promise.resolve({ data, error }) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    tenantId: "société",
    userId: "membre",
    supabase: { from, rpc },
  } as never);
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined);
});
it("rend le schéma manquant explicitement indisponible", async () => {
  rpc.mockReturnValue(answer(null, { code: "PGRST202" }));
  expect(await readReperage("affaire")).toBeNull();
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toMatchObject({ status: 503 });
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
it("exige le droit d’écriture avant de lire les feuilles", async () => {
  vi.mocked(assertPreparationProjectAccess).mockRejectedValue(Error("Accès refusé"));
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toThrow("Accès refusé");
  expect(assertPreparationProjectAccess).toHaveBeenCalledWith(
    expect.objectContaining({ tenantId: "société" }),
    "affaire",
    true,
  );
  expect(rpc).not.toHaveBeenCalled();
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
it("n’ouvre les sources qu’après vérification du bâtiment, des deux identités et de l’appui vu", async () => {
  const data = base();
  rpc.mockReturnValue(answer(data));
  for (const [request, status] of [
    [{ ...body, building: "Annexe" }, 404],
    [{ ...body, page: reference }, 422],
    [{ ...body, support: { ...body.support, revision: 1 } }, 409],
  ] as const) {
    await expect(proposeCalage("affaire", request, new AbortController().signal)).rejects.toMatchObject({ status });
  }
  data.calages[0].status = "presumed";
  await expect(proposeCalage("affaire", body, new AbortController().signal)).rejects.toMatchObject({ status: 409 });
  expect(from).not.toHaveBeenCalled();
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
