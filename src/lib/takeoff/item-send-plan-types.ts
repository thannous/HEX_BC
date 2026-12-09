import type {
  ItemSendListItem, ItemSendSource, CorrectedCountProof, ItemSendCountTotal, ItemSendHeldQuantity, ItemSendAnswer,
  ItemSendPlanLocation, ItemSendDestinationState,
} from "@/lib/takeoff/item-send-input-facts";
import type { ItemSendRuleAction, ItemSendRuleEffect, ItemSendRuleEffectKind } from "@/lib/takeoff/item-send-rules";
import type { PosteQualifiers } from "@/lib/takeoff/poste-list";

// The vocabulary of the send of one plan by item, its planner's input and output (item-send-plan.ts) and the write
// plan, which the SQL writer checks key by key (migration 20261122205109_takeoff_item_send_writer.sql). The HTTP
// request schemas of the preview and the confirmation are in item-send-contracts.ts.

export const ITEM_SEND_BREAKDOWNS = ["together", "by_level", "by_building"] as const;
export type ItemSendBreakdown = (typeof ITEM_SEND_BREAKDOWNS)[number];

export const ITEM_SEND_BREAKDOWN_LABELS: Record<ItemSendBreakdown, string> = {
  together: "Ensemble", by_level: "Par niveau", by_building: "Par bâtiment",
};

/** The section that receives, with a DPGF, the items the DPGF does not hold. */
export const ITEM_SEND_COMPLEMENT_SECTION_TITLE = "Compléments du métré hors DPGF";
/** The section of an item the list placed in none. */
export const ITEM_SEND_DEFAULT_SECTION_TITLE = "Métré";
export const ITEM_SEND_UNALLOCATED_LABEL = "Non réparti";
export const ITEM_SEND_DPGF_COMPARTMENT_LABEL = "Ligne du DPGF";

export const ITEM_SEND_PLAN_FORMAT = "takeoff_item_send";
export const ITEM_SEND_PLAN_VERSION = 1;

/** What an engine 3 line holds (estimate_items.quantity, numeric(12,3)): three decimals, at most this value. */
export const ITEM_SEND_QUANTITY_LIMITS = { decimals: 3, max: 999_999_999.999 } as const;

// ---------------------------------------------------------------------------------------------------------------- inputs

/**
 * A target an earlier send by item wrote in this draft, live, with the parts it holds (migration C; none until it
 * exists). Each part keeps its sources and its quantitative identity, so that another identity never adds to it.
 */
export type ItemSendEarlierTarget = {
  itemId: string;
  /** « dpgf » for a DPGF line's target. */
  breakdown: ItemSendBreakdown | "dpgf";
  compartmentKey: string;
  estimateItemId: string;
  parts: ReadonlyArray<{
    jobId: string;
    answerId: string | null;
    observationIds: readonly string[];
    quantity: number;
    unit: string;
    basis: string | null;
    qualifiers: Pick<PosteQualifiers, "network" | "material" | "diameter">;
    pages: readonly number[];
    planKey: string | null;
    /** The identity the part was stored with (migration C): the one compared and echoed, never derived again. */
    identity?: ItemSendIdentity;
    readingRevision?: number | null;
    verifiedCount?: { correctedProof?: CorrectedCountProof; marksRevision: number; readingRevision: number | null };
  }>;
};
export type ItemSendEarlierSection = { key: string; estimateItemId: string };
/** A target whose line the editor deleted, with the parts still live on it: a recreation, by choice, retires them. */
export type ItemSendDisplacedTarget = Omit<ItemSendEarlierTarget, "estimateItemId">;

/** A live part an earlier send by item holds on a page of this plan's document, by item (the writer's page guard). */
export type ItemSendHeldPart = { partId: string; jobId: string; itemId: string; planKey: string; pages: readonly number[];
  estimateItemId: string; answerId: string; observationIds: readonly string[] };

/**
 * A page of this plan's document that another analysis already brought into the draft: through today's provenance (a
 * reading with no part per item) or through the live parts of an earlier send by item. Absent `today` and `parts`: a
 * page of today's provenance, its lines those of `estimateItemIds`.
 */
export type ItemSendPageInEstimate = { page: number | null; earlierJobIds: readonly string[]; estimateItemIds: readonly string[];
  today?: boolean; todayEstimateItemIds?: readonly string[]; parts?: readonly ItemSendHeldPart[] };

export const ITEM_SEND_KEEP_BOTH_REASONS = ["other_zone", "other_trade", "complementary_scope"] as const;
/**
 * The member's decision for a page held, taken at the confirmation: « Remplacer » (its earlier parts of the items this
 * plan sends there leave the line), or « Garder les deux » with its reason (a complementary scope says why in a note).
 */
export type ItemSendPageDecision = { page: number | null; decision: "replace" }
  | { page: number | null; decision: "keep_both"; reasonCode: (typeof ITEM_SEND_KEEP_BOTH_REASONS)[number]; note: string | null };

/**
 * What else the confirmation must find unchanged, which the server reads and the writer compares again: the job's rule
 * stamp, the draft's peers stamp, lot 3's send context, the DPGF imports the draft's lines come from, and the settings a
 * first draft would be created with.
 */
export type ItemSendStamps = {
  job: string | null;
  peers: string | null;
  context: { peers: string; locations: string } | null;
  /**
   * The DPGF imports the draft's lines come from, each as the database identifies its reviewed generation (its latest
   * mapping and the digest of its rows, public.dpgf_import_review_state), with the import's own row.
   */
  dpgf: ReadonlyArray<{ importId: string; mappingId: string | null; rowsSha256: string | null; updatedAt: string; status: string;
    rowCount: number }>;
  firstDraftSettings: Readonly<Record<string, unknown>> | null;
  /** The destination draft as today's send's expected state holds it; null for a first draft. */
  destination: { versionId: string; status: string; updatedAt: string } | null;
  /** The tenant's mapping rules as a whole (public.takeoff_mapping_rules_stamp), read before the rules themselves. */
  mapping?: string | null;
};

export type ItemSendChoice =
  | { kind: "line"; estimateItemId: string }
  | { kind: "new_line" }
  | { kind: "keep_entry" }
  | { kind: "use_retained" }
  | { kind: "leave_out" };
/** A member's explicit choice for one point to resolve, by the key the preview gave it. */
export type ItemSendResolution = { key: string; choice: ItemSendChoice };

export type ItemSendInput = {
  job: { id: string; status: string; sent: boolean; canEdit: boolean };
  /**
   * The plan read: its logical key (the same across its revisions), its name, the pages its unit reads (empty when
   * unknown: then it stands on every page) and its location.
   */
  plan: { key: string; name: string; pages: readonly number[]; pageCount?: number | null; location: ItemSendPlanLocation | null };
  list: { revisionId: string; revision: number };
  /** The sealed list revision, in document order. */
  items: readonly ItemSendListItem[];
  /** The items this plan was asked about (the sealed order). */
  scope: readonly string[];
  answers: readonly ItemSendAnswer[];
  /** Quantities entered for an item on the whole affaire: never added to one plan's measure. */
  affaireEntries: ReadonlyArray<{ itemId: string; revision: number }>;
  destination: ItemSendDestinationState;
  earlier: { retainedVerticalItems?: readonly string[]; sentVerticals?: readonly ItemSendVerticalWitness[]; targets: readonly ItemSendEarlierTarget[]; sections: readonly ItemSendEarlierSection[];
    displaced?: readonly ItemSendDisplacedTarget[] };
  pagesInEstimate: readonly ItemSendPageInEstimate[];
  rules: ReadonlyMap<string, ItemSendRuleEffect>;
  breakdown: ItemSendBreakdown;
  /** Some confirmed location of the affaire names a building: « Par niveau » then never allocates a level without one. */
  affaireNamesBuilding: boolean;
  stamps: ItemSendStamps;
  resolutions: readonly ItemSendResolution[];
  /** The page decisions the member takes with the confirmation (none for the preview of a plan never decided). */
  pageDecisions?: readonly ItemSendPageDecision[];
};

// --------------------------------------------------------------------------------------------------------------- outputs

export type ItemSendBlockerReason = "not_completed" | "already_sent" | "read_only" | "choose_destination" | "issued_only"
  | "engine_not_v3" | "dpgf_import_required" | "no_line";
export type ItemSendBlocker = { reason: ItemSendBlockerReason; engine: number | null };

export type ItemSendUnallocatedReason = "location_unknown" | "location_multiple" | "location_to_confirm";
export type ItemSendCompartment = { key: string; label: string; reason: ItemSendUnallocatedReason | null };

/** The quantitative identity of a part: what must be equal for two parts to add. */
export type ItemSendIdentity = { unit: string; basis: string | null; network: string | null; material: string | null; diameter: string | null };

export type ItemSendContribution = {
  answerId: string;
  answerRevision: string;
  marksRevision?: number;
  kind: ItemSendSource;
  observationIds: string[];
  quantity: number;
  unit: string;
  pages: number[];
  identity: ItemSendIdentity;
};

export type ItemSendTargetLine =
  | { kind: "dpgf_line" | "earlier_line"; estimateItemId: string; title: string | null; expectedUpdatedAt: string; expectedQuantity: number }
  | { kind: "new_line"; sectionKey: string; sectionId: string | null; title: string };

export type ItemSendGap = { absolute: number; percent: number | null; requiresReview: boolean };

export type ItemSendQuantity = {
  /** The line's quantity now; null for a new line. */
  before: number | null;
  /** The DPGF's own quantity for a DPGF line. */
  reference: number | null;
  /** The quantity typed by hand on the line, when it is no longer what the sends wrote. */
  entered: number | null;
  /** What the line already holds of other analyses, and what this plan brings (raw, in the line's unit). */
  earlier: number;
  verticalSent?: number;
  added: number;
  measured: number;
  /** The quantity the policy retains: the protective maximum with the DPGF reference, a length rounded once. */
  retained: number;
  /** The quantity written: the retained one, or the entry the member kept. */
  after: number;
  /** The value before a length's rounding, when rounding moves it. */
  roundedFrom: number | null;
  /** What this plan's earlier part on the line was: replaced by this plan's part, never added to. */
  replaced: number;
  /** The DPGF policy's cumulative gap to the reference (printed gaps included, no compensation), and its check. */
  gap: ItemSendGap | null;
  keptEntry: boolean;
};

export type ItemSendTarget = {
  key: string;
  itemId: string;
  label: string;
  position: number;
  compartment: ItemSendCompartment;
  unit: string;
  line: ItemSendTargetLine;
  quantity: ItemSendQuantity;
  contributions: ItemSendContribution[];
  replacedVerifiedTotal?: ItemSendCountTotal;
  rule: ItemSendRuleEffect | null;
  resolution: ItemSendChoice["kind"] | null;
  /** The earlier parts of this same plan this send replaces (a revision of the plan's part, confirmed with the send). */
  replaces: Array<{ correctedProof?: CorrectedCountProof; jobId: string; answerId: string | null; observationIds: string[]; quantity: number }>;
};

export type ItemSendNotSentReason = "set_aside" | "not_accepted" | "not_found" | "uncertain" | "empty" | "vertical_reattach" | "vertical_history_ambiguous" | "vertical_target_unavailable" | "unit_incompatible"
  | "hypothesis_not_included" | "rule_skip" | "affaire_entry" | "no_answer" | "left_out" | "entry_suspended" | "superseded";
export type ItemSendNotSent = { itemId: string; label: string; reason: ItemSendNotSentReason; ruleName: string | null };

/** A part of an answer that does not enter the estimate, with what it would have brought. */
export type ItemSendPartNotSent = {
  itemId: string;
  kind: ItemSendSource;
  marksRevision?: number;
  observationIds: string[];
  pages: number[];
  quantity: number;
  unit: string | null;
  /** page_held: its page waits for the page decision; otherwise the item's own reason, or the member's « leave out ». */
  reason: "page_held" | ItemSendNotSentReason;
};

export type ItemSendToResolveKind = "target_missing" | "target_multiple" | "identity_conflict" | "entered_quantity"
  | "breakdown_mixed" | "page_decision" | "section_depth" | "quantity_unwritable" | "compartment_changed" | "verified_total_indivisible";
export type ItemSendOption =
  | { kind: "line"; estimateItemId: string; title: string | null }
  | { kind: "new_line" }
  | { kind: "keep_entry" }
  | { kind: "use_retained" }
  | { kind: "leave_out" };
export type ItemSendToResolve = {
  key: string;
  kind: ItemSendToResolveKind;
  itemId: string | null;
  label: string | null;
  compartmentKey: string | null;
  /**
   * A page waiting for its decision, the items whose parts on it are held, and the estimate's lines already there; for a
   * quantity typed by hand, the line typed.
   */
  page: number | null;
  verifiedTotal?: ItemSendCountTotal;
  heldPart?: ItemSendHeldQuantity;
  heldItemIds: string[];
  earlierLines: Array<{ estimateItemId: string; title: string | null; quantity: number }>;
  options: ItemSendOption[];
  facts: { reference: number | null; entered: number | null; measured: number; retained: number } | null;
};

export type ItemSendSection = {
  key: string;
  title: string;
  parentKey: string | null;
  /** The draft's section the new one goes under, when its parent is reused; null under a new parent or at the root. */
  parentExistingId: string | null;
  depth: number;
  /** A section of the same title already at that place, made by hand: never reused, said in the preview. */
  homonymInDraft: boolean;
};

export type ItemSendPageContribution = { page: number; itemIds: string[]; targetKeys: string[]; observationIds: string[] };

export type ItemSendNotAdded = {
  itemId: string; observationId: string; role: "alternative" | "candidate"; quantity: number | null; unit: string | null; page: number | null;
};

/**
 * A page decision the writer would refuse, named before anything is written: a page not held; « Remplacer » on a page
 * of today's send (its reading has no part per item); « Garder les deux » onto a line that already holds that page from
 * another reading (today's « Fusionner » match); an earlier part that also lies on a page the confirmation does not
 * replace (it cannot be cut); a part a replaced page takes out that lies on a line this plan does not feed.
 */
export type ItemSendDecisionInvalidReason = "page_not_held" | "replace_not_cuttable" | "keep_both_same_line" | "part_indivisible"
  | "part_elsewhere";
export type ItemSendInvalidDecision = { page: number | null; reason: ItemSendDecisionInvalidReason };

export type ItemSendRuleReport = { itemId: string; label: string; ruleId: string | null; ruleName: string | null;
  ruleVersion: string | null; action: ItemSendRuleAction; effect: ItemSendRuleEffectKind; assemblyId: string | null };

export type SnakeIdentity = { unit: string; basis: string | null; network: string | null; material: string | null; diameter: string | null };

/** The plan the writer of migration C stores and executes, versioned; built only when nothing is left to resolve. */
export type ItemSendVerticalWitness = {
  id: string; item_id: string; estimate_item_id: string | null; quantity: number; unit_code: string;
  basis: string | null; network: string | null; material: string | null; diameter: string | null;
  native_sources: Array<{job_id:string;ids:string[]}>;
};
export type ItemSendWritePlan = {
  sent_verticals?: readonly ItemSendVerticalWitness[];
  measure_confirmations?: import("./item-send-contracts").DestinationMeasureReviews;
  format: typeof ITEM_SEND_PLAN_FORMAT;
  version: typeof ITEM_SEND_PLAN_VERSION | 2;
  job_id: string;
  plan_key: string;
  list: { revision_id: string; revision: number };
  destination: { kind: "first_draft" } | { kind: "existing_draft"; version_id: string };
  engine: 3;
  breakdown: ItemSendBreakdown;
  /** The sections the send creates, parents first. */
  sections: Array<{ key: string; title: string; parent_key: string | null; parent_id: string | null }>;
  targets: Array<{
    key: string;
    item_id: string;
    compartment_key: string;
    /** A new line goes after the section's existing children, in `order` among the send's new lines of that section. */
    line: { kind: "dpgf_line" | "earlier_line"; estimate_item_id: string; expected_updated_at: string; expected_quantity: number }
      | { kind: "new_line"; section_key: string; section_id: string | null; title: string; unit_code: string; order: number };
    unit_code: string;
    quantity_after: number;
    quantity: { reference: number | null; entered: number | null; earlier: number; replaced: number; added: number; measured: number;
      retained: number; rounded_from: number | null; gap: { absolute: number; percent: number | null; requires_review: boolean } | null; kept_entry: boolean };
    rule: { rule_id: string | null; rule_version: string | null; action: ItemSendRuleAction; effect: ItemSendRuleEffectKind;
      category_id: string | null; assembly_id: string | null } | null;
    contributions: Array<{ answer_id: string; answer_revision: string; marks_revision?: number; kind: ItemSendSource; observation_ids: string[];
      quantity: number; unit: string; pages: number[]; identity: SnakeIdentity }>;
    replaces: Array<{ corrected_proof?: CorrectedCountProof; job_id: string; answer_id: string | null; observation_ids: string[]; quantity: number }>;
  }>;
  page_contributions: Array<{ page: number; item_ids: string[]; target_keys: string[]; observation_ids: string[] }>;
  page_decisions: Array<{ page: number | null; decision: "replace" | "keep_both"; reason_code: string | null; note: string | null }>;
  left_out: Array<{ item_id: string; reason: ItemSendNotSentReason; rule_id: string | null; rule_version: string | null }>;
  parts_not_sent: Array<{ item_id: string; kind: ItemSendSource; marks_revision?: number; observation_ids: string[]; pages: number[]; quantity: number;
    unit: string | null; reason: ItemSendPartNotSent["reason"] }>;
  /** What the plan was computed from: the writer reads each again under its locks and refuses the plan when one moved. */
  dependencies: {
    answers: Array<{ item_id: string; answer_id: string; revision: string; decision_revision: number | null; entry_revision: number | null }>;
    affaire_entries: Array<{ item_id: string; revision: number }>;
    rules: Array<{ item_id: string; rule_id: string; rule_version: string | null; action: ItemSendRuleAction; effect: ItemSendRuleEffectKind }>;
    location_generation: number | null;
    plan_pages: number[];
    earlier_targets: Array<{ estimate_item_id: string; item_id: string; compartment_key: string; breakdown: ItemSendBreakdown | "dpgf";
      parts: Array<{ job_id: string; answer_id: string | null; observation_ids: string[]; quantity: number; pages: number[];
        plan_key: string | null; identity: SnakeIdentity }> }>;
    lines: Array<{ estimate_item_id: string; updated_at: string; quantity: number; dpgf: { import_id: string | null; raw_row_id: string | null;
      reference: number | null } | null }>;
    pages_in_estimate: Array<{ page: number | null; earlier_job_ids: string[]; estimate_item_ids: string[] }>;
    stamps: { job: string | null; peers: string | null; context: { peers: string; locations: string } | null;
      dpgf: Array<{ import_id: string; mapping_id: string | null; rows_sha256: string | null; updated_at: string; status: string;
        row_count: number }>;
      first_draft_settings: Readonly<Record<string, unknown>> | null;
      destination: { version_id: string; status: string; updated_at: string } | null;
      mapping: string | null };
    /** The member's choices the plan applied, as the writer reads them (snake case, like every key of the plan). */
    resolutions: Array<{ key: string; choice: ItemSendWireChoice }>;
  };
  /** The digest of the member's choices the plan was computed from (the server's; a replay compares it). */
  choices_sha256?: string;
};

/** A choice as the plan carries it to the writer. */
export type ItemSendWireChoice = { kind: "line"; estimate_item_id: string } | { kind: Exclude<ItemSendChoice["kind"], "line"> };
export const itemSendWireChoice = (choice: ItemSendChoice): ItemSendWireChoice => (choice.kind === "line"
  ? { kind: "line", estimate_item_id: choice.estimateItemId } : { kind: choice.kind });

export type ItemSendPlan = {
  blocker: ItemSendBlocker | null;
  breakdown: ItemSendBreakdown;
  engine: number | null;
  sections: ItemSendSection[];
  targets: ItemSendTarget[];
  notSent: ItemSendNotSent[];
  partsNotSent: ItemSendPartNotSent[];
  toResolve: ItemSendToResolve[];
  pageContributions: ItemSendPageContribution[];
  notAdded: ItemSendNotAdded[];
  rules: ItemSendRuleReport[];
  /** Page decisions the writer would refuse: none is written while one is listed. */
  invalidDecisions: ItemSendInvalidDecision[];
  confirmable: boolean;
  writePlan: ItemSendWritePlan | null;
};
