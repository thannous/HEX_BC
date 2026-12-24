import type { SupabaseClient } from "@supabase/supabase-js";

import { columnsOf, selectColumns } from "@/lib/supabase/select-columns";

import type { Database } from "./database";

type Rule = Database["public"]["Tables"]["estimate_rules"]["Row"];
type Draft = Database["public"]["Tables"]["estimate_generated_ouvrage_drafts"]["Row"];

// Compiler regression only; this function never executes or sends a query.
// These real consumers previously needed an untyped client or `as never`.
export async function checkDatabaseContracts(client: SupabaseClient<Database>, rule: Rule, draft: Draft) {
  const threshold: number = rule.threshold_value;
  const sourceKind: string = draft.source_kind;
  const rules = await client.from("estimate_rules").select("id, threshold_value");
  const drafts = await client.from("estimate_generated_ouvrage_drafts").select("id, source_kind");
  client.from("estimate_rules").update({ threshold_value: threshold }).eq("id", rule.id);
  client.from("estimate_generated_ouvrage_drafts").update({ generation_metadata: {} }).eq("id", draft.id);

  // Both SQL overloads accept a root target; the second keeps its token field.
  client.rpc("apply_takeoff_job_guarded_atomic", {
    p_job_id: draft.id,
    p_mapping_plan: {},
    p_strategy: "append",
    p_target_section_id: null,
  });
  client.rpc("apply_takeoff_job_guarded_atomic", {
    p_job_id: draft.id,
    p_mapping_plan: {},
    p_strategy: "append",
    p_target_section_id: null,
    p_dpgf_authorization_token: null,
  });
  client.rpc("replace_purchase_order_draft", {
    p_order_id: draft.id,
    p_header_patch: {},
    p_items: null,
    p_expected_revision: 1,
  });
  const approvalSummary: Database["public"]["Functions"]["patch_estimate_contractor_role"]["Returns"]["approval_summary"] = null;
  const frozenApprovalSummary: Database["public"]["Functions"]["freeze_estimate_v3_snapshot"]["Returns"]["approval_summary"] = null;

  // A null that the SQL accepts, and the columns a trigger fills (one case per kind of correction).
  client.rpc("read_takeoff_send_context", { p_tenant_id: rule.id, p_project_id: rule.id, p_job_id: rule.id, p_version_id: null });
  client.rpc("review_takeoff_outline_answer", { p_tenant: rule.id, p_project: rule.id, p_job: rule.id, p_actor: rule.id, p_target: rule.id,
    p_revision: 1, p_question: "", p_title: "", p_section: "", p_source: null, p_quantity: null, p_unit: null });
  client.from("affaire_register_events").insert({ entry_id: rule.id, event_type: "created" });
  client.from("supplier_pricebook").update({ valid_to: null });
  // @ts-expect-error The null is for the named argument only.
  client.rpc("read_takeoff_send_context", { p_tenant_id: rule.id, p_project_id: null, p_job_id: rule.id, p_version_id: null });
  // @ts-expect-error An argument left out takes its SQL default: a null never becomes undefined.
  client.rpc("read_takeoff_send_context", { p_tenant_id: rule.id, p_project_id: rule.id, p_job_id: rule.id, p_version_id: undefined });
  // @ts-expect-error A column that no trigger fills stays required.
  client.from("affaire_register_events").insert({ entry_id: rule.id });
  // @ts-expect-error A column that does not exist stays refused in such a row.
  client.from("affaire_register_events").insert({ entry_id: rule.id, event_type: "created", project: rule.id });
  // @ts-expect-error The start of a price keeps its constraint.
  client.from("supplier_pricebook").update({ valid_from: null });

  // The text of a select list stays in its type; a list of unknown length is a plain string, never the part known.
  const known: "id, threshold_value" = selectColumns("id", "threshold_value");
  const some: string[] = [rule.id];
  const list = selectColumns("id", ...some);
  const anyText: typeof list = rule.id;
  // @ts-expect-error So it cannot pass for a known list.
  const partial: "id" = list;
  const named = columnsOf<"estimate_rules">(["id", "threshold_value"]);
  // @ts-expect-error A column of another table is refused.
  columnsOf<"estimate_rules">(["id", "source_kind"]);
  const typed = await client.from("estimate_rules").select(selectColumns("id", "threshold_value")).single();
  const typedThreshold: number | undefined = typed.data?.threshold_value;
  const wrong = await client.from("estimate_rules").select(selectColumns("id", "threshold_cents")).single();
  // @ts-expect-error The rows of a list naming an unknown column are an error, not rows.
  const wrongId: string | undefined = wrong.data?.id;

  // @ts-expect-error A misspelled SQL column must never become an accepted write.
  client.from("estimate_rules").update({ threshold_cents: 100 });
  // @ts-expect-error SQL numeric values cannot be supplied as arbitrary text.
  client.from("estimate_rules").update({ threshold_value: "invalid" });
  // @ts-expect-error An unknown table must remain rejected.
  client.from("estimate_generated_ouvrage_draft_typo");
  // @ts-expect-error The RPC limit is a number, not a string.
  client.rpc("list_due_estimate_email_dispatches", { p_limit: "25" });
  // @ts-expect-error Read compatibility must not relax generated write constraints.
  client.from("estimate_versions").update({ approval_summary: null });

  return { rules: rules.data, drafts: drafts.data, threshold, sourceKind, approvalSummary, frozenApprovalSummary,
    known, anyText, partial, named, typedThreshold, wrongId };
}
