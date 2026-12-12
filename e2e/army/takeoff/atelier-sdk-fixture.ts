import { randomUUID } from "node:crypto";

import { querySql } from "../local/calculation-gate-support";
import type { DedicatedOwner } from "../local/dedicated-owner";
import { pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";
import { acceptOnPlan, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";

export const SDK_UNRESOLVED = "Conduite EF · écart 5 %";
export const SDK_BOUNDARY = "Conduite ECS · écart 1 %";
export const SDK_RESOLVED = "Collecteur EU · écart résolu 5 %";
export const SDK_LOT = "Plomberie";

export async function reviseAtelierSdk(projectId: string, resolvedItemId: string) {
  const revision = randomUUID();
  await querySql(`begin;
    insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
    select '${revision}', tenant_id, project_id, revision + 1, 'proposal', sources, item_count,
      encode(sha256('${revision}'::bytea), 'hex'), gesture_sha256, gen_random_uuid(), created_by
    from public.takeoff_list_revisions where project_id = '${projectId}' order by revision desc limit 1;
    insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit,
      measurement_basis, qualifiers, sections, synonyms, origin_kind, origin, reference_quantity)
    select '${revision}', tenant_id, project_id, item_id, position, source_key, label, expected_unit, measurement_basis,
      qualifiers, sections, synonyms, origin_kind, origin, case when item_id = '${resolvedItemId}' then 100 else reference_quantity end
    from public.takeoff_list_revision_entries where revision_id = (select id from public.takeoff_list_revisions
      where project_id = '${projectId}' order by revision desc offset 1 limit 1);
    commit;`);
}

export async function seedAtelierSdk(owner: DedicatedOwner, name: string, options: { unreadablePlan?: boolean } = {}) {
  const sheet = await pipeFixture();
  const labels = [SDK_BOUNDARY, SDK_UNRESOLVED, SDK_RESOLVED];
  await querySql(`update public.profiles set full_name = 'Témoin Atelier' where id = '${owner.userId}';
    update public.feature_flags set enabled = true where tenant_id = '${owner.tenantId}' and flag_key = 'TAKEOFF_MODULE_ENABLED';`);
  const affaire = await seedItemSendAffaire(owner, {
    name, labels, unit: "m", dpgfLabels: labels,
    referenceQuantities: { [SDK_BOUNDARY]: 100, [SDK_UNRESOLVED]: 100, [SDK_RESOLVED]: 105 },
    sectionPaths: Object.fromEntries(labels.map(label => [label, [SDK_LOT]])),
    plans: [{ name: PIPE_SHEET.name, pdf: options.unreadablePlan ? Buffer.from("%PDF-1.7\ntruncated") : sheet.pdf, revision: PIPE_SHEET.revision,
      measures: { [SDK_BOUNDARY]: { quantity: 101, page: 7 }, [SDK_UNRESOLVED]: { quantity: 105, page: 2 }, [SDK_RESOLVED]: { quantity: 105, page: 2 } },
      vectorSurfaces: sheet.vectors.filter(row => row.record.geometry.kind === "network").map(row => ({ ...row, itemLabel: SDK_UNRESOLVED })) }],
  }).catch((error: unknown) => { throw new Error("Atelier fixture: initial reading", { cause: error }); });
  await acceptOnPlan(owner, affaire.projectId, affaire.plans[0], [affaire.items[SDK_RESOLVED]]).catch((error: unknown) => { throw new Error("Atelier fixture: resolved item", { cause: error }); });
  const quote = await seedRetainDestination(affaire.projectId, affaire.items[SDK_RESOLVED], owner.tenantId, owner.userId, 105, { label: SDK_RESOLVED, unit: "ml" });
  // The fictitious estimate was updated after the acceptance on this plan.
  await reviseAtelierSdk(affaire.projectId, affaire.items[SDK_RESOLVED]).catch((error: unknown) => { throw new Error("Atelier fixture: list revision", { cause: error }); });
  return { ...affaire, quote };
}
