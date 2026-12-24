import { z } from "zod";

import { CALIBRATION_CHECK_HISTORY_LIMIT, calibrationCheckSchema, calibrationLineSchema, storedCoteSchema } from "@/lib/takeoff/vectors/calibration-check";
import { CROSSING_PREVIEW_LIMIT, SCALE_ZONE_LIMIT, dimensionTolerance, parseCote } from "@/lib/takeoff/vectors/scale";
import { isAirNetwork, NETWORK_CODES, MATERIAL_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { takeoffTextPrintsLevel } from "@/lib/takeoff/page-triage";
import { CANDIDATE_FILTER_REASONS } from "@/lib/takeoff/vectors/candidate-filter";
import { pointsToGeometryMetres, pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { hasDrawnLetters } from "@/lib/takeoff/vectors/page-images";
import { isMeasuredNetwork, isModelSource } from "@/lib/takeoff/vectors/classify";
import type { ConfidenceDoubtCode } from "@/lib/takeoff/confidence-doubts";
import { totalRuns, vectorTotalDoubts } from "@/lib/takeoff/vectors/doubts";
import { AIR_DUCT_CATEGORY, bridgeEvidence, extentToCheck, heldSizesEvidence, inheritedBranchEvidence, insulationDesignation, materialLegendEvidence, pricedSurfaceQuantity, proposalEvidence, runsEvidence, surfaceWording, VECTOR_INSULATION_CATEGORY, VECTOR_ITEM_CONFIDENCE, VECTOR_NETWORK_CATEGORY, vectorLineConfidence, vectorNetworkName } from "@/lib/takeoff/vectors/items";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { OTHER_CLASSES, printedSize, SUB_NETWORK_MAX_LENGTH, type SizeNotation } from "@/lib/takeoff/vectors/vocabulary";
import { cutToCodeUnits } from "@/lib/text-cut";

// What the takeoff worker persists of a vector reading (TI-662, TI-664 §0 input
// contract), versioned and bounded like its tables (takeoff_vector_pages
// 256 KiB, takeoff_item_geometries 512 KiB):
// - per page: size, scale (status, reason, cartouche, format, cotes,
//   calibration), legend codes, groups (class, source, confidence, length; the
//   400 kept are the classified ones first, then the longest, so that the
//   groups of every measured item stay readable), the count of groups « à
//   revoir » on the whole page (optional: rows of before it lack it),
//   detection, label counts, printed surfaces with their polygon area, zone and
//   level (page_triage of TI-663 when it exists, else the file name); with
//   Decisions in the worker, its summary (calls by kind, tokens, latency and
//   why it stopped: never the evidence nor the images), optional: rows of
//   before it stay valid at the same schema version;
// - per item: network (and the sub-network its labels print, optional: rows of
//   before it stay valid), material, DN, insulated, zone and level, the groups it
//   comes from, its centreline segments (or room polygon) in metres from the
//   page's top-left corner at the page scale, length, area, and the transform
//   to the common frame (null until TI-664 computes it). A length of more
//   than VECTOR_GEOMETRY_LIMITS.segments centrelines is several items of the
//   same designation, each holding all its centrelines, their quantities
//   adding up to the measured length: never a quantity with part of its
//   geometry.
// Only measured items have a geometry: a page without a usable scale has none.
// A contradicted calibration keeps the proposed geometry for review.
// A room above the display limit keeps its measured area. A calibrated room can
// also keep its complete outline for locating a scale check. A room filled
// between walls (fill.ts) keeps its traced outline, group fill:mur.

export const VECTOR_PERSISTENCE_SCHEMA_VERSION = 1;
export const VECTOR_PAGE_LIMITS = { groups: 400, cotes: 50, surfaces: 300, codes: 40 } as const;
export const VECTOR_GEOMETRY_LIMITS = { segments: 4000, polygon: 2000, holes: 16, holePoints: 200 } as const;

const finite = z.number().finite();
const text = (max: number) => z.string().max(max);
// At four decimals these coordinates and the existing geometry fit the 512 KiB JSON row limit.
const CALIBRATION_OUTLINE_POINTS = 12_000;
const calibrationCoordinate = finite.min(-1_000_000_000).max(1_000_000_000);
const VectorClassSchema = z.union([z.enum(NETWORK_CODES), z.enum(OTHER_CLASSES)]);

/** Why Decisions stopped on a page: a stop of classifyVectorGroups, or the document's call caps (worker). */
export const VECTOR_DECISIONS_STOP_REASONS = [
  "budget_reached", "call_failed", "decisions_unavailable", "exception", "canvas_unavailable", "render_failed", "call_limit",
  "local_quota", "local_access", "local_model_unavailable",
] as const;
const count = z.number().int().nonnegative();

/** The Decisions classification of one page in the worker (worker-server.ts). */
export const VectorPageDecisionsSchema = z.object({
  prompt_version: text(64),
  /** The candidates' selection and rules version (group-decisions.ts GROUP_DECISIONS_VERSION); absent from rows of before TI-704 v2. */
  rules_version: z.number().int().positive().optional(),
  /** Groups never asked because they can never be a network, by reason (candidate-filter.ts); absent from rows of before it. */
  filtered: z.partialRecord(z.enum(CANDIDATE_FILTER_REASONS), count).optional(),
  /** Candidates the rules classed (same colour, band, propagation: group-rules.ts); absent from rows of before it. */
  ruled: z.object({ same_colour: count, band: count, propagated: count }).strict().optional(),
  /**
   * Groups asked, groups that could be, groups past the batch caps, groups whose weak batch answer was not asked again
   * alone (the dedicated caps); null when the page was not asked (an earlier stop of the job).
   */
  candidates: count.nullable(),
  eligible: count.nullable(),
  left_out: count.nullable(),
  dedicated_left_out: count.nullable(),
  /** Calls sent (`dedicated`: only rows of before TI-704 v2); `failed`: failed, unavailable or thrown before sending, among them. */
  calls: z.object({ batch: count, dedicated: count, failed: count }).strict(),
  /** Groups given a class by Decisions (at any confidence: under its accepted margin, a proposal shown, neither classified nor measured). */
  answered: count,
  total_tokens: count,
  latency_ms: count,
  stop: z.object({ reason: z.enum(VECTOR_DECISIONS_STOP_REASONS), message: text(300), from_earlier_page: z.boolean() }).strict().nullable(),
}).strict();
export type VectorPageDecisions = z.infer<typeof VectorPageDecisionsSchema>;

export const VectorPageRecordSchema = z.object({
  schema_version: z.literal(VECTOR_PERSISTENCE_SCHEMA_VERSION),
  reading_version: z.number().int().positive(),
  mode: z.enum(["layers", "colours", "raster"]),
  size_pt: z.tuple([finite, finite]),
  rotate: z.number().int(),
  location: z.object({ zone: text(16).nullable(), level: text(16).nullable(), source: z.enum(["page_triage", "file_name"]).nullable() }).strict(),
  scale: z.object({
    rule_version: z.number().int().positive().optional(),
    status: z.enum(["verified", "format", "calibrated", "unverified", "zoned"]),
    zones: z.array(z.object({
      title: text(120), bounds_pt: z.object({ x0: finite, y0: finite, x1: finite, y1: finite }).strict().nullable(),
      denominator: finite.positive(), status: z.enum(["verified", "no_dimension", "dimension_mismatch"]),
      unmeasured_networks: z.array(z.enum(NETWORK_CODES)).max(NETWORK_CODES.length).optional(),
      cotes: z.array(storedCoteSchema).max(VECTOR_PAGE_LIMITS.cotes),
    }).strict()).max(SCALE_ZONE_LIMIT).optional(),
    crossings: z.object({ paths: count, networks: z.array(z.enum(NETWORK_CODES)).max(NETWORK_CODES.length),
      segments_pt: z.array(z.object({ x0: finite, y0: finite, x1: finite, y1: finite }).strict()).max(CROSSING_PREVIEW_LIMIT),
    }).strict().optional(),
    reason: text(64).nullable(),
    denominator: finite.positive().nullable(),
    cartouche: z.object({ denominator: finite.positive(), text: text(120), labelled: z.boolean() }).strict().nullable(),
    /** The labels of pipes that proved the scale; absent when a dimension, a format or a member did. */
    pipes: z.object({ matched: count, labels: count }).strict().optional(),
    format: z.object({ cartouche: text(40).nullable(), page_mm: z.tuple([finite, finite]), matches: z.boolean().nullable() }).strict(),
    cotes: z.array(storedCoteSchema).max(VECTOR_PAGE_LIMITS.cotes),
    calibration: z.object({
      denominator: finite.positive(),
      source: text(500),
      reference_span_pt: finite.positive().optional(),
      reference_line: calibrationLineSchema.optional(),
      multiple_scales: z.boolean().optional(),
      checks: z.array(calibrationCheckSchema).max(CALIBRATION_CHECK_HISTORY_LIMIT).optional(),
    }).strict().nullable(),
  }).strict(),
  legend: z.array(z.enum(NETWORK_CODES)).max(VECTOR_PAGE_LIMITS.codes),
  detection: finite.min(0).max(1).nullable(),
  groups: z.array(z.object({
    id: text(120), class: VectorClassSchema.nullable(), source: text(16).nullable(), confidence: finite.nullable(),
    candidates: z.array(z.enum(NETWORK_CODES)).max(8), length_pt: finite, near_white: z.boolean(), colors: z.array(text(16)).max(4),
    /** A group left « à revoir » with a proposal in words (TI-704 « hors_liste »); absent otherwise and from rows of before it. */
    proposal: text(120).optional(),
  }).strict()).max(VECTOR_PAGE_LIMITS.groups),
  groups_total: z.number().int().nonnegative(),
  labels: z.object({ blocks: z.number().int(), attached: z.number().int(), superposed: z.number().int(), incomplete: z.number().int() }).strict().nullable(),
  surfaces: z.array(z.object({ room: text(120), printed_m2: finite, polygon_m2: finite.nullable(), deviation: finite.nullable() }).strict())
    .max(VECTOR_PAGE_LIMITS.surfaces),
  /** Groups the review must still decide on the whole page (classify.ts groupsToReview); absent from rows of before it. */
  to_review: count.optional(),
  /** The page's letters are drawn (page-images.ts hasDrawnLetters); absent otherwise and from rows of before it. */
  drawn_letters: z.literal(true).optional(),
  scope_review_networks: z.array(z.enum(NETWORK_CODES)).max(NETWORK_CODES.length).optional(),
  decisions: VectorPageDecisionsSchema.optional(),
}).strict();
export type VectorPageRecord = z.infer<typeof VectorPageRecordSchema>;

export const VectorItemGeometrySchema = z.object({
  schema_version: z.literal(VECTOR_PERSISTENCE_SCHEMA_VERSION),
  kind: z.enum(["network", "insulation", "surface"]),
  network: z.enum(NETWORK_CODES).nullable(),
  /** The sub-network the labels print, as printed (« EF-Nord », measure.ts rule 23); absent without one and from rows of before it. */
  sub_network: z.string().min(1).max(SUB_NETWORK_MAX_LENGTH).optional(),
  material: z.enum(MATERIAL_CODES).nullable(),
  dn: finite.positive().nullable(),
  zone: text(16).nullable(),
  level: text(16).nullable(),
  groups: z.array(text(120)).max(64),
  /** For a zoned sheet, metres are from the same paper origin at this zone’s own denominator. */
  scale_zone: count.max(SCALE_ZONE_LIMIT - 1).optional(),
  /** A length a card alone proposes (measure.ts ReviewExtent « proposed »): in no poste nor choice, and read by the rules once a person includes it; absent otherwise. */
  proposed: z.literal(true).optional(),
  /** Centreline segments x0, y0, x1, y1 in metres from the page's top-left corner. */
  segments_m: z.array(z.tuple([finite, finite, finite, finite])).max(VECTOR_GEOMETRY_LIMITS.segments),
  /** Room polygon, x, y pairs in metres. */
  polygon_m: z.array(finite).max(2 * VECTOR_GEOMETRY_LIMITS.polygon).nullable(),
  /** Extent of a room whose outline exceeds the storage budget, x0, y0, x1, y1 in page metres. */
  bounds_m: z.tuple([finite, finite, finite, finite]).optional(),
  /** What a filled room's floor leaves out inside its polygon (another room, a core), x, y pairs in metres (TI-677). */
  holes_m: z.array(z.array(finite).max(2 * VECTOR_GEOMETRY_LIMITS.holePoints)).max(VECTOR_GEOMETRY_LIMITS.holes).optional(),
  length_m: finite.nonnegative().nullable(),
  area_m2: finite.nonnegative().nullable(),
  /** Page metres to the common frame of the version (TI-664); null until computed. */
  transform: z.array(finite).length(6).nullable(),
}).strict();
export const StoredVectorItemGeometrySchema = VectorItemGeometrySchema.extend({
  /** Full room outline for scale checks when it is too dense to draw in the reader. */
  calibration_outline_m: z.array(calibrationCoordinate).max(2 * CALIBRATION_OUTLINE_POINTS).optional(),
});
export type VectorItemGeometry = z.infer<typeof StoredVectorItemGeometrySchema>;

const LEVEL = /(?:^|[^A-Z0-9])(RDC|R\+\d{1,2}|R-\d{1,2}|SS\d{1,2}|N\d{1,2})(?![A-Z0-9])/i;
const ZONE = /(?:^|[^A-Z0-9])(Z\d{1,2})(?![A-Z0-9])/i;

/**
 * Zone and level read in a file name (« Plan R+4 Z2.pdf »), the fallback before TI-663's page triage. Without a known
 * level, the one free level of the preparation scope the name prints as written (« DC_L00_PLB.pdf », TI-687); two
 * labels in one name leave the level empty, and a page without level is compared with no other.
 */
export function locationFromFileName(fileName: string, freeLevels: readonly string[] = []) {
  const name = fileName.normalize("NFC").replace(/\.pdf$/i, "");
  const printed = freeLevels.filter((label) => takeoffTextPrintsLevel(name, label));
  const level = LEVEL.exec(name)?.[1]?.toUpperCase() ?? (printed.length === 1 ? printed[0] : null);
  const zone = ZONE.exec(name)?.[1]?.toUpperCase() ?? null;
  return { zone, level, source: level || zone ? ("file_name" as const) : null };
}

function round(value: number, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** A text cut on whole characters to its bound (its JavaScript length), none kept none. */
const cutOrNull = (value: string | null | undefined, units: number) => value === null || value === undefined ? null : cutToCodeUnits(value, units);

/**
 * The page row of a reading, bounded: the classified groups (a class or legend candidates) first, then the longest;
 * with the summary of its Decisions classification when given.
 */
export function vectorPageRecord(reading: VectorPageReading, location: VectorPageRecord["location"], decisions?: VectorPageDecisions): VectorPageRecord {
  const classified = (group: VectorPageReading["groups"][number]) => (group.class !== null || group.candidates.length > 0 ? 1 : 0);
  const groups = [...reading.groups].sort((left, right) => classified(right) - classified(left) || right.length_pt - left.length_pt);
  return VectorPageRecordSchema.parse({
    schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION, reading_version: reading.version, mode: reading.mode, size_pt: reading.size_pt,
    rotate: reading.rotate, location,
    scale: {
      rule_version: reading.scale.rule_version, status: reading.scale.status, reason: cutOrNull(reading.scale.reason, 64), denominator: reading.scale.denominator,
      ...(reading.scale.zones && { zones: reading.scale.zones.map(zone => ({ ...zone,
        cotes: [...zone.cotes].sort((a, b) => Number(a.consistent) - Number(b.consistent)).slice(0, VECTOR_PAGE_LIMITS.cotes)
          .map(cote => ({ ...cote, text: cutToCodeUnits(cote.text, 40) })) })) }),
      ...(reading.scale.crossings && { crossings: reading.scale.crossings }),
      ...(reading.scale.pipes && { pipes: reading.scale.pipes }),
      // Texts are cut to their bounds: a long scale note never fails the page (the extraction keeps up to 500 characters).
      cartouche: reading.scale.cartouche === null ? null : { ...reading.scale.cartouche, text: cutToCodeUnits(reading.scale.cartouche.text, 120) },
      format: { cartouche: cutOrNull(reading.scale.format.cartouche, 40), page_mm: reading.scale.format.page_mm, matches: reading.scale.format.matches },
      // Keep at least one contradiction visible even when the page exceeds the display budget for dimensions.
      cotes: (reading.scale.calibration ? [...reading.scale.cotes].sort((a, b) => Number(a.consistent) - Number(b.consistent)) : reading.scale.cotes)
        .slice(0, VECTOR_PAGE_LIMITS.cotes).map((cote) => ({
          text: cutToCodeUnits(cote.text, 40), value_m: cote.value_m, measured_m: cote.measured_m, consistent: cote.consistent,
          ...(cote.delta_m !== undefined ? { delta_m: cote.delta_m } : {}),
          ...(reading.scale.calibration && cote.value_m > 0 ? { tolerance: cote.tolerance,
            tolerance_rate: dimensionTolerance(cote.value_m, parseCote(cote.text)?.unit_m ?? 0) / cote.value_m } : {}),
        })),
      calibration: reading.scale.calibration === null ? null : { ...reading.scale.calibration, source: cutToCodeUnits(reading.scale.calibration.source, 500) },
    },
    legend: [...new Set(reading.legend.entries.map((entry) => entry.network))].slice(0, VECTOR_PAGE_LIMITS.codes),
    detection: reading.detection,
    groups: groups.slice(0, VECTOR_PAGE_LIMITS.groups).map((group) => ({
      id: cutToCodeUnits(group.id, 120), class: group.class, source: group.source, confidence: group.confidence, candidates: group.candidates.slice(0, 8),
      length_pt: round(group.length_pt, 1), near_white: group.nearWhite, colors: group.colors.slice(0, 4),
      ...(group.proposal ? { proposal: cutToCodeUnits(group.proposal, 120) } : {}),
    })),
    groups_total: reading.groups.length,
    to_review: reading.counts.to_review,
    ...(hasDrawnLetters(reading.counts) && { drawn_letters: true }),
    ...(reading.networks?.scopeReviewNetworks && { scope_review_networks: reading.networks.scopeReviewNetworks }),
    labels: reading.networks ? {
      blocks: reading.networks.labels.blocks, attached: reading.networks.labels.attached,
      superposed: reading.networks.labels.superposed, incomplete: reading.networks.labels.incomplete,
    } : null,
    surfaces: reading.surfaces.slice(0, VECTOR_PAGE_LIMITS.surfaces).map((surface) => ({
      room: cutToCodeUnits(surface.room, 120), printed_m2: surface.printed_m2, polygon_m2: surface.polygon_m2, deviation: surface.deviation })),
    ...(decisions ? { decisions: { ...decisions, stop: decisions.stop === null ? null : { ...decisions.stop, message: cutToCodeUnits(decisions.stop.message, 300) } } } : {}),
  });
}

export type VectorItemRecord = {
  reviewExtent?: true;
  /** The item, as the worker inserts it into takeoff_items. */
  item: { designation: string; quantity: number; unit: string; confidence: number; evidence: string; category: string };
  /**
   * The doubts of the line (TI-749, vectors/doubts.ts), every one computed, retained or not: a length's and its
   * insulation's those of their total, a room's none. The worker writes them in `metadata.confidence`.
   */
  doubts: ConfidenceDoubtCode[];
  geometry: VectorItemGeometry;
  /** A room: the label and surface printed in it, carried to its rule inputs (TI-664), never persisted with the geometry. */
  room?: { label: string; printed_m2: number };
  /**
   * A network or its insulation: the notation its size is printed in, carried to its rule inputs (TI-683). The
   * geometry keeps the number alone; the designation and the rule inputs hold the size as printed.
   */
  notation?: SizeNotation | null;
};

const MATERIAL_LABELS: Record<string, string> = {
  "inox-316l": "Inox 316L", "inox-304l": "Inox 304L", inox: "Inox", pvc: "PVC", "pvc-pression": "PVC pression",
  multicouche: "multicouche", per: "PER", pehd: "PEHD", pp: "PP", cuivre: "cuivre", fonte: "fonte SMU",
  "acier-galvanise": "acier galvanisé", "acier-noir": "acier noir", acier: "acier",
};

/**
 * A measured length (network or insulation) as parts of at most
 * VECTOR_GEOMETRY_LIMITS.segments runs, of nearly equal counts, so that each
 * item's geometry holds every centreline its quantity counts. A part's length
 * is its runs' length, rounded on their running sum: the parts add up to the
 * measured length exactly, the last one ending on it. One part (the total
 * itself) up to the limit; a part under 1 cm gives no item, as a total.
 */
function lengthParts(runs: readonly NetworkRun[], length_m: number, denominator: number) {
  const count = Math.max(1, Math.ceil(runs.length / VECTOR_GEOMETRY_LIMITS.segments));
  const size = Math.ceil(runs.length / count);
  const parts: Array<{ runs: NetworkRun[]; length_m: number; quantity: number }> = [];
  let points = 0, reached = 0;
  for (let index = 0; index < count; index += 1) {
    const part = runs.slice(index * size, (index + 1) * size);
    for (const run of part) points += run.length_pt;
    const end = index === count - 1 ? length_m : round(pointsToMetres(points, denominator), 3);
    parts.push({ runs: part, length_m: round(end - reached, 3), quantity: round(round(end, 2) - round(reached, 2), 2) });
    reached = end;
  }
  return parts.filter((part) => part.quantity >= 0.01);
}

/** « (partie 2 sur 3) » in the evidence of a split length; nothing for a whole one. */
function partOf(index: number, count: number) {
  return count > 1 ? ` (partie ${index + 1} sur ${count})` : "";
}

/**
 * The items of a measurable page with their geometry: one per network,
 * material and DN (and its insulation when labelled), one per room polygon.
 * The same keys as vectorItems (items.ts), with the centrelines kept: a key
 * over VECTOR_GEOMETRY_LIMITS.segments centrelines is several items (lengthParts).
 * What a card proposes comes last, as in vectorItems.
 */
export function vectorItemRecords(reading: VectorPageReading, location: VectorPageRecord["location"]): VectorItemRecord[] {
  const pageDenominator = reading.scale.zones || reading.scale.reason === "ambiguous_scale" ? null : reading.scale.denominator ?? reading.scale.calibration?.denominator ?? null;
  if (reading.mode === "raster" || (pageDenominator === null && !reading.scale.zones)) return [];
  // The groups the length comes from: a model's proposal under its accepted confidence is not measured (isMeasuredNetwork), never named.
  // A model's groups first (Decisions, the local plan's), the least sure first: past the 64 named, the review still reads how the class was given.
  const decisionsFirst = (group: VectorPageReading["groups"][number]) => (isModelSource(group.source) ? group.confidence ?? 0 : 2);
  const groupsOf = (network: NetworkCode) => reading.groups
    .filter((group) => (group.class === network && isMeasuredNetwork(group)) || group.candidates.includes(network) || group.rest === network)
    .sort((left, right) => decisionsFirst(left) - decisionsFirst(right))
    .map((group) => cutToCodeUnits(group.id, 120)).slice(0, 64);
  const records: VectorItemRecord[] = [];
  for (const total of reading.networks?.totals ?? []) {
    if (total.length_m === null || total.length_m < 0.01) continue;
    const zone = total.scale_zone === undefined ? undefined : reading.scale.zones?.[total.scale_zone];
    const denominator = zone?.denominator ?? pageDenominator;
    if (denominator === null || (zone && zone.status !== "verified")) continue;
    const metres = (value: number) => pointsToGeometryMetres(value, denominator);
    const segmentOf = ({ segment }: NetworkRun): [number, number, number, number] =>
      [metres(segment.x0), metres(segment.y0), metres(segment.x1), metres(segment.y1)];
    const scale = zone ? `1/${denominator} · ${zone.title}` : `1/${round(denominator, 2)} (${reading.scale.status})`;
    const runs = totalRuns(reading.networks?.runs ?? [], total);
    // The doubts and confidence of vectorItems (items.ts), on every part of a split length and on its insulation.
    const doubts = vectorTotalDoubts(reading, total);
    const confidence = vectorLineConfidence(doubts, total.reviewExtent);
    const material = total.material ? MATERIAL_LABELS[total.material] ?? total.material : null;
    const size = total.dn === null ? null : printedSize(total.dn, total.notation);
    // A reading of before the notation was kept has none to carry: its sizes stay « DN n », read either way.
    const notation = total.notation === undefined ? {} : { notation: total.notation };
    const code = vectorNetworkName(total.network, total.subNetwork);
    const base = { ...(zone && { scale_zone: total.scale_zone }), network: total.network,
      ...(total.subNetwork !== undefined && { sub_network: total.subNetwork }), material: total.material, dn: total.dn, zone: location.zone, level: location.level,
      ...(total.reviewExtent === "proposed" && { proposed: true as const }),
      groups: total.proposedGroups?.map((id) => cutToCodeUnits(id, 120)).slice(0, 64) ?? groupsOf(total.network), polygon_m: null, area_m2: null, transform: null };
    const pipes = lengthParts(runs, total.length_m, denominator);
    pipes.forEach((part, index) => {
      const count = pipes.length > 1 ? part.runs.length : total.runs;
      records.push({
        ...(total.reviewExtent && { reviewExtent: true as const }),
        item: {
          designation: extentToCheck(total) ?? [code, material, size].filter(Boolean).join(" "),
          quantity: part.quantity, unit: "ml", category: isAirNetwork(total.network) ? AIR_DUCT_CATEGORY : VECTOR_NETWORK_CATEGORY, confidence,
          evidence: `Lecture vectorielle : ${runsEvidence(count, total.reviewExtent, `${partOf(index, pipes.length)}, échelle ${scale}.`)}${materialLegendEvidence(part.runs.find(run => run.materialLegend)?.materialLegend)}${heldSizesEvidence(part.runs, denominator)}${inheritedBranchEvidence(part.runs, denominator)}${bridgeEvidence(part.runs)}${proposalEvidence(total.reviewExtent)}`,
        },
        doubts: [...doubts],
        geometry: VectorItemGeometrySchema.parse({ schema_version: 1, kind: "network", ...base, segments_m: part.runs.map(segmentOf), length_m: part.length_m }),
        ...notation,
      });
    });
    const insulation = insulationDesignation(total);
    if (insulation) {
      const insulated = lengthParts(runs.filter((run) => run.insulated), total.insulated_m!, denominator);
      insulated.forEach((part, index) => records.push({
        ...(total.reviewExtent && { reviewExtent: true as const }),
        item: {
          designation: insulation, quantity: part.quantity, unit: "ml", category: VECTOR_INSULATION_CATEGORY, confidence,
          evidence: `Lecture vectorielle : tronçons dont le libellé indique un calorifuge${partOf(index, insulated.length)}, échelle ${scale}.${heldSizesEvidence(part.runs, denominator)}${inheritedBranchEvidence(part.runs, denominator)}${bridgeEvidence(part.runs)}${proposalEvidence(total.reviewExtent)}`,
        },
        doubts: [...doubts],
        geometry: VectorItemGeometrySchema.parse({ schema_version: 1, kind: "insulation", ...base, material: "calorifuge",
          segments_m: part.runs.map(segmentOf), length_m: part.length_m }),
        ...notation,
      }));
    }
  }
  // The rooms vectorItems measures (items.ts): the polygon area, never the printed surface, on the same page frame;
  // the rooms the page record keeps (VECTOR_PAGE_LIMITS.surfaces), never more.
  let calibrationOutlinePointsLeft = 4 * CALIBRATION_OUTLINE_POINTS;
  for (const surface of reading.surfaces.slice(0, VECTOR_PAGE_LIMITS.surfaces)) {
    if (surface.polygon_m2 === null || surface.polygon_m2 <= 0 || surface.outline === null) continue;
    const zone = surface.scale_zone === undefined ? undefined : reading.scale.zones?.[surface.scale_zone];
    const denominator = zone?.denominator ?? pageDenominator;
    if (denominator === null || (zone && zone.status !== "verified")) continue;
    const metres = (value: number) => pointsToGeometryMetres(value, denominator);
    const scale = zone ? `1/${denominator} · ${zone.title}` : `1/${round(denominator, 2)} (${reading.scale.status})`;
    const points = surface.outline.points;
    const polygon = points.length <= 2 * VECTOR_GEOMETRY_LIMITS.polygon ? points.map(metres) : null;
    let bounds: [number, number, number, number] | undefined;
    let calibrationOutline: number[] | undefined;
    if (polygon === null) {
      bounds = [points[0], points[1], points[0], points[1]];
      for (let i = 2; i < points.length; i += 2) {
        bounds[0] = Math.min(bounds[0], points[i]); bounds[1] = Math.min(bounds[1], points[i + 1]);
        bounds[2] = Math.max(bounds[2], points[i]); bounds[3] = Math.max(bounds[3], points[i + 1]);
      }
      if (reading.scale.calibration && points.length / 2 <= Math.min(CALIBRATION_OUTLINE_POINTS, calibrationOutlinePointsLeft) &&
          bounds.every(value => calibrationCoordinate.safeParse(metres(value)).success)) {
        calibrationOutline = points.map(metres);
        calibrationOutlinePointsLeft -= points.length / 2;
      }
    }
    const holes = polygon || calibrationOutline ? (surface.outline.holes ?? []).slice(0, VECTOR_GEOMETRY_LIMITS.holes)
      .filter((hole) => hole.length <= 2 * VECTOR_GEOMETRY_LIMITS.holePoints).map((hole) => hole.map(metres)) : [];
    records.push({
      item: {
        designation: `Surface « ${cutToCodeUnits(surface.room, 120)} »`,
        quantity: pricedSurfaceQuantity(surface, zone?.status ?? reading.scale.status)!, unit: "m2", ...surfaceWording(surface, scale),
        confidence: VECTOR_ITEM_CONFIDENCE.labelled,
      },
      doubts: [],
      geometry: StoredVectorItemGeometrySchema.parse({ schema_version: 1, kind: "surface", network: null, material: null, dn: null,
        ...(zone && { scale_zone: surface.scale_zone }),
        zone: location.zone, level: location.level, groups: [cutToCodeUnits(surface.outline.group, 120)], segments_m: [], polygon_m: polygon,
        ...(bounds ? { bounds_m: bounds.map(metres) } : {}), ...(calibrationOutline ? { calibration_outline_m: calibrationOutline } : {}),
        ...(holes.length > 0 ? { holes_m: holes } : {}), length_m: null, area_m2: surface.polygon_m2, transform: null }),
      room: { label: cutToCodeUnits(surface.room, 120), printed_m2: surface.printed_m2 },
    });
  }
  return [...records.filter(({ geometry }) => !geometry.proposed), ...records.filter(({ geometry }) => geometry.proposed)];
}

/** What a geometry weighs against the review's segment budget (read-contracts.ts): its centrelines, one edge per point of its room polygon. */
export function geometryWeight(geometry: { segments_m: readonly unknown[]; polygon_m: readonly unknown[] | null;
  holes_m?: ReadonlyArray<readonly unknown[]> }) {
  return geometry.segments_m.length + (geometry.polygon_m?.length ?? 0) / 2
    + (geometry.holes_m ?? []).reduce((sum, hole) => sum + hole.length / 2, 0);
}

/**
 * A job's vector items within what its review reads (geometries and segments, read-contracts.ts), in page order:
 * a page whose items would pass a limit keeps its record without its items, with the reason; the next pages may
 * still fit. The review never refuses a job (413) for the items its worker wrote.
 * What a card proposes takes what every page leaves, and is dropped alone, without an error: it costs no page its lines.
 */
export function budgetVectorItems<T extends { items: VectorItemRecord[]; error: string | null }>(pages: readonly T[],
  limits: { geometries: number; segments: number }): T[] {
  let geometries = 0, segments = 0;
  let calibrationPointsLeft = limits.segments;
  const weightOf = (records: readonly VectorItemRecord[]) => records.reduce((sum, record) => sum + geometryWeight(record.geometry), 0);
  const fits = (records: readonly VectorItemRecord[], weight: number) => geometries + records.length <= limits.geometries && segments + weight <= limits.segments;
  const measured = pages.map((page) => {
    const own = page.items.filter(({ geometry }) => !geometry.proposed);
    if (own.length === 0) return { ...page, items: own };
    const weight = weightOf(own);
    if (!fits(own, weight)) {
      return { ...page, items: [], error: `item_budget: ${own.length} geometries and ${weight} segments over the ${limits.geometries} `
        + `geometries and ${limits.segments} segments the review reads` };
    }
    geometries += own.length;
    segments += weight;
    const items = own.map(record => {
      const { calibration_outline_m, ...geometry } = record.geometry;
      if (!calibration_outline_m) return record;
      const points = calibration_outline_m.length / 2;
      if (points > calibrationPointsLeft) return { ...record, geometry };
      calibrationPointsLeft -= points;
      return record;
    });
    return { ...page, items };
  });
  return measured.map((page, index) => {
    const proposed = pages[index].items.filter(({ geometry }) => geometry.proposed), weight = weightOf(proposed);
    if (page.error !== null || !fits(proposed, weight)) return page;
    geometries += proposed.length;
    segments += weight;
    return { ...page, items: [...page.items, ...proposed] };
  });
}
