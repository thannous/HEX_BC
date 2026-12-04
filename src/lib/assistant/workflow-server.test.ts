import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => {
  const current = vi.fn();
  return { getAuthenticatedContext: current, getAuthenticatedTenantContext: current };
});

import { persistAssistantMaterialDraft, prepareAssistantMaterialCorrection, prepareAssistantMaterialDraft } from "@/lib/assistant/workflow-server";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

const TENANT = "5b2e0000-0000-4000-8000-000000000001";
const USER = "5b2e0000-0000-4000-8000-000000000002";
const AFFAIRE = "5b2e0000-0000-4000-8000-000000000003";
const TECHNICIAN = "5b2e0000-0000-4000-8000-000000000004";
const REQUEST = "5b2e0000-0000-4000-8000-000000000005";
const owner = { userId: USER, tenantId: TENANT };
const lines = [
  { productType: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" },
  { productType: "Vanne à sphère", quantity: 8, unit: "u", dimension: "DN 50" },
  { productType: "Tube cuivre", quantity: 30.5, unit: "m", dimension: null },
];

/** The affaire's owner, writing through a real client over in-memory tables; the save answers its identifier. */
function setup() {
  const api = createInMemoryRestApi(
    {
      estimate_projects: [{ id: AFFAIRE, tenant_id: TENANT, user_id: USER, name: "Affaire fictive", is_archived: false }],
      material_request_technicians: [],
    },
    { "rpc/save_assistant_material_request": () => Response.json(REQUEST) },
  );
  vi.mocked(getAuthenticatedTenantContext).mockResolvedValue({ ...owner, tenantRole: "engineer", supabase: api.client } as never);
  return api.requests;
}

const saveCall = (requests: ReturnType<typeof setup>) => requests.filter(({ table }) => table.startsWith("rpc/"));

beforeEach(() => vi.clearAllMocks());

it("saves the request and its lines, in order, with its urgency, technician and date, in one call", async () => {
  const requests = setup();
  const saved = await persistAssistantMaterialDraft(owner, {
    id: REQUEST, projectId: AFFAIRE, technicianId: TECHNICIAN, neededOn: "2026-12-03", urgent: true, lines,
  });
  expect(saved).toBe(REQUEST);
  expect(saveCall(requests).map(({ table, method, body }) => ({ table, method, body }))).toEqual([{
    table: "rpc/save_assistant_material_request", method: "POST", body: {
      p_id: REQUEST, p_project_id: AFFAIRE, p_technician_id: TECHNICIAN, p_needed_on: "2026-12-03", p_is_urgent: true,
      p_lines: [
        { product_type: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" },
        { product_type: "Vanne à sphère", quantity: 8, unit: "u", dimension: "DN 50" },
        { product_type: "Tube cuivre", quantity: 30.5, unit: "m", dimension: null },
      ],
    },
  }]);
});

it("sends neither a technician nor a date the member left empty, and a request that is not urgent", async () => {
  const requests = setup();
  await persistAssistantMaterialDraft(owner, {
    id: REQUEST, projectId: AFFAIRE, technicianId: null, neededOn: null, urgent: false, lines: [lines[0]],
  });
  expect(saveCall(requests).map(({ body }) => body)).toEqual([{
    p_id: REQUEST, p_project_id: AFFAIRE, p_is_urgent: false,
    p_lines: [{ product_type: "Coude cuivre", quantity: 12, unit: "u", dimension: "42" }],
  }]);
});

// TI-744, follow-up: one number said vouches for one value across the whole answer, not line by line.
it("leaves to check the quantities of a dictation that two lines read from one number", async () => {
  setup();
  const prepared = await prepareAssistantMaterialDraft(owner, AFFAIRE, {
    intention: "nouvelle_demande", lines: [{ productType: "Coude cuivre", quantity: 3 }, { productType: "Vanne à sphère", quantity: 3 }],
  }, "3 coudes et des vannes");
  expect("draft" in prepared && prepared.draft.lines.map(({ check }) => check)).toEqual([
    { quantity: "not_found", dimension: "none" }, { quantity: "not_found", dimension: "none" },
  ]);
});

it.each([
  ["Ajoute 4 tés, et les vannes aussi.", "not_found"],
  ["Ajoute 4 tés, et 4 vannes.", "found"],
] as const)("checks the line a correction adds and the quantity it changes together: « %s »", async (request, check) => {
  setup();
  const view = { id: REQUEST, lines: [{ id: 1, productType: "Coude cuivre" }, { id: 2, productType: "Vanne à sphère" }] };
  const prepared = await prepareAssistantMaterialCorrection(owner, AFFAIRE, view, {
    operations: [{ action: "ajouter", productType: "Té cuivre", quantity: 4 }, { action: "modifier", rang: 2, quantity: 4 }],
  }, request);
  expect("correction" in prepared && prepared.correction.operations).toEqual([
    { type: "add", line: { productType: "Té cuivre", quantity: 4, unit: null, dimension: null, check: { quantity: check, dimension: "none" } } },
    { type: "modify", lineId: 2, quantity: { value: 4, check } },
  ]);
});
