import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/takeoff/manual-poste-server", () => ({ reusePosteOnPlan: vi.fn(), createManualPosteOnPlan: vi.fn(), readManualPosteAllowed: vi.fn() }));

import { POST as reuse } from "./[itemId]/route";
import { GET, POST } from "@/app/api/affaires/[projectId]/takeoff/manual-postes/route";
import { conflict } from "@/lib/http/api-error";
import { createManualPosteOnPlan, reusePosteOnPlan, readManualPosteAllowed } from "@/lib/takeoff/manual-poste-server";

// « Nouveau poste » from the plan: the route reads its body against the contract, hands it to the server and answers its
// receipt or its refusal in French. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const body = { intent_key: "e0000000-0000-4000-8000-000000000001", job_id: "f0000000-0000-4000-8000-000000000001",
  label: "Siphon de sol", unit: "u" };
const call = (payload: unknown, project = PROJECT) => POST(new Request("http://localhost/api", { method: "POST",
  headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }), { params: Promise.resolve({ projectId: project }) });

beforeEach(() => vi.clearAllMocks());

describe("POST /api/affaires/{projectId}/takeoff/manual-postes", () => {
  it("creates the poste and answers its receipt", async () => {
    const receipt = { item_id: "a0000000-0000-4000-8000-000000000001", answer_id: "c0000000-0000-4000-8000-000000000001",
      list_revision: 5, replayed: false };
    vi.mocked(createManualPosteOnPlan).mockResolvedValue(receipt);
    const response = await call({ ...body, section_of_item_id: null });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: receipt });
    expect(createManualPosteOnPlan).toHaveBeenCalledWith(PROJECT, { ...body, section_of_item_id: null, measurement_basis: null,
      qualifiers: {} });
  });

  it("refuses an empty designation or a unit neither counted nor measured, in French, before the server", async () => {
    const empty = await call({ ...body, label: "  " });
    expect(empty.status).toBe(422);
    expect((await empty.json()).error.message).toBe("Désignation obligatoire.");
    const lump = await call({ ...body, unit: "Ft" });
    expect(lump.status).toBe(422);
    expect((await lump.json()).error.message).toBe("Choisissez une unité comptée à la pièce, ou mesurée en mètres ou en m².");
    expect(createManualPosteOnPlan).not.toHaveBeenCalled();
  });

  it("refuses a field the contract does not know: the client never names the member or the tenant", async () => {
    const response = await call({ ...body, actor: "22222222-2222-4222-8222-222222222222" });
    expect(response.status).toBe(422);
    expect(createManualPosteOnPlan).not.toHaveBeenCalled();
  });

  it("answers the server's refusal as it said it", async () => {
    vi.mocked(createManualPosteOnPlan).mockRejectedValue(conflict("Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus.",
      undefined, "TAKEOFF_MANUAL_POSTE_PLAN_SENT"));
    const response = await call(body);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatchObject({ code: "TAKEOFF_MANUAL_POSTE_PLAN_SENT",
      message: "Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus." });
  });

  it("answers 404 for an affaire identifier that is not one", async () => {
    expect((await call(body, "pas-un-identifiant")).status).toBe(404);
  });

  it("tells whether the analysis named takes a poste pointed on it, and refuses an analysis that is not one", async () => {
    vi.mocked(readManualPosteAllowed).mockResolvedValue(true);
    const job = "f0000000-0000-4000-8000-000000000001";
    const response = await GET(new Request(`http://localhost/api?analyse=${job}`), { params: Promise.resolve({ projectId: PROJECT }) });
    expect(await response.json()).toEqual({ ok: true, data: { allowed: true } });
    expect(readManualPosteAllowed).toHaveBeenCalledWith(PROJECT, job);
    expect((await GET(new Request("http://localhost/api?analyse=x"), { params: Promise.resolve({ projectId: PROJECT }) })).status).toBe(422);
  });
});

describe("POST /api/affaires/{projectId}/takeoff/manual-postes/{itemId}", () => {
  const itemId = "a0000000-0000-4000-8000-000000000001";
  const request = { job_id: body.job_id, expected_revision: 4 };
  const submit = (data: unknown) => reuse(new Request("http://localhost/api", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  }), { params: Promise.resolve({ projectId: PROJECT, itemId }) });

  it("uses the chosen poste without adding one", async () => {
    const receipt = { item_id: itemId, answer_id: "c0000000-0000-4000-8000-000000000001", list_revision: 4, replayed: true };
    vi.mocked(reusePosteOnPlan).mockResolvedValue(receipt);
    expect(await (await submit(request)).json()).toEqual({ ok: true, data: receipt });
    expect(reusePosteOnPlan).toHaveBeenCalledWith(PROJECT, itemId, request);
    expect(createManualPosteOnPlan).not.toHaveBeenCalled();
  });

  it("refuses to take a quantity or a designation while attaching", async () => {
    expect((await submit({ ...request, quantity: 3, label: "Autre" })).status).toBe(422);
    expect(reusePosteOnPlan).not.toHaveBeenCalled();
  });
});
