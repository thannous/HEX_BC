import type { FoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import type { EstimateOfferChoice } from "@/lib/estimates/offer-choice";
import type { EstimateStatusReason } from "@/lib/estimates/status-reason";
import type { UiMode } from "@/lib/ui-mode";
import type { Database as GeneratedDatabase, Json } from "./database.generated";

export type { Json } from "./database.generated";

type PublicSchema = GeneratedDatabase["public"];
type GeneratedTables = PublicSchema["Tables"];
type GeneratedFunctions = PublicSchema["Functions"];

// PostgreSQL CHECK constraints over text are not emitted as unions by the CLI.
// Keep the established domain refinements separate from the generated schema.
type CheckedColumnSpec<T extends {
  [K in keyof T]: K extends keyof GeneratedTables
    ? { [C in keyof T[K]]: C extends keyof GeneratedTables[K]["Row"] ? GeneratedTables[K]["Row"][C] : never }
    : never;
}> = T;
type CheckedColumns = CheckedColumnSpec<{
  estimate_items: { fo_price_origin: FoPriceOrigin | null; status_reason: EstimateStatusReason | null;
    offer_choice: EstimateOfferChoice | null };
  profiles: { ui_mode: UiMode };
  procurement_storage_cleanup_outbox: { bucket_id: "devis" | "material-requests" };
  supplier_pricebook: { transport_mode: "included" | "excluded" | null; zero_price_kind: "included" | "free" | null; purchase_rounding: "none" | "ceil" | null };
  product_reference_price_validations: { mode: "average" | "manual" };
  products: { catalogue_status: "draft" | "validated" };
  catalogue_import_batches: { kind: "workbook_articles" | "workbook_supplier_references" | "product_price_template" | "mergeone_workbook" };
  estimate_version_zero_lots: { status: "generated" | "partial" | "missing" };
  estimate_version_zero_lines: { review_status: "pending" | "accepted" | "edited" | "rejected" };
  estimate_terms_templates: { policy: "optional" | "default" | "required" };
  estimate_documents: { status: "processing" | "ready" | "failed"; generation_purpose: "manual" | "email" | "workflow" | null; published_purpose: "legacy" | "manual" | "email" | "workflow" | null };
  currency_rates: { source: "manual" | "api" };
  suggestion_learning_reviews: { status: "approved" | "rejected"; field_name: "description" | "category_id" | "k_fo" | "k_mo" | "labor_role_id" | "supply_type_id" };
  estimate_assembly_items: { cost_type: "material" | "labor" | "equipment" | "subcontract" };
  takeoff_price_suggestions: { status: "pending" | "applied" | "kept_current" | "rejected"; confidence_label: "low" | "medium" | "high"; selected_action: "apply_low" | "apply_target" | "apply_high" | "keep_current" | "reject" | null };
  estimate_version_zero_drafts: { status: "ia_a_revoir" | "ready_for_version" | "materialized" | "discarded" | "superseded" };
  measurement_units: { dimension: "count" | "set" | "lump_sum" | "length" | "area" | "volume" | "mass" | "time" | "inch" };
  suggestion_corrections: { field_name: "description" | "category_id" | "k_fo" | "k_mo" | "labor_role_id" | "supply_type_id" };
  material_requests: { delivery_place: "site" | "office" | "counter" | null };
  material_request_lines: { imputation: "project" | "overhead"; status: "draft" | "validated";
    product_match: "reference" | "alias" | "ranked" | "manual" | "created" | null; price_per: 1 | 10 | 100 | 1000 };
  material_request_files: {
    mime_type: "image/jpeg" | "image/png" | "image/webp" | "application/pdf" | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    rotation: 0 | 90 | 180 | 270;
  };
  material_request_quotes: { status: "requested" | "received" | "retained" | "closed" };
  material_request_quote_lines: { price_per: 1 | 10 | 100 | 1000 };
  purchase_orders: { delivery_mode: "site" | "office" | "counter" | null };
  purchase_order_items: { line_kind: "article" | "shipping" | "discount"; price_per: 1 | 10 | 100 | 1000;
    imputation: "project" | "overhead" | null };
  assistant_messages: { role: "user" | "assistant"; status: "complete" | "interrupted" | "failed" };
}>;

// A SQL function argument has no NOT NULL catalog attribute. These existing
// call contracts accept explicit null (defaults, clear operations or conditional
// branches); required argument names and all non-null value types stay generated.
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
type NullableArgumentSpec<T extends {
  [K in keyof T]: K extends keyof GeneratedFunctions ? KeysOfUnion<GeneratedFunctions[K]["Args"]> : never;
}> = T;
type NullableArguments = NullableArgumentSpec<{
  get_estimate_source_coverage: "p_requirement_id" | "p_after_id" | "p_before_event" | "p_operation_key";
  get_estimate_source_coverage_targets: "p_after_id";
  get_estimate_source_review: "p_copy_id" | "p_before_revision" | "p_confirmation_key";
  create_estimate_purchase_order_drafts: "p_groups";
  replace_purchase_order_draft: "p_items";
  claim_procurement_storage_cleanup: "p_tenant_id";
  claim_procurement_storage_cleanup_for_bucket: "p_tenant_id" | "p_bucket_id";
  catalogue_products_page: "p_q";
  price_lookup_options: "p_q" | "p_selected_id";
  persist_estimate_creation_atomic: "p_project_id" | "p_project_payload" | "p_import_id";
  set_tenant_calc_policy: "p_default_sale_coefficient_fo" | "p_default_sale_coefficient_mo" | "p_allowed_tax_rates_bp";
  open_estimate_review_cycle: "p_submission_message";
  approve_estimate_directly: "p_previous_cycle_id";
  supplier_prices_page: "p_q" | "p_product_id" | "p_supplier_id";
  supplier_prices_summary: "p_product_id" | "p_supplier_id";
  update_supplier_catalog_item: "p_supplier_sku" | "p_product_url";
  save_supplier_catalog_item: "p_supplier_sku" | "p_product_url";
  start_workbook_article_import: "p_source_name";
  import_workbook_supplier_reference_batch: "p_source_name";
  commit_estimate_batch: "p_draft_lock_session_id";
  persist_generated_ouvrage_review: "p_expected_review_token";
  commit_generated_ouvrages: "p_draft_lock_session_id";
  reject_generated_ouvrage_candidate: "p_reason";
  get_affaires_counters: "p_owner_user_id" | "p_search" | "p_statuses" | "p_favorites_only";
  validate_product_reference_price: "p_transport_mode";
  withdraw_product_reference_price: "p_expected_validation_id";
  save_tenant_client_mail_templates: "p_preliminary_subject" | "p_preliminary_body" | "p_quote_subject" | "p_quote_body";
  begin_estimate_pdf_generation: "p_dispatch_id";
  publish_estimate_pdf_generation: "p_terms_snapshot";
  reserve_estimate_email_dispatch: "p_cc";
  reserve_estimate_email_dispatch_with_session: "p_cc" | "p_draft_lock_session_id";
  fail_estimate_email_dispatch: "p_lease_token";
  reconcile_estimate_email_dispatch: "p_provider_id" | "p_note";
  create_estimate_template_from_version: "p_description";
  insert_estimate_template_with_receipt: "p_after_item_id";
  insert_estimate_assembly_with_receipt: "p_after_item_id";
  insert_estimate_assembly_into_version: "p_after_item_id";
  log_estimate_version_event: "p_created_by";
  move_estimate_item: "source_parent_id" | "target_parent_id";
  reorder_estimate_items: "target_parent_id";
  list_affaires_page: "p_owner_user_id" | "p_search" | "p_statuses" | "p_cursor_updated_at" | "p_cursor_name" | "p_cursor_total_ht_cents" | "p_cursor_project_id" | "p_sort_by" | "p_sort_dir" | "p_favorites_only";
  get_chiffreur_analytics_kpis: "p_owner_user_id";
  list_chiffreur_analytics_trend: "p_owner_user_id";
  claim_portal_estimate_decision: "p_client_ip" | "p_reject_reason";
  publish_affaire_intake_brief: "p_actor_id" | "p_lease_token" | "p_expected_brief_updated_at" | "p_draft";
  start_affaire_intake_analysis: "p_profile_id" | "p_authorization_id";
  reserve_affaire_intake_ai_call: "p_lease_token" | "p_effort" | "p_bound";
  settle_affaire_intake_ai_call: "p_cost" | "p_lease_token";
  stop_affaire_intake_analysis: "p_lease_token";
  stop_affaire_intake_analysis_v2: "p_lease_token";
  finish_affaire_intake_upload_attempt: "p_next_retry_at" | "p_last_error";
  persist_takeoff_provider_batch_snapshot: "p_provider_batch_id" | "p_provider_batch_state" | "p_provider_batch_updated_at" | "p_provider_state_raw" | "p_message";
  persist_takeoff_provider_batch_snapshot_fenced: "p_provider_batch_id" | "p_provider_batch_state" | "p_provider_batch_updated_at" | "p_provider_state_raw" | "p_message" | "p_processing_lease_token" | "p_provider_reconcile_lease_token";
  record_estimate_review_correction_action: "p_note";
  record_takeoff_dispatch_outcome: "p_status_code";
  save_takeoff_calibration_check: "p_stamp" | "p_version_id";
  save_takeoff_page_surface_basis: "p_expected_revision" | "p_stamp" | "p_version_id";
  save_takeoff_dpgf_manual_links: "p_linked_by";
  apply_takeoff_job_guarded_atomic: "p_target_section_id" | "p_dpgf_authorization_token";
  answer_takeoff_vector_question: "p_answer" | "p_seen";
  transition_estimate_draft_to_sent: "p_seal_hash";
  transition_estimate_version_status: "p_seal_hash";
  update_affaire_register_entry_with_event: "p_reason" | "p_before_payload" | "p_after_payload" | "p_actor_user_id";
  apply_takeoff_job_with_page_decisions: "p_target_section_id" | "p_dpgf_authorization_token";
  // No lease held is answered as a lost lease: nothing is written.
  finalize_local_takeoff_result: "p_lease_token";
  record_local_takeoff_failure: "p_lease_token";
  import_mergeone_workbook_batch: "p_source_name";
  import_product_price_template_batch: "source_name";
  // None for a first analysis, which refuses one.
  launch_manual_takeoff_request: "p_predecessor_job_id";
  launch_manual_takeoff_plan_request: "p_predecessor_job_id";
  replay_manual_takeoff_plan_request: "p_predecessor_job_id";
  list_affaire_takeoff_completions: "p_job_id";
  read_takeoff_send_context: "p_version_id";
  reconcile_affaire_plan_gap: "p_actor_user_id";
  record_dpgf_import_confirmation: "p_estimate_version_id";
  // An answer read without a quantity records the review alone.
  review_takeoff_outline_answer: "p_source" | "p_quantity" | "p_unit";
}>;

type RefineColumns<Row, Overrides> = {
  [K in keyof Row]: K extends keyof Overrides ? Overrides[K] : Row[K];
};

// A NOT NULL jsonb column can still contain the JSON value `null`. Keep that
// read value distinct from SQL NULL; Insert/Update retain the CLI's constraints.
type JsonReadColumns<Row> = {
  [K in keyof Row]: NonNullable<Json> extends Row[K] ? Json : Row[K];
};

type JsonReadResult<Result> = NonNullable<Json> extends Result ? Json
  : Result extends (infer Row)[] ? JsonReadColumns<Row>[]
  : Result extends object ? JsonReadColumns<Result> : Result;

type NullableRpcArgs<Args, Names> = Args extends unknown ? {
  [K in keyof Args]: K extends Names ? Args[K] | null : Args[K];
} : never;

// Distribute across overloads so their own arguments and result metadata survive.
type RefineRpc<Rpc, NullableNames> = Rpc extends { Args: infer Args; Returns: infer Result }
  ? Omit<Rpc, "Args" | "Returns"> & { Args: NullableRpcArgs<Args, NullableNames>; Returns: JsonReadResult<Result> }
  : Rpc;

// Older editor buffers and historical fixtures have no manual-provenance field.
// Absence is deliberately distinct from a known automatic coefficient.
// Nor an imposed sale unit price: absent reads as null (the computed PU).
type CompatibleRow<K, Row> = K extends "estimate_items"
  ? Omit<Row, "k_fo_manual" | "imposed_pu_ht_cents"> & { k_fo_manual?: boolean | null; imposed_pu_ht_cents?: number | null } : K extends "estimate_template_items" ? Omit<Row, "k_fo_manual" | "kit_metier"> & { k_fo_manual?: boolean | null; kit_metier?: boolean } : Row;

// An insert trigger copies these columns from the row's parent (its upload, document, register entry or suggestion), or
// takes the member's tenant: a client may leave them out.
type FilledOnInsert = {
  affaire_intake_documents: "project_id";
  affaire_intake_events: "project_id";
  affaire_register_events: "project_id";
  material_indices: "tenant_id";
  takeoff_price_suggestion_sources: "project_id" | "version_id" | "takeoff_job_id" | "estimate_item_id";
};

// The validity trigger replaces a null end by the start plus six months, on every update as on every insert.
type CompatibleUpdate<K, Update> = K extends "supplier_pricebook"
  ? Omit<Update, "valid_to"> & { valid_to?: string | null } : Update;

// The job scope trigger derives project_id for clients with a version. The packaging trigger gives a sale packaging
// its article's tenant and unit, its label key and its position, whatever the client sends. The trigger of a member's
// consultation message template (TI-691) sets its tenant and member: a client never sends them.
type ProductPackagingDerivedColumns = "tenant_id" | "unit" | "label_key" | "position";
type CompatibleInsert<K, Insert> = K extends "takeoff_jobs"
  ? Omit<Insert, "project_id"> & { project_id?: string }
  : K extends "product_packagings"
    ? Omit<Insert, ProductPackagingDerivedColumns> & Partial<Pick<Insert, Extract<keyof Insert, ProductPackagingDerivedColumns>>>
    : K extends "material_request_message_templates"
      ? Omit<Insert, "tenant_id" | "user_id"> & { tenant_id?: never; user_id?: never }
      // The member is the database's; the tenant may be named, and is refused when it is not the active one.
      : K extends "client_mail_personal_templates"
        ? Omit<Insert, "tenant_id" | "user_id"> & { tenant_id?: string; user_id?: never }
        // The scope trigger takes the tenant of the version, whatever is sent.
        : K extends "estimate_explanations"
          ? Omit<Insert, "tenant_id"> & { tenant_id?: string | null }
          : K extends keyof FilledOnInsert
            ? Omit<Insert, FilledOnInsert[K]> & Partial<Pick<Insert, Extract<keyof Insert, FilledOnInsert[K]>>>
    : Insert;

export type Database = Omit<GeneratedDatabase, "public"> & {
  public: Omit<PublicSchema, "Tables" | "Functions"> & {
    Tables: {
      [K in keyof GeneratedTables]: K extends keyof CheckedColumns
        ? Omit<GeneratedTables[K], "Row" | "Insert" | "Update"> & {
          Row: CompatibleRow<K, JsonReadColumns<RefineColumns<GeneratedTables[K]["Row"], CheckedColumns[K]>>>;
          Insert: RefineColumns<GeneratedTables[K]["Insert"], CheckedColumns[K]>;
          Update: CompatibleUpdate<K, RefineColumns<GeneratedTables[K]["Update"], CheckedColumns[K]>>;
        }
        : Omit<GeneratedTables[K], "Row" | "Insert"> & {
          Row: JsonReadColumns<GeneratedTables[K]["Row"]>;
          Insert: CompatibleInsert<K, GeneratedTables[K]["Insert"]>;
        };
    };
    Functions: {
      [K in keyof GeneratedFunctions]: RefineRpc<GeneratedFunctions[K], K extends keyof NullableArguments ? NullableArguments[K] : never>;
    };
  };
};
