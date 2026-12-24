import "server-only";

import { randomUUID } from "node:crypto";

import { relatedNetworks } from "./doubts";
import { confidenceMetadata, hasRetainedDoubt } from "@/lib/takeoff/confidence-doubts";
import { withUndecidedHypothesesAsAlternatives } from "@/lib/takeoff/hypothesis";
import { TAKEOFF_LAUNCH_VECTOR_PAGES } from "@/lib/takeoff/launch-request";
import { selectQuantitySources, type QuantitySourceItem } from "@/lib/takeoff/quantity-source-selection";
import { writableRuleInputs } from "@/lib/takeoff/rules/contracts";
import { ruleInputsFromVectorRecord } from "@/lib/takeoff/rules/inputs";
import { isTakeoffRulesEnabled } from "@/lib/takeoff/rules/recompute-server";
import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import { boundPageAnchors, RULE_ANCHORS_MAX_BYTES } from "@/lib/takeoff/rules/registration";
import { isAirNetwork } from "@/lib/takeoff/trade-keys";
import { AIR_DUCT_EXCLUSION_REASON, VECTOR_ITEM_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";
import { VECTOR_PERSISTENCE_SCHEMA_VERSION } from "@/lib/takeoff/vectors/persistence";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";
import { cutToCodeUnits } from "@/lib/text-cut";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

export { VECTOR_ITEM_EXCLUSION_REASON } from "@/lib/takeoff/vectors/alternatives";

type VectorItem = QuantitySourceItem & {
  confidence: number | null;
  evidence: string | null;
  exclusion_reason: string;
  rules_stale: boolean;
};

function hasArrivalEvidence(record: VectorPageOutcome["items"][number]) {
  const { geometry, doubts } = record;
  const unit = normalizeMeasurementUnit(record.item.unit).unitCode;
  const localizable = geometry.kind === "surface"
    ? unit === "m2" && (geometry.polygon_m?.length ?? 0) >= 6
    : unit === "ml" && geometry.segments_m.length > 0
      && geometry.network !== null && geometry.material !== null && geometry.dn !== null;
  // A class a model or a geometric rule gave is measured and shown, never selected without the estimator (TI-704); a
  // class a member said reaches the estimate only through that member's own entry (TI-662).
  return Boolean(record.item.evidence?.trim()) && localizable && !hasRetainedDoubt(doubts)
    && !doubts.some(doubt => doubt === "DN_FROM_NEIGHBOUR_ONLY" || doubt === "LABEL_CONFLICT" || doubt === "CLASS_FROM_MODEL"
      || doubt === "CLASS_FROM_RULE" || doubt === "CLASS_FROM_MEMBER");
}

/** Past so many runs of pages, their number is said instead of their list. */
const UNREAD_RUNS_SHOWN = 6;

/** The pages left unread, in French: « la page 61 », « les pages 3 et 61 à 90 », « 24 pages » when they are too scattered. */
function describeUnreadPages(pages: readonly number[]) {
  const runs: { from: number; to: number }[] = [];
  for (const page of [...pages].sort((left, right) => left - right)) {
    const last = runs.at(-1);
    if (last && page === last.to + 1) last.to = page;
    else runs.push({ from: page, to: page });
  }
  if (pages.length === 1) return `la page ${pages[0]}`;
  if (runs.length > UNREAD_RUNS_SHOWN) return `${pages.length} pages`;
  const said = runs.flatMap(({ from, to }) => to > from + 1 ? [`${from} à ${to}`] : to > from ? [`${from}`, `${to}`] : [`${from}`]);
  return `les pages ${said.length > 1 ? `${said.slice(0, -1).join(", ")} et ${said.at(-1)}` : said[0]}`;
}

/**
 * What a page's reading leaves out: a page refused because the file does not hold it whole, a drawing rendered in part,
 * the pages of a file past those a job reads (one warning per file).
 * Result warnings use the existing exchange channel so older clients can still open the vector page.
 */
export function vectorPageWarnings(outcomes: readonly VectorPageOutcome[]) {
  return outcomes.flatMap(({ renderOmissions, refusal, unreadPages, fileName, page }) => {
    const name = cutToCodeUnits(fileName.replaceAll("\0", ""), 255) || "Plan";
    if (refusal) return [{ code: "PAGE_VECTEUR_REFUSEE", severity: "warning" as const,
      message: `${name} — ${refusal} Ses tracés ne sont pas mesurés : exportez de nouveau le plan ou mesurez cette page à la main.` }];
    if (unreadPages?.length) return [{ code: "PAGE_VECTEUR_NON_LUE", severity: "warning" as const,
      message: `${name} — Les tracés ne sont pas mesurés sur ${describeUnreadPages(unreadPages)} : une analyse en mesure ${TAKEOFF_LAUNCH_VECTOR_PAGES} pages au plus. `
        + `Relancez l’analyse sur ${unreadPages.length === 1 ? "cette page" : "ces pages"} ou mesurez à la main.` }];
    if (!renderOmissions) return [];
    const { dropped_images: count, annotations_omitted: annotations } = renderOmissions;
    const missing = [];
    if (count > 0) missing.push(count === 1 ? "1 image du PDF omise" : `${count} images du PDF omises`);
    if (annotations) missing.push("annotations du PDF omises");
    return missing.length ? [{ code: "RENDU_CLASSEMENT_PARTIEL", severity: "warning" as const,
      message: `${name}, page ${page} — Rendu partiel du classement (${missing.join(", ")}). Vérifiez les groupes sur le plan original.`,
    }] : [];
  });
}

export function buildTakeoffVectorPersistence(
  outcomes: readonly VectorPageOutcome[],
  modelItems: readonly (QuantitySourceItem & { exclusion_reason: string | null })[],
  options?: { arrivalPolicy: true },
) {
  const withRules = isTakeoffRulesEnabled();
  const items: VectorItem[] = [];
  const geometries = [];
  const pages = [];
  for (const outcome of outcomes) {
    const reading = outcome.record;
    if (!reading) continue;
    const pageId = randomUUID();
    // The metre registration reader expects top-level metres. PDF points have their own envelope.
    const ruleAnchors = outcome.anchors ? boundPageAnchors(outcome.anchors)
      : outcome.paperAnchors ? { paper: boundPageAnchors(outcome.paperAnchors, RULE_ANCHORS_MAX_BYTES - '{"paper": }'.length) }
        : null;
    pages.push({
      id: pageId,
      plan_file_id: outcome.document.kind === "plan_file" ? outcome.document.plan_file_id : null,
      source_file_name: cutToCodeUnits(outcome.fileName, 255),
      source_page: outcome.page,
      reading,
      schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION,
      rule_anchors: withRules ? ruleAnchors : null,
    });
    if (outcome.items.length === 0) continue;
    // Source selection compares quantities for the whole sheet. A verified subtotal can still omit the same family elsewhere.
    const incompleteNetworks = [...new Set([...(reading.scale.crossings?.networks ?? []),
      ...(reading.scale.zones ?? []).flatMap(zone => zone.unmeasured_networks ?? [])])];
    for (const record of outcome.items) {
      // The transaction inserts the measurements and their geometry under the same IDs.
      const id = randomUUID();
      // An air duct's length is evidence only (lot 1): no rule reads it, no selection takes it (alternatives.ts).
      const airDuct = isAirNetwork(record.geometry.network);
      const ruleInputs = withRules && !airDuct ? writableRuleInputs(ruleInputsFromVectorRecord(record)) : null;
      const checkedScale = record.geometry.scale_zone === undefined
        ? reading.scale.status === "verified" || reading.scale.status === "calibrated"
        : reading.scale.zones?.[record.geometry.scale_zone]?.status === "verified";
      const network = record.geometry.network;
      const partial = network !== null && incompleteNetworks.some(other => relatedNetworks(network, other));
      const settled = network !== null && (outcome.settled ?? []).some(other => relatedNetworks(network, other));
      // Part of the network may be there already: whether its lines are whole is for a person to say, the others go on.
      const marked = network !== null && (outcome.marked ?? []).some(other => relatedNetworks(network, other));
      // Where a word alone, a member's or a model's, took a pen out and left nothing undecided, the lengths still wait for a person.
      const exploitable = !airDuct && !partial && !marked && !record.reviewExtent && checkedScale
        && reading.mode !== "raster" && reading.to_review === 0 && !outcome.dismissed
        && (record.geometry.kind === "surface" || reading.labels?.incomplete === 0);
      items.push({
        id,
        designation: record.item.designation,
        quantity: record.item.quantity,
        unit: record.item.unit,
        confidence: record.item.confidence,
        evidence: record.item.evidence,
        source_file_name: outcome.fileName,
        source_page: outcome.page,
        is_excluded: true,
        exclusion_reason: airDuct ? AIR_DUCT_EXCLUSION_REASON : VECTOR_ITEM_EXCLUSION_REASON,
        metadata: {
          category: record.item.category,
          source_document: outcome.document,
          vector: { schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION, kind: record.geometry.kind, key: id },
          // Every doubt of the line, retained or not, under the rule version that computed them (TI-749).
          confidence: confidenceMetadata(record.doubts),
          ...(options?.arrivalPolicy ? { arrival_policy_version: 1, arrival_evidence: exploitable && !settled && hasArrivalEvidence(record) } : {}),
          quantity_source: {
            version: 1, origin: "vector", location: reading.location,
            exploitable,
          },
          ...(ruleInputs ? { rule_inputs: ruleInputs } : {}),
        },
        rules_stale: ruleInputs !== null,
      });
      geometries.push({ takeoff_item_id: id, vector_page_id: pageId,
        geometry: record.geometry, schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION });
    }
  }
  return {
    pages, items, geometries,
    choices: items.length ? selectQuantitySources(withUndecidedHypothesesAsAlternatives([...modelItems, ...items])) : [],
  };
}

/** A vector page, or some of its rows, left out of a publication because the database could not store them. */
export type VectorReadingLeftOut = { page: number; whole: boolean; items: number };

/**
 * The checks the database makes of a vector reading, as buildTakeoffVectorPersistence writes it: takeoff_vector_pages
 * (its reading and its registration anchors within 256 KiB as stored, schema 1, a page ≥ 1, a file name of 255 characters
 * at most), takeoff_items (a quantity positive within numeric(12,3), a confidence within [0, 1] at numeric(5,4), a page
 * the publication accepts, 1 to 100,000), takeoff_item_geometries (an object within 512 KiB as stored, schema 1), and in
 * every value a text it can store (no NUL, no lone surrogate). A failed insert of the first order's end loses the whole
 * vector reading; a text it cannot store refuses the whole call.
 */
const VECTOR_PAGE_MAX_BYTES = 262_144;
const VECTOR_GEOMETRY_MAX_BYTES = 524_288;
const VECTOR_ROW_MAX_QUANTITY_THOUSANDTHS = 999_999_999_999;

function storablePage(page: ReturnType<typeof buildTakeoffVectorPersistence>["pages"][number]) {
  return Number.isInteger(page.source_page) && page.source_page >= 1 && page.schema_version === VECTOR_PERSISTENCE_SCHEMA_VERSION
    && jsonbTextBytes(page.reading) <= VECTOR_PAGE_MAX_BYTES && jsonbTextBytes(page.rule_anchors) <= VECTOR_PAGE_MAX_BYTES
    && (page.source_file_name === null || page.source_file_name.length <= 255) && Number.isFinite(jsonbTextBytes(page));
}

function storableRow(item: ReturnType<typeof buildTakeoffVectorPersistence>["items"][number],
  geometry: ReturnType<typeof buildTakeoffVectorPersistence>["geometries"][number] | undefined) {
  const thousandths = Number.isFinite(item.quantity) ? Math.round(item.quantity * 1_000) : Number.NaN;
  return thousandths >= 1 && thousandths <= VECTOR_ROW_MAX_QUANTITY_THOUSANDTHS
    && (item.confidence === null || (Number.isFinite(item.confidence) && item.confidence >= 0 && item.confidence <= 1))
    && item.source_page !== null && Number.isInteger(item.source_page) && item.source_page >= 1 && item.source_page <= 100_000
    && typeof item.designation === "string" && typeof item.unit === "string" && Number.isFinite(jsonbTextBytes(item))
    && geometry !== undefined && geometry.schema_version === VECTOR_PERSISTENCE_SCHEMA_VERSION && typeof geometry.geometry === "object"
    && geometry.geometry !== null && jsonbTextBytes(geometry.geometry) <= VECTOR_GEOMETRY_MAX_BYTES;
}

/**
 * The vector pages of a reading against the list (lot 4) the database can store, each with the rows it can store. The
 * vector reading travels with the answers in one call, and what would refuse it refuses the paid answers too: a page the
 * database cannot store is left out with its rows, a row with its geometry; each is said in the result's warnings
 * (`leftOut`). A row left out is never an observation of an answer. Each outcome is checked as it would be written.
 */
export function storableVectorOutcomes(outcomes: readonly VectorPageOutcome[]): {
  outcomes: VectorPageOutcome[]; leftOut: VectorReadingLeftOut[];
} {
  const kept: VectorPageOutcome[] = [];
  const leftOut: VectorReadingLeftOut[] = [];
  for (const outcome of outcomes) {
    if (!outcome.record) {
      kept.push(outcome);
      continue;
    }
    const written = buildTakeoffVectorPersistence([outcome], []);
    if (!storablePage(written.pages[0])) {
      leftOut.push({ page: outcome.page, whole: true, items: outcome.items.length });
      continue;
    }
    const items = outcome.items.filter((_, index) => storableRow(written.items[index], written.geometries[index]));
    if (items.length < outcome.items.length) leftOut.push({ page: outcome.page, whole: false, items: outcome.items.length - items.length });
    kept.push(items.length === outcome.items.length ? outcome : { ...outcome, items });
  }
  return { outcomes: kept, leftOut };
}
