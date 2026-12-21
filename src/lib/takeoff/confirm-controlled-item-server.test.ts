import { afterEach, expect, it, vi } from "vitest";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { confirmControlledItem } from "./confirm-controlled-item-server";
import { CONTROL_HOLD } from "./control-hold";
import { normalizeTakeoffItemRow } from "./job-read-server";
import { authenticatedContext, createSupabaseFake, filterValue, M3_JOB_ID, M3_USER_ID,
  takeoffItemRow, takeoffJobRow } from "./metre-m3.test-utils";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));

const evaluation = "2026-01-01T10:00:00.000Z";
const overlap = { rule: "zone_overlap", status: "fail", code: "ZONE_OVERLAP_DUPLICATE",
  version: 101, acceptable: true, reason: "Tronçon aussi compté sur le plan voisin." };

function scenario(change: Record<string, unknown> = {}, conflictAt?: number) {
  const item = normalizeTakeoffItemRow(takeoffItemRow({
    is_excluded: true, exclusion_reason: CONTROL_HOLD, metadata: { interrupted_control: "Repère caché" },
  }));
  const writes: { p_fields: Record<string, unknown>; p_expected_updated_at: string }[] = [];
  let row: Record<string, unknown> = item;
  const fake = createSupabaseFake({
    tables: {
      takeoff_jobs: () => ({ data: takeoffJobRow({ status: "completed", level: "C" }), error: null }),
      takeoff_items: query => ({ data: filterValue(query, "id") ? row : [], error: null }),
    },
    rpc: {
      takeoff_rule_version_has_inputs: () => ({ data: false, error: null }),
      update_takeoff_item_for_review: args => {
        const request = args as typeof writes[number];
        writes.push(request);
        if (conflictAt === writes.length || request.p_expected_updated_at !== row.updated_at) return { data: [], error: null };
        const saved = { ...row, ...request.p_fields };
        row = { ...saved, rules_evaluated_at: evaluation, ...change };
        return { data: [saved], error: null };
      },
    },
  });
  vi.mocked(getAuthenticatedContext).mockResolvedValue(authenticatedContext(fake) as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  return { writes, submit: () => confirmControlledItem({ userId: M3_USER_ID, item, jobId: M3_JOB_ID,
    answer: { quantity: 13, category: "documented_calculation", note: "Retour de 50 cm inclus." } }) };
}

afterEach(() => vi.clearAllMocks());

it("enchaîne la saisie et la validation du même ouvrage avec les deux révisions attendues", async () => {
  const { submit, writes } = scenario();
  expect(await submit()).toMatchObject({ status: "validated" });
  expect(writes).toHaveLength(2);
  expect(writes[0].p_fields).not.toHaveProperty("is_verified");
  expect(writes[1]).toMatchObject({ p_expected_updated_at: writes[0].p_fields.updated_at,
    p_expected_rules_evaluated_at: evaluation, p_fields: { is_verified: true, verified_by: M3_USER_ID } });
  expect(writes[1].p_fields).not.toHaveProperty("quantity");
});

it.each([{ rule_results: [overlap] }, { rules_stale: true }, { updated_at: "2026-01-03T00:01:02Z" }])(
  "ne signe pas après un changement non présenté ou un recalcul incomplet (%j)", async change => {
    const { submit, writes } = scenario(change);
    expect(await submit()).toMatchObject({ status: "review" });
    expect(writes).toHaveLength(1);
  });

it("ne rejoue pas la saisie quand les règles ont changé sous verrou", async () => {
  const { submit, writes } = scenario({}, 2);
  expect(await submit()).toMatchObject({ status: "review" });
  expect(writes).toHaveLength(2);
});

it("refuse une révision déjà traitée dès la première écriture", async () => {
  const { submit, writes } = scenario({}, 1);
  await expect(submit()).rejects.toThrow("Enregistrement refusé");
  expect(writes).toHaveLength(1);
});
