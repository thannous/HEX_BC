import { createHash } from "node:crypto";

import { scoredUnit } from "@/lib/takeoff/bench/item-keys";
import { MATERIALS, NETWORKS } from "@/lib/takeoff/trade-keys";
import { isSamePage, type TakeoffPageIdentity } from "@/lib/takeoff/page-contributions";
import { surfaceBasis, type SurfaceBasis } from "@/lib/takeoff/quantity-policy";
import { areaQuantityContexts, expectedSurfaceBasis, type AreaQuantityContext } from "@/lib/takeoff/rules/area-context";
import { buildingPerimeter } from "@/lib/takeoff/rules/coverage-perimeter";
import { planRevisionWarning, type PlanRevisionIssue } from "@/lib/takeoff/rules/plan-revisions";
import { DIAMETER_FAMILIES, findDiameterEntries, hasDiameterSeries, sameSizeWithoutSeries } from "@/lib/takeoff/diameters";
import { ZONE_OVERLAP_DIFFERENCE_LABELS } from "@/lib/takeoff/rules/labels";
import {
  NETWORK_DIAMETER_TABLE_VERSION,
  WRAPPING_MATERIALS,
  checkNetworkDiameter,
  findNetworkDiameterEntries,
  type ResolvedSize,
  type SizeCandidate,
} from "@/lib/takeoff/rules/network-diameters";
import { sizeReadings } from "@/lib/takeoff/rules/inputs";
import {
  REGISTRATION_VERSION,
  composeTranslations,
  confirmTranslation,
  registerPages,
  translation,
  type PageAnchors,
  type Registration,
} from "@/lib/takeoff/rules/registration";
import {
  ROOM_RULES_VERSION,
  AREA_PRINTED_RULE_VERSION,
  isBoxLabel,
  isBoxShape,
  polygonPoints,
  roomsOverlap,
  sharedArea,
} from "@/lib/takeoff/rules/rooms";
import type {
  NonObservableCause,
  TakeoffFrameTransform,
  TakeoffRuleCode,
  TakeoffRuleId,
  TakeoffRuleInputs,
  TakeoffRuleResult,
  ZoneOverlapDifference,
  ZoneOverlapPartner,
  ZoneOverlapPlan,
} from "@/lib/takeoff/rules/types";
import {
  ZONE_COVERAGE_VERSION,
  ZONE_OVERLAP_VERSION,
  CoverageCache,
  commonLength,
  coveredBy,
  isEnlargedPlan,
  lengthWithin,
  minCommonLength,
  pairShare,
  perimeterOf,
  restCoverage,
  restOf,
  settleCoverage,
  settlePair,
  stretchLength,
  stretchesWithin,
  uncoveredWithin,
  type Centreline,
  type DuplicatePair,
  type Perimeter,
  type RestLine,
  type Stretch,
} from "@/lib/takeoff/rules/zone-overlap";
import { removedForTarget, sameReductionTarget, type QuantityReduction, type QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import {
  hasOtherDuplicateReduction, hasUnattributedReduction, reductionDetails, stretchesOverlap, stretchKey,
} from "@/lib/takeoff/rules/guided-reductions";
import { isTakeoffAreaUnit, isTakeoffLengthUnit } from "@/lib/takeoff/units";
import { calibrationZone, type CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import { pointInRing, pointsToGeometryMetres, segmentEntersBox } from "@/lib/takeoff/vectors/geometry";
import { byText } from "@/lib/text/compare";

// Runs the fixed rules on the lines of one estimate version (TI-664): every
// job of the version, applied or not, so that a duplicate between two zones
// is seen from both jobs. Pure: the caller loads the lines and pages, then
// writes the results of the lines it may still change (jobs not applied).
// - An excluded line is no partner and never blocks: it is compared with
//   included lines only to show its own results (for the review), as they
//   would stand if it came back. A separate preview also compares automatically excluded vector alternatives,
//   without changing any retained quantity or included-line result.
// - Duplicates: a correction settles an isolated pair only; three lines or
//   more joined by pairs stay failed until each is excluded or accepted.
// - Copies read differently (TI-684): two lines of one kind drawn at one place
//   on two pages are a pair whatever their network, material and DN, unless
//   each has its copy of the same reading there; the partner says what differs.
// - Enlarged plans (TI-684, D14): a line whose copies are all on plans at a
//   finer scale yields to them; it settles what they draw of it by its own
//   reduction, in no group. The enlarged plans' lines fail with it until then.
// - Coverage (TI-684, D14: « le plan d'ensemble contrôle la couverture »): a
//   line of an overview fails zone_coverage for what it draws inside the
//   perimeter of an enlarged plan that draws its network, and that no line of
//   an enlarged plan draws, until that length is removed from it or the line
//   accepted (V). A rule of its own: the duplicate and the uncovered run of
//   one line are two failures.
// - A page measured again (TI-682, lot D): two readings of one plan page by two
//   takeoffs are no pair. The page decision of the application (« Pages déjà au
//   devis ») replaces or keeps the earlier measure; a line whose only copies are
//   on its own page read again passes (ZONE_OVERLAP_SAME_PAGE).
// - Versions: each result carries the version of its rule, which moves with
//   its thresholds or reference table.

export const TAKEOFF_RULE_VERSIONS: Record<TakeoffRuleId, number> = {
  dn_network: NETWORK_DIAMETER_TABLE_VERSION,
  zone_overlap: ZONE_OVERLAP_VERSION * 100 + REGISTRATION_VERSION,
  zone_coverage: ZONE_COVERAGE_VERSION * 100 + REGISTRATION_VERSION,
  plan_revision: 1,
  // 2 (TI-686 D9): V needs a coded reason and what was checked; a new version reopens every earlier V without them.
  scale_dimension: 2,
  area_printed: AREA_PRINTED_RULE_VERSION,
  room_overlap: ROOM_RULES_VERSION,
  closed_box: ROOM_RULES_VERSION,
  non_observable: 1,
};

export type RulePage = {
  key: string;
  job_id: string;
  /** Order of the page in the version (job creation, then page): the first page of a level is its common frame. */
  order: number;
  level: string | null;
  zone: string | null;
  /** The page's vector scale (TI-662), or null when no vector reading of the page exists. */
  scale: { status: "verified" | "format" | "calibrated" | "unverified"; reason: string | null;
    calibration?: { denominator: number; checks?: readonly CalibrationCheck[] } | null } | null;
  /** Its scale denominator, when measurable: the band of its drawing sets the smallest duplicate (minCommonLength). */
  denominator?: number | null;
  anchors: PageAnchors | null;
  /** The plan document and page this page reads (page-contributions.ts); null or absent when unknown. */
  identity?: TakeoffPageIdentity | null;
  revisionIssues?: readonly PlanRevisionIssue[];
};

export type RuleLine = {
  id: string;
  job_id: string;
  page_key: string | null;
  designation: string;
  unit: string;
  quantity: number;
  is_excluded: boolean;
  /** Automatically excluded vector alternative: compare its drawing without retaining its quantity. */
  unselected_vector?: boolean;
  /** A line of an applied job: compared, never written. */
  frozen: boolean;
  /** A user attested the line's current quantity with its category (TI-686 D12): a quantity to enter is entered. */
  quantity_entered?: boolean;
  /** Persisted lines always supply this, including historical lines with an empty list. */
  quantity_reductions?: readonly QuantityReduction[];
  /** Actual estimate line, assigned server-side from the DPGF links or a unique exact match. */
  quantity_line_key?: string;
  quantity_line_reference?: number;
  expected_surface_basis?: SurfaceBasis | null;
  inputs: TakeoffRuleInputs | null;
  /** Vector geometry in page metres (TI-662); a filled room's holes (TI-677): what its floor leaves out inside its polygon. */
  ambiguousCalibrationSource?: boolean;
  geometry: { segments_m: readonly Centreline[]; polygon_m: readonly number[] | null; holes_m?: ReadonlyArray<readonly number[]> | null;
    calibration_outline_m?: readonly number[]; bounds_m?: Perimeter; length_m: number | null; area_m2: number | null } | null;
};

export type LevelRegistration = {
  level: string;
  reference: string;
  page: string;
  registration: Registration | { status: "reference" };
};

export type RuleEvaluation = {
  results: Map<string, TakeoffRuleResult[]>;
  /** Transform of each page compared for duplicates (identity for the first page of its level), null when not registered. */
  transforms: Map<string, TakeoffFrameTransform | null>;
  registrations: LevelRegistration[];
};

function result(rule: TakeoffRuleId, status: "pass" | "fail", code: TakeoffRuleCode, reason: string, details?: TakeoffRuleResult["details"],
  acceptable = true): TakeoffRuleResult {
  return { rule, status, code, version: TAKEOFF_RULE_VERSIONS[rule], acceptable, reason, ...(details ? { details } : {}) };
}

function metres(value: number) {
  return `${value.toFixed(2).replace(".", ",")} m`;
}

function squareMetres(value: number) {
  return `${value.toFixed(2).replace(".", ",")} m²`;
}

function percent(value: number) {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1).replace(".", ",")} %`;
}

function networkLabel(network: string) {
  return network === "EUV" ? "EU/EV" : network;
}

function materialLabel(material: string) {
  return MATERIALS[material as keyof typeof MATERIALS]?.label ?? material;
}

/** A size in millimetres as a French text prints it (« 114,3 »). */
function millimetres(value: number) {
  return String(value).replace(".", ",");
}

/** « Ø 18 (DN nominal 15) »: a tube by its outer diameter, with the nominal DN its series derives from it. */
function tubeLabel(tube: SizeCandidate) {
  return `Ø ${millimetres(tube.od_mm)}${tube.nominal_dn === null ? "" : ` (DN nominal ${tube.nominal_dn})`}`;
}

/** « (Ø extérieur 22 mm, DN nominal 20) »: what a printed size resolved to, beside the size as printed. */
function resolvedLabel(size: ResolvedSize) {
  return `(Ø extérieur ${millimetres(size.od_mm)} mm${size.nominal_dn === null ? "" : `, DN nominal ${size.nominal_dn}`})`;
}

const COUNT_WORDS: Record<number, string> = { 2: "deux", 3: "trois", 4: "quatre" };

function dnNetwork(inputs: TakeoffRuleInputs): TakeoffRuleResult | null {
  if (inputs.kind !== "network") return null;
  if (inputs.material !== null && WRAPPING_MATERIALS.includes(inputs.material)) return null;
  if (inputs.network === null) {
    return result("dn_network", "fail", "DN_NETWORK_NETWORK_MISSING",
      "Réseau non lu (aucun ou deux) : la ligne ne se rattache à aucun triplet réseau, matériau et DN.",
      { network: null, material: inputs.material, dn: inputs.dn });
  }
  const network = inputs.network;
  const details = { network, material: inputs.material, dn: inputs.dn };
  let check = checkNetworkDiameter(network, inputs.material, inputs.dn);
  // A size is read as printed (TI-683). Only a vector size written before its notation was kept (« DN n » whatever the
  // plan printed) is read the other way too, when the first reading names no tube (sizeReadings).
  const [, outerReading] = sizeReadings(inputs);
  if (check.status === "dn_not_in_series" && outerReading) {
    const outer = checkNetworkDiameter(network, inputs.material, outerReading);
    // The tube keeps the size as stored: « Ø n » was never printed nor written for this line.
    if (outer.status === "compatible" || outer.status === "requires_justification") check = { ...outer, size: { ...outer.size, printed: inputs.dn as string } };
  }
  const name = `${networkLabel(network)} (${NETWORKS[network].label.toLowerCase()})`;
  // PE gas keeps its qualified installation requirement even when the diameter is missing or outside the series.
  // A stable code survives result bounding and is read identically by the UI, API and database trigger.
  if (network === "GAZ" && inputs.material === "pehd") {
    const diameter = check.status === "dn_missing" || check.status === "dn_ambiguous" ? " Diamètre non lu : système à préciser."
      : check.status === "dn_not_in_series" ? " Diamètre hors série : système à justifier." : "";
    return result("dn_network", "fail", "DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION",
      `PE gaz : justifier une pose enterrée à l’extérieur hors emprise du bâtiment, ou une remontée en façade jusqu’au raccord métal/plastique.${diameter}`, details);
  }
  switch (check.status) {
    case "blocked":
      return result("dn_network", "fail", "DN_NETWORK_MATERIAL_BLOCKED", check.reason, details, false);
    case "requires_justification":
      return result("dn_network", "fail", "DN_NETWORK_MATERIAL_REQUIRES_JUSTIFICATION", check.reason, { ...details, size: check.size });
    // The reason says the tube the printed size resolved to: its outer diameter and the nominal DN derived from it.
    case "compatible":
      return result("dn_network", "pass", "DN_NETWORK_COMPATIBLE",
        `${inputs.dn} en ${materialLabel(inputs.material as string).toLowerCase()} ${resolvedLabel(check.size)} compatible avec le réseau ${name}.`,
        { ...details, size: check.size });
    case "material_missing":
      return result("dn_network", "fail", "DN_NETWORK_MATERIAL_MISSING",
        `Matériau non lu : le DN ne peut pas être contrôlé pour le réseau ${name}.`, details);
    // D18b: the couple's condition stands beside the DN to fix. The code stays the same and a reason is no part of the
    // failure key; the keys change with the table version (v3, network-diameters.ts), not with this reason.
    case "dn_missing":
      return result("dn_network", "fail", "DN_NETWORK_DN_MISSING",
        `DN non lu (aucun ou deux) pour le réseau ${name}.${check.condition ? ` ${check.condition}` : ""}`, details);
    // TI-683: a size that names several tubes is no size read. Same code as a DN not read (« aucun ou deux »): the
    // line stays a quantity warning in TypeScript and SQL alike (quantity-review-policy.ts, takeoff_item_rule_blocked).
    // On a couple to justify the size is read and each of its tubes is in the series: whichever it is, the couple
    // still asks for its justification, so the line keeps that failure, which blocks until it is given.
    case "dn_ambiguous": {
      const count = COUNT_WORDS[check.candidates.length] ?? String(check.candidates.length);
      const tubes = `${inputs.dn} désigne ${count} tubes en ${materialLabel(inputs.material as string).toLowerCase()} : `
        + `${check.candidates.map(tubeLabel).join(" ou ")}. Préciser le diamètre extérieur pour le réseau ${name}.`;
      return check.condition
        ? result("dn_network", "fail", "DN_NETWORK_MATERIAL_REQUIRES_JUSTIFICATION", `${check.condition} ${tubes}`, { ...details, size_candidates: check.candidates })
        : result("dn_network", "fail", "DN_NETWORK_DN_MISSING", tubes, { ...details, size_candidates: check.candidates });
    }
    case "material_not_allowed":
      return result("dn_network", "fail", "DN_NETWORK_MATERIAL_NOT_ALLOWED",
        `${materialLabel(inputs.material as string)} n’est pas admis pour le réseau ${name}.`,
        { ...details, allowed_materials: [...check.allowed] });
    case "dn_not_in_series": {
      const standards = check.families.map((family) => DIAMETER_FAMILIES[family].standard).join(", ");
      return result("dn_network", "fail", "DN_NETWORK_DN_NOT_IN_SERIES",
        `${inputs.dn} n’existe pas en ${materialLabel(inputs.material as string).toLowerCase()}${standards ? ` (${standards})` : ""}.`
          + (check.condition ? ` ${check.condition}` : ""), details);
    }
  }
}

const CAUSE_LABELS: Record<NonObservableCause, string> = {
  vertical: "tronçon vertical", weld: "soudures", tap: "piquages", support: "supports", install_only: "pose seule",
  transport: "transport", service: "prestation",
};

function nonObservable(line: RuleLine, inputs: TakeoffRuleInputs): TakeoffRuleResult | null {
  if (inputs.non_observable === null) return null;
  const cause = inputs.non_observable;
  const details = { cause, model_quantity: inputs.model_quantity };
  // A quantity a user attested with what it rests on (TI-686 D12), even equal to the model's, is entered; a bare edit
  // is not. Verifying never settles it. The version stays 1: a line edited without a category fails again with a key
  // of its own, and V never accepted it.
  if (line.quantity_entered === true) {
    return result("non_observable", "pass", "NON_OBSERVABLE_ENTERED", `Quantité saisie (${CAUSE_LABELS[cause]}).`, details, false);
  }
  return result("non_observable", "fail", "NON_OBSERVABLE_TO_ENTER",
    `Quantité non observable sur le plan (${CAUSE_LABELS[cause]}) : à saisir, jamais proposée par la lecture.`, details, false);
}

function checkTouchesGeometry(geometry: RuleLine["geometry"], zone: NonNullable<CalibrationCheck["zone"]>, denominator: number) {
  if (!geometry) return false;
  const { x0, y0, x1, y1 } = calibrationZone(zone);
  const perimeter = [x0, y0, x1, y1].map(point => pointsToGeometryMetres(point, denominator)) as Perimeter;
  if (geometry.segments_m.length) return lengthWithin({ segments: geometry.segments_m }, [perimeter], 0) > 0;
  const [left, top, right, bottom] = perimeter;
  if (left >= right || top >= bottom) return false;

  const polygon = geometry.polygon_m ?? geometry.calibration_outline_m;
  if (!polygon) {
    if (geometry.area_m2 === null) return false;
    // A dense or historical contour may be unavailable. Its extent can prove
    // containment or disjointness. A partial overlap requires the full outline.
    const bounds = geometry.bounds_m;
    if (!bounds) return null;
    if (bounds[0] >= left && bounds[1] >= top && bounds[2] <= right && bounds[3] <= bottom) return true;
    if (bounds[0] >= right || bounds[1] >= bottom || bounds[2] <= left || bounds[3] <= top) return false;
    return null;
  }
  const box = { x0: left, y0: top, x1: right, y1: bottom };
  for (const ring of [polygon, ...(geometry.holes_m ?? [])]) {
    const points = polygonPoints(ring);
    if (points.length >= 3 && points.some(([x, y], i) => segmentEntersBox(x, y, ...points[(i + 1) % points.length], box))) return true;
  }
  // Without a boundary in the box interior, the centre decides whether it lies on the floor or in a hole.
  const centre = { x: (left + right) / 2, y: (top + bottom) / 2 };
  return pointInRing(centre, polygon, 0, polygon.length / 2) &&
    !(geometry.holes_m ?? []).some(ring => pointInRing(centre, ring, 0, ring.length / 2));
}

/** True for a dependent line and null when its saved floor cannot be located in the check's zone. */
export function calibrationCheckApplies(line: RuleLine, check: CalibrationCheck, denominator: number): boolean | null {
  return !line.ambiguousCalibrationSource && (check.zone === null || checkTouchesGeometry(line.geometry, check.zone, denominator));
}

function scaleDimension(line: RuleLine, page: RulePage | undefined): TakeoffRuleResult | null {
  const scale = page?.scale;
  if (!scale || line.inputs?.kind === "count") return null;
  const calibration = scale.calibration;
  const unit = scoredUnit(line.unit);
  const usesScale = calibration ? isTakeoffLengthUnit(line.unit) || isTakeoffAreaUnit(line.unit) || unit === "ml" || unit === "m2"
    : unit === "ml" || unit === "m2";
  if (!usesScale || (calibration && line.ambiguousCalibrationSource)) return null;
  const checks = calibration?.checks?.filter(check => !check.comparison.consistent &&
    calibrationCheckApplies(line, check, calibration.denominator) === true) ?? [];
  const pageMismatch = scale.status === "unverified" && scale.reason === "dimension_mismatch";
  if (checks.length > 0) {
    const key = createHash("sha256").update(checks.map(check => check.id).sort().join("|")).digest("hex");
    return result("scale_dimension", "fail", "SCALE_DIMENSION_MISMATCH",
      "Une seconde cote contredit la calibration utilisée pour cette mesure.",
      { scale_reason: "dimension_mismatch", scale_source: "calibration", quantity_context_key: key });
  }
  if (pageMismatch && (line.inputs || calibration)) {
    return result("scale_dimension", "fail", "SCALE_DIMENSION_MISMATCH",
      calibration ? "Une seconde cote contredit la calibration de cette feuille."
        : "Une cote de la page contredit l’échelle du cartouche : longueurs et surfaces de cette page ne sont pas fiables.",
      { scale_reason: scale.reason, ...(calibration ? { scale_source: "calibration" as const } : {}) });
  }
  if (!line.inputs) return null;
  return result("scale_dimension", "pass", "SCALE_DIMENSION_CONSISTENT",
    calibration ? "Aucune cote de contrôle applicable ne contredit la calibration." : "Aucune cote ne contredit l’échelle du cartouche.",
    { scale_reason: scale.reason });
}

function roomLabel(inputs: TakeoffRuleInputs) {
  return inputs.room ? `« ${inputs.room} »` : "la pièce";
}

function areaPrinted(line: RuleLine, inputs: TakeoffRuleInputs, context: AreaQuantityContext | undefined,
  page: RulePage | undefined): TakeoffRuleResult | null {
  if (inputs.kind !== "surface" || inputs.printed_m2 === null || inputs.printed_m2 === undefined || inputs.printed_m2 <= 0) return null;
  const printed = inputs.printed_m2;
  const measured = line.geometry?.area_m2 ?? inputs.model_quantity;
  const deviation = Math.round(((measured - printed) / printed) * 10_000) / 10_000;
  const printedBasis = surfaceBasis(inputs.room ?? "");
  const expectedBasis = expectedSurfaceBasis(line);
  // The basis the price line expects: the acceptance compares it with the basis the user recognizes to the printed
  // surface (TI-686 D9). It is already part of the compared context (quantity_context_key, area-context.ts), so copying
  // it here changes no key; the declared basis (retained_basis) enters neither.
  const details = { printed_m2: printed, measured_m2: measured, deviation,
    ...(expectedBasis ? { expected_basis: expectedBasis } : {}),
    ...(context ? { quantity_context_key: context.key } : {}) };
  if (!printedBasis || !expectedBasis) return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "Base de la surface imprimée ou de la prestation inconnue : confirmez la base avant de comparer les quantités.",
    { ...details, cause: "basis_unknown" });
  if (printedBasis !== expectedBasis || expectedBasis !== "net_floor") return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "La surface imprimée et le contour mesuré ne portent pas sur la même base : SHAB et sol net ne sont pas interchangeables.",
    { ...details, cause: "basis_mismatch" });
  if (!page?.scale || page.scale.status === "unverified") return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "Échelle non vérifiée : confirmez la mesure avant de comparer les surfaces.", { ...details, cause: "scale_unverified" });
  const policy = context?.policy;
  const text = `${squareMetres(measured)} mesurés pour ${squareMetres(printed)} imprimés dans ${roomLabel(inputs)} (${percent(deviation)}).`;
  return policy && !policy.requiresReview
    ? result("area_printed", "pass", "AREA_PRINTED_CONSISTENT", `Aire cohérente : ${text}`, details)
    : result("area_printed", "fail", "AREA_PRINTED_MISMATCH", `Aire différente de la surface imprimée : ${text}`, details);
}

function closedBox(line: RuleLine, inputs: TakeoffRuleInputs): TakeoffRuleResult | null {
  if (inputs.kind !== "surface") return null;
  // Nothing to read: no printed label and no contour (a surface the model proposed).
  if (!inputs.room && !line.geometry?.polygon_m) return null;
  if (inputs.room && isBoxLabel(inputs.room)) {
    return result("closed_box", "fail", "CLOSED_BOX_LABEL", `${roomLabel(inputs)} est une baignoire, un placard ou une gaine : pas une pièce.`);
  }
  const polygon = line.geometry?.polygon_m ? polygonPoints(line.geometry.polygon_m) : null;
  const area = line.geometry?.area_m2 ?? null;
  const printed = inputs.printed_m2 ?? null;
  if (polygon && area !== null && printed !== null && isBoxShape(polygon, area, printed)) {
    return result("closed_box", "fail", "CLOSED_BOX_SHAPE",
      `Le contour lu est une boîte de 4 côtés (${squareMetres(area)} pour ${squareMetres(printed)} imprimés) : pas ${roomLabel(inputs)}.`,
      { printed_m2: printed, measured_m2: area });
  }
  return result("closed_box", "pass", "CLOSED_BOX_NONE", "Le contour n’est ni une baignoire, ni un placard, ni une gaine.");
}

function roomOverlaps(lines: readonly RuleLine[], results: Map<string, TakeoffRuleResult[]>) {
  type Floor = { line: RuleLine; points: Array<[number, number]>; holes: Array<Array<[number, number]>>; area: number };
  const byPage = new Map<string, Floor[]>();
  for (const line of lines) {
    if (line.inputs?.kind !== "surface" || line.page_key === null || !line.geometry?.polygon_m) continue;
    const points = polygonPoints(line.geometry.polygon_m);
    if (points.length < 3) continue;
    // A filled floor's holes are not its floor: a room around another room does not overlap it (TI-677).
    const holes = (line.geometry.holes_m ?? []).map(polygonPoints).filter((hole) => hole.length >= 3);
    const entries = byPage.get(line.page_key) ?? [];
    entries.push({ line, points, holes, area: line.geometry.area_m2 ?? line.quantity });
    byPage.set(line.page_key, entries);
  }
  for (const entries of byPage.values()) {
    for (const entry of entries) {
      const overlaps: Array<{ id: string; area: number }> = [];
      for (const other of entries) {
        if (other === entry || other.line.is_excluded) continue;
        const shared = sharedArea(entry.points, other.points, entry.holes, other.holes);
        if (roomsOverlap(shared, entry.area, other.area)) overlaps.push({ id: other.line.id, area: shared });
      }
      const total = Math.round(overlaps.reduce((sum, overlap) => sum + overlap.area, 0) * 1000) / 1000;
      push(results, entry.line.id, overlaps.length === 0
        ? result("room_overlap", "pass", "ROOM_OVERLAP_NONE", "Aucune autre pièce de la page ne recouvre ce contour.")
        : result("room_overlap", "fail", "ROOM_OVERLAP",
          `Ce contour recouvre ${overlaps.length} autre${overlaps.length > 1 ? "s" : ""} pièce${overlaps.length > 1 ? "s" : ""} de la page sur ${squareMetres(total)}.`,
          { overlapping_item_ids: overlaps.map((overlap) => overlap.id), overlap_count: overlaps.length, overlap_m2: total }));
    }
  }
}

export type ZoneLine = RuleLine & { inputs: TakeoffRuleInputs; geometry: NonNullable<RuleLine["geometry"]>; page_key: string };

/**
 * Sizes a line's DN names, as entries of the diameter table (family and outer diameter), through the series its
 * material is read in on its network, as the DN rule reads them (TI-684: stainless drainage in NF EN 1124); a vector
 * size written before its notation was kept reads either way (sizeReadings, TI-683).
 */
function sizesOf(inputs: TakeoffRuleInputs): Set<string> {
  if (inputs.dn === null) return new Set();
  const { network, material } = inputs;
  const entries = sizeReadings(inputs).flatMap((size) => findNetworkDiameterEntries(size, network, material));
  return new Set(entries.map((entry) => `${entry.family}:${entry.od_mm}`));
}

/**
 * Two lines that may be one run: same kind and network, and one size: an entry in common, or the same printed DN.
 * A line whose material has no series (an insulation, no material) is compared by the size it prints, never through
 * the series of every material, where « DN 15 » and « DN 20 » meet.
 */
function sameRun(left: ZoneLine, right: ZoneLine, sizes: ReadonlyMap<string, Set<string>>) {
  if (left.inputs.kind !== right.inputs.kind || left.inputs.network !== right.inputs.network) return false;
  if (!hasDiameterSeries(left.inputs.material) || !hasDiameterSeries(right.inputs.material)) {
    const [l, r] = [left.inputs, right.inputs];
    if (l.dn === null || r.dn === null) return l.dn === r.dn;
    return l.dn === r.dn || sameSizeWithoutSeries({ printed: l.dn, entries: findDiameterEntries(l.dn, l.material) },
      { printed: r.dn, entries: findDiameterEntries(r.dn, r.material) });
  }
  const [a, b] = [sizes.get(left.id) ?? new Set<string>(), sizes.get(right.id) ?? new Set<string>()];
  if (a.size === 0 || b.size === 0) return a.size === 0 && b.size === 0 && left.inputs.dn === right.inputs.dn;
  return [...a].some((entry) => b.has(entry));
}

/** A material and its unspecified grade (« inox » beside « inox 316L ») do not contradict each other. */
const UNSPECIFIED_GRADES: Partial<Record<string, readonly string[]>> = {
  inox: ["inox-304l", "inox-316l"],
  acier: ["acier-noir", "acier-galvanise"],
};

/**
 * What two lines that are not one run (sameRun) read differently (TI-684): the network, the material (both read, and
 * neither the unspecified grade of the other), the size: two printed sizes that name no size in common (« DN 100 » and
 * « Ø 110 » of cast iron are one size, on two networks too). Never empty: two lines that are not one run differ.
 */
function readingDifferences(left: ZoneLine, right: ZoneLine, sizes: ReadonlyMap<string, Set<string>>): ZoneOverlapDifference[] {
  const differs: ZoneOverlapDifference[] = [];
  if (left.inputs.network !== right.inputs.network) differs.push("network");
  const [l, r] = [left.inputs.material, right.inputs.material];
  if (l !== null && r !== null && l !== r && !UNSPECIFIED_GRADES[l]?.includes(r) && !UNSPECIFIED_GRADES[r]?.includes(l)) differs.push("material");
  const named = sizes.get(right.id) ?? new Set<string>();
  if (left.inputs.dn !== right.inputs.dn && ![...(sizes.get(left.id) ?? [])].some((entry) => named.has(entry))) differs.push("dn");
  return differs.length > 0 ? differs : [l !== r ? "material" : "dn"];
}

/**
 * Two readings of one plan page by two takeoffs (TI-682, lot D): the page of page-contributions.ts, known by its plan
 * file, its content hash or its plan reference, and its page number. A file name alone, or a page number unknown, does
 * not prove it here: the pair would no longer be compared, and a real duplicate between two documents of one name would
 * pass. Nor do two zones read on the two pages (a revision that inserted a sheet). One takeoff reading a page twice is
 * not its own earlier measure: the page decision compares a takeoff with the others only, and Z1/Z2 stays the alarm.
 */
function readAgain(left: RulePage | undefined, right: RulePage | undefined) {
  if (!left?.identity || !right?.identity || left.job_id === right.job_id) return false;
  if (left.identity.page === null || right.identity.page === null) return false;
  if (left.zone && right.zone && left.zone.toUpperCase() !== right.zone.toUpperCase()) return false;
  const known = ({ document, page }: TakeoffPageIdentity): TakeoffPageIdentity => ({ document: { ...document, file_name: null }, page });
  return isSamePage(known(left.identity), known(right.identity));
}

/**
 * Registers the pages of one level: every two pages are registered when they can be, and pages joined by
 * registrations form a component, in the frame of its first page (job order). Two pages of two components have no
 * common frame. A component of one page is its own frame. `direct`: for two pages registered with each other, what
 * brings the second's metres into the first's frame; two such pages are compared through it, never through a path
 * of registrations by a third page, which may not close.
 */
function registerLevel(level: string, pages: readonly RulePage[]) {
  const ordered = [...pages].sort((left, right) => left.order - right.order || byText(left.key, right.key));
  const links = new Map<string, Array<{ page: string; dx: number; dy: number }>>(ordered.map((page) => [page.key, []]));
  const outcomes = new Map<string, Registration>();
  for (const [index, reference] of ordered.entries()) {
    for (const page of ordered.slice(index + 1)) {
      const outcome: Registration = reference.anchors && page.anchors
        ? registerPages(reference.anchors, page.anchors) : { status: "unregistered", reason: "no_anchor" };
      outcomes.set(`${reference.key}|${page.key}`, outcome);
      if (outcome.status !== "registered") continue;
      // A link from A to B carries what brings B's metres into A's frame: page + (dx, dy) is in the reference's
      // frame, the reference minus (dx, dy) in the page's.
      links.get(reference.key)?.push({ page: page.key, dx: outcome.dx, dy: outcome.dy });
      links.get(page.key)?.push({ page: reference.key, dx: -outcome.dx, dy: -outcome.dy });
    }
  }
  const transforms = new Map<string, TakeoffFrameTransform | null>();
  const component = new Map<string, string>();
  const registrations: LevelRegistration[] = [];
  for (const root of ordered) {
    if (component.has(root.key)) continue;
    component.set(root.key, root.key);
    transforms.set(root.key, translation(0, 0));
    if ((links.get(root.key) ?? []).length === 0) {
      // A page registered with no other page of its level: why, with the first page it was tried against.
      const reason = ordered.filter((page) => page.key !== root.key).map((page) =>
        outcomes.get(`${root.key}|${page.key}`) ?? outcomes.get(`${page.key}|${root.key}`)).find((entry) => entry !== undefined);
      registrations.push({ level, reference: root.key, page: root.key, registration: reason ?? { status: "unregistered", reason: "no_anchor" } });
      continue;
    }
    registrations.push({ level, reference: root.key, page: root.key, registration: { status: "reference" } });
    // Breadth first from the component's first page: each page in the frame of the page it was reached from.
    const queue = [root.key];
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const from = queue[cursor];
      for (const link of links.get(from) ?? []) {
        if (component.has(link.page)) continue;
        component.set(link.page, root.key);
        transforms.set(link.page, composeTranslations(translation(link.dx, link.dy), transforms.get(from) as TakeoffFrameTransform));
        const [first, second] = [from, link.page].sort((left, right) => ordered.findIndex((page) => page.key === left)
          - ordered.findIndex((page) => page.key === right));
        registrations.push({ level, reference: from, page: link.page, registration: outcomes.get(`${first}|${second}`) as Registration });
        queue.push(link.page);
      }
    }
  }
  const direct = new Map([...links].flatMap(([from, list]) => list.map(({ page, dx, dy }): [string, TakeoffFrameTransform] =>
    [JSON.stringify([from, page]), translation(dx, dy)])));
  return { transforms, component, registrations, direct };
}

/** Pages without lines of a level tried as overviews, in page order (each pair of them costs a registration). */
const OVERVIEWS_MAX = 8;

/**
 * Pairs of pages with lines that registration left in separate components, joined through the level's pages without
 * lines (TI-677: an overview printing both zones' texts). The overviews only propose: the translation composed
 * through them is confirmed on the two pages' own building lines (confirmTranslation), which refines it, so an
 * overview drawn slightly off scale never carries its error over. Pages already in one component keep their own
 * frames. `direct` holds each confirmed pair both ways, as registerLevel's `direct` does.
 */
function joinThroughOverviews(level: string, linePages: readonly RulePage[], registered: ReturnType<typeof registerLevel>,
  pages: ReadonlyMap<string, RulePage>) {
  const direct = new Map<string, TakeoffFrameTransform>();
  const registrations: LevelRegistration[] = [];
  const anchored = linePages.filter((page) => page.anchors !== null);
  const split = anchored.flatMap((left, index) => anchored.slice(index + 1)
    .filter((right) => registered.component.get(left.key) !== registered.component.get(right.key)).map((right) => [left, right] as const));
  if (split.length === 0) return { direct, registrations };
  const overviews = [...pages.values()].filter((page) => page.level === level && page.anchors !== null
    && !linePages.some((other) => other.key === page.key))
    .sort((left, right) => left.order - right.order || byText(left.key, right.key)).slice(0, OVERVIEWS_MAX);
  if (overviews.length === 0) return { direct, registrations };
  const through = registerLevel(level, [...anchored, ...overviews]);
  for (const [left, right] of split) {
    const [leftFrame, rightFrame] = [through.transforms.get(left.key), through.transforms.get(right.key)];
    if (through.component.get(left.key) !== through.component.get(right.key) || !leftFrame || !rightFrame) continue;
    // Right's metres into left's frame, through the overviews: x_left = x_right + (T_right − T_left).
    const outcome = confirmTranslation(left.anchors as PageAnchors, right.anchors as PageAnchors, rightFrame[4] - leftFrame[4],
      rightFrame[5] - leftFrame[5]);
    registrations.push({ level, reference: left.key, page: right.key, registration: outcome });
    if (outcome.status !== "registered") continue;
    direct.set(JSON.stringify([left.key, right.key]), translation(outcome.dx, outcome.dy));
    direct.set(JSON.stringify([right.key, left.key]), translation(-outcome.dx, -outcome.dy));
  }
  return { direct, registrations };
}

function zoneOverlaps(lines: readonly RuleLine[], pages: ReadonlyMap<string, RulePage>, results: Map<string, TakeoffRuleResult[]>) {
  const transforms = new Map<string, TakeoffFrameTransform | null>();
  const registrations: LevelRegistration[] = [];
  const eligible = lines.filter((line): line is ZoneLine => (line.inputs?.kind === "network" || line.inputs?.kind === "insulation")
    && line.inputs.network !== null && line.page_key !== null && (line.geometry?.segments_m.length ?? 0) > 0
    && (pages.get(line.page_key)?.level ?? null) !== null);
  const levels = new Map<string, ZoneLine[]>();
  for (const line of eligible) {
    const level = pages.get(line.page_key)?.level as string;
    levels.set(level, [...(levels.get(level) ?? []), line]);
  }
  for (const [level, levelLines] of [...levels.entries()].sort(([left], [right]) => byText(left, right))) {
    const levelPages = [...new Set(levelLines.map((line) => line.page_key))].map((key) => pages.get(key) as RulePage);
    if (levelPages.length < 2) {
      for (const line of levelLines) {
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_NONE",
          `Aucune autre page du niveau ${level} : aucun tronçon compté deux fois.`, { level }));
      }
      continue;
    }
    const registered = registerLevel(level, levelPages);
    // Two pages with lines left in separate components may be joined through pages without lines (an overview: TI-677).
    const joined = joinThroughOverviews(level, levelPages, registered, pages);
    registrations.push(...joined.registrations);
    registrations.push(...registered.registrations);
    // A page sharing no common frame with another page of its level has none to write.
    for (const page of levelPages) {
      const alone = !levelPages.some((other) => other.key !== page.key && registered.component.get(other.key) === registered.component.get(page.key));
      transforms.set(page.key, alone ? null : registered.transforms.get(page.key) ?? null);
    }

    // Pairs of lines that may be one run, on two pages: their common length.
    const pairs: DuplicatePair[] = [];
    // One coverage per line, partner and minimum, read by the pairs and by the length a line of a group shares.
    const coverage = new CoverageCache();
    // Two pages in one frame: through their own registration when they have one (the first page then is the frame),
    // otherwise in the frame of their component.
    const framesOf = (left: string, right: string): [TakeoffFrameTransform, TakeoffFrameTransform] => {
      const own = registered.direct.get(JSON.stringify([left, right])) ?? joined.direct.get(JSON.stringify([left, right]));
      return own ? [translation(0, 0), own]
        : [registered.transforms.get(left) as TakeoffFrameTransform, registered.transforms.get(right) as TakeoffFrameTransform];
    };
    const unregistered = new Set<string>();
    // Of each line, the lines of its own page read again by another takeoff that draw it too (readAgain): no pair.
    const twinsOf = new Map<string, ZoneLine[]>();
    const twins = (left: ZoneLine, right: ZoneLine) => {
      twinsOf.set(left.id, [...(twinsOf.get(left.id) ?? []), right]);
      twinsOf.set(right.id, [...(twinsOf.get(right.id) ?? []), left]);
    };
    const again = (left: ZoneLine, right: ZoneLine) => readAgain(pages.get(left.page_key), pages.get(right.page_key));
    const sizes = new Map(levelLines.map((line) => [line.id, sizesOf(line.inputs)]));
    const overlapLine = (line: ZoneLine) => ({ id: line.id, segments: line.geometry.segments_m });
    const minimumOf = (left: string, right: string) => minCommonLength([pages.get(left)?.denominator, pages.get(right)?.denominator]);
    const together = (left: string, right: string) => Boolean(registered.transforms.get(left) && registered.transforms.get(right))
      && (registered.component.get(left) === registered.component.get(right) || joined.direct.has(JSON.stringify([left, right])));
    for (const [index, left] of levelLines.entries()) {
      for (const right of levelLines.slice(index + 1)) {
        if (left.page_key === right.page_key || !sameRun(left, right, sizes)) continue;
        if (left.is_excluded && right.is_excluded) continue;
        if (!together(left.page_key, right.page_key)) {
          // Two lines that could be one run, on pages with no common frame: « zones non recalées », unless one page read again.
          if (again(left, right)) {
            twins(left, right);
            continue;
          }
          if (!right.is_excluded) unregistered.add(left.id);
          if (!left.is_excluded) unregistered.add(right.id);
          continue;
        }
        const [leftFrame, rightFrame] = framesOf(left.page_key, right.page_key);
        const overlap = commonLength(overlapLine(left), leftFrame, overlapLine(right), rightFrame, minimumOf(left.page_key, right.page_key), coverage);
        // Every stretch it keeps reaches the minimum: its length, rounded to the millimetre, may read just under it.
        if (overlap > 0) pairs.push({ left: left.id, right: right.id, overlap_m: overlap });
      }
    }
    // Copies read differently (TI-684): two lines of one kind that are not one run, drawn at one place on two pages.
    // Compared only where the plans share a frame: without one, nothing says they are drawn at one place (« zones non
    // recalées » stays for lines that could be one run). `differences`: what each such pair reads differently;
    // `contradicted`: of each line, the stretches the other draws, which the length a line of a group shares reads too.
    const differences = new Map<string, ZoneOverlapDifference[]>();
    const contradicted = new Map<string, Map<string, Stretch[]>>();
    const pairKey = (left: string, right: string) => JSON.stringify([left, right]);
    const linesOf = new Map<string, ZoneLine[]>();
    for (const line of levelLines) linesOf.set(line.page_key, [...(linesOf.get(line.page_key) ?? []), line]);
    const rank = new Map(levelLines.map((line, index) => [line.id, index]));
    for (const [index, leftPage] of levelPages.entries()) {
      for (const rightPage of levelPages.slice(index + 1)) {
        if (!together(leftPage.key, rightPage.key)) continue;
        const [lefts, rights] = [linesOf.get(leftPage.key) ?? [], linesOf.get(rightPage.key) ?? []];
        const compared = (left: ZoneLine, right: ZoneLine) => left.inputs.kind === right.inputs.kind
          && !(left.is_excluded && right.is_excluded) && !sameRun(left, right, sizes);
        const frames = framesOf(leftPage.key, rightPage.key);
        const minimum = minimumOf(leftPage.key, rightPage.key);
        // What a line of its own reading draws of a line on the other page: nothing unless each draws some of the
        // other, as for a pair. Read in the order of the pairs above (the level's lines), whose coverage is kept: a
        // twin that draws nothing of the line costs no second measure.
        const explained = (line: ZoneLine, twin: ZoneLine): Stretch[] => {
          const [first, second] = (rank.get(line.id) ?? 0) < (rank.get(twin.id) ?? 0) ? [line, twin] : [twin, line];
          const [firstFrame, secondFrame] = framesOf(first.page_key, second.page_key);
          const forward = coverage.of(overlapLine(first), firstFrame, overlapLine(second), secondFrame, minimum);
          if (forward.length === 0) return [];
          const backward = coverage.of(overlapLine(second), secondFrame, overlapLine(first), firstFrame, minimum);
          return backward.length === 0 ? [] : line === first ? forward : backward;
        };
        // A line less what the lines of its own reading draw of it on the other page, excluded or not (an exclusion
        // settles a quantity, the run is still drawn there): what is left has no copy of its reading on that page.
        const restsOf = (lines: readonly ZoneLine[], others: readonly ZoneLine[]) =>
          lines.map((line): RestLine => (others.some((candidate) => compared(line, candidate))
            ? restOf(overlapLine(line), others.filter((twin) => sameRun(line, twin, sizes)).flatMap((twin) => explained(line, twin)))
            : { id: line.id, segments: [], origin: [] }));
        const [leftRests, rightRests] = [restsOf(lefts, rights), restsOf(rights, lefts)];
        const forward = restCoverage(leftRests, frames[0], rightRests, frames[1], minimum, (left, right) => compared(lefts[left], rights[right]));
        if (forward.size === 0) continue;
        const backward = restCoverage(rightRests, frames[1], leftRests, frames[0], minimum, (right, left) => compared(lefts[left], rights[right]));
        for (const [left, byRight] of forward) {
          for (const [right, stretches] of byRight) {
            const back = backward.get(right)?.get(left) ?? [];
            const overlap = Math.min(stretchLength(stretches), stretchLength(back));
            if (!(overlap > 0)) continue;
            const [leftLine, rightLine] = [lefts[left], rights[right]];
            pairs.push({ left: leftLine.id, right: rightLine.id, overlap_m: overlap });
            differences.set(pairKey(leftLine.id, rightLine.id), readingDifferences(leftLine, rightLine, sizes));
            contradicted.set(leftLine.id, new Map(contradicted.get(leftLine.id) ?? []).set(rightLine.id, stretches));
            contradicted.set(rightLine.id, new Map(contradicted.get(rightLine.id) ?? []).set(leftLine.id, back));
          }
        }
      }
    }
    const byId = new Map(levelLines.map((line) => [line.id, line]));
    const revisionIssues = new Map<string, Set<PlanRevisionIssue>>();
    const rememberRevisionIssues = (line: ZoneLine, issues: readonly PlanRevisionIssue[]) => {
      if (issues.length === 0 || line.is_excluded) return;
      const remembered = revisionIssues.get(line.id) ?? new Set<PlanRevisionIssue>();
      for (const issue of issues) remembered.add(issue);
      revisionIssues.set(line.id, remembered);
    };
    // The pairs of one page read again are its twins, never a duplicate between zones (TI-682, lot D).
    const zonePairs = pairs.filter((pair) => {
      const [left, right] = [byId.get(pair.left) as ZoneLine, byId.get(pair.right) as ZoneLine];
      const leftPage = pages.get(left.page_key)!;
      const rightPage = pages.get(right.page_key)!;
      if ((leftPage.revisionIssues?.length || rightPage.revisionIssues?.length)
        && (isEnlargedPlan(leftPage.denominator, rightPage.denominator) || isEnlargedPlan(rightPage.denominator, leftPage.denominator))) {
        const issues = [...(leftPage.revisionIssues ?? []), ...(rightPage.revisionIssues ?? [])];
        rememberRevisionIssues(left, issues);
        rememberRevisionIssues(right, issues);
      }
      if (!again(left, right)) return true;
      twins(left, right);
      return false;
    });
    const differsOf = (line: string, other: string) => differences.get(pairKey(line, other)) ?? differences.get(pairKey(other, line));
    const pairsOf = new Map<string, Array<{ other: ZoneLine; overlap_m: number }>>();
    for (const pair of zonePairs) {
      for (const [id, other] of [[pair.left, pair.right], [pair.right, pair.left]]) {
        let bucket = pairsOf.get(id);
        if (!bucket) {
          bucket = [];
          pairsOf.set(id, bucket);
        }
        bucket.push({ other: byId.get(other) as ZoneLine, overlap_m: pair.overlap_m });
      }
    }
    const sharedStretches = (line: ZoneLine, other: ZoneLine) => {
      const [frame, otherFrame] = framesOf(line.page_key, other.page_key);
      return contradicted.get(line.id)?.get(other.id)
        ?? coverage.of(overlapLine(line), frame, overlapLine(other), otherFrame, minimumOf(line.page_key, other.page_key));
    };

    // Locate the portions that the enlarged plans miss before settling either rule. Both rules measure their
    // stretches along the original segments of the line, even when the pages register in different frames.
    const footprints = new Map<string, Perimeter[] | null>();
    const perimeters = new Map<string, readonly Perimeter[]>();
    const perimeterOn = (plan: RulePage, line: ZoneLine): readonly Perimeter[] => {
      const key = JSON.stringify([plan.key, line.inputs.kind, line.inputs.network]);
      const cached = perimeters.get(key);
      if (cached) return cached;
      if (!footprints.has(plan.key)) footprints.set(plan.key, buildingPerimeter(plan.anchors?.lines ?? []));
      const footprint = footprints.get(plan.key);
      const segments = (linesOf.get(plan.key) ?? []).filter((other) => other.inputs.kind === line.inputs.kind
        && other.inputs.network === line.inputs.network).flatMap((other) => other.geometry.segments_m);
      const bounds = footprint ? null : perimeterOf(segments);
      const perimeter = footprint
        ? (lengthWithin({ segments }, footprint, 0) >= minCommonLength([plan.denominator]) ? footprint : [])
        : bounds ? [bounds] : [];
      perimeters.set(key, perimeter);
      return perimeter;
    };
    type DetailFootprint = { plan: RulePage; perimeters: Perimeter[] };
    const uncoveredOn = (line: ZoneLine, enlarged: readonly DetailFootprint[]) => {
      if (enlarged.length === 0) return null;
      // The overview's is the coarser scale of each pair: one minimum for the line.
      const minimum = minCommonLength([pages.get(line.page_key)?.denominator]);
      const inside = enlarged.flatMap((entry) => entry.perimeters);
      if (lengthWithin(overlapLine(line), inside) < minimum) return null;
      const drawn = (pairsOf.get(line.id) ?? []).filter(({ other }) => enlarged.some((entry) => entry.plan.key === other.page_key))
        .flatMap(({ other }) => sharedStretches(line, other));
      return uncoveredWithin(overlapLine(line), drawn, inside, minimum);
    };
    type CoverageShape = { stretches: Stretch[]; key: string[] };
    const shapeOf = (line: ZoneLine, stretches: Stretch[] | null): CoverageShape | null =>
      stretches?.length ? { stretches, key: stretchKey(stretches, line.geometry.segments_m) } : null;
    const coverageKey = (line: ZoneLine, detailId: string, shape: CoverageShape) =>
      createHash("sha256").update(JSON.stringify([line.page_key, detailId, shape.key])).digest("hex");
    const proveCoverageDebits = (line: ZoneLine, saved: readonly Extract<QuantityReduction, { reason: "coverage" }>[],
      current: CoverageShape | null, enlarged: readonly DetailFootprint[], inactive: readonly DetailFootprint[]) => {
      const byDetail = new Map<string, CoverageShape | null>();
      const singleDetail = (detail: DetailFootprint) => {
        if (!byDetail.has(detail.plan.key)) byDetail.set(detail.plan.key, shapeOf(line, uncoveredOn(line, [detail])));
        return byDetail.get(detail.plan.key) ?? null;
      };
      const proved = new Set<Stretch[]>();
      for (const entry of saved) {
        // A replacement may reveal the same stretches. Hash with the original detail ID to prove their location,
        // without using the withdrawal to settle coverage for the replacement's different target.
        const matches = (shape: CoverageShape | null) => shape !== null && coverageKey(line, entry.detail_page_id, shape) === entry.geometry_key;
        let shape = matches(current) ? current : null;
        const oldDetail = inactive.find(({ plan }) => plan.key === entry.detail_page_id);
        if (!shape && oldDetail) {
          const previous = singleDetail(oldDetail);
          if (matches(previous)) shape = previous;
        }
        // With several details, their aggregate can differ from what a single detail reveals.
        if (!shape && enlarged.length > 1) {
          for (const detail of enlarged) {
            const candidate = singleDetail(detail);
            if (!matches(candidate)) continue;
            shape = candidate;
            break;
          }
        }
        if (!shape) return null;
        proved.add(shape.stretches);
      }
      return [...proved];
    };
    const uncoveredOf = new Map<string, number>();
    // Absent: no coverage debit. Null: at least one historical debit could not be located.
    const coverageDebits = new Map<string, Stretch[][] | null>();
    const open: Array<{ line: ZoneLine; length: number; concerned: RulePage[]; uncovered: Stretch[]; target: QuantityReductionTarget | null }> = [];
    for (const line of levelLines) {
      const savedCoverage = line.quantity_reductions?.filter((entry) => entry.reason === "coverage") ?? [];
      if (line.is_excluded) {
        if (savedCoverage.length > 0) coverageDebits.set(line.id, null);
        continue;
      }
      const own = pages.get(line.page_key) as RulePage;
      const inactiveDetails: DetailFootprint[] = [];
      // The enlarged plans that draw the line's network, each with its perimeter brought into the line's page metres.
      // Its own page read again by another takeoff at a finer scale is none (TI-682, lot D): its copies are no pair.
      const enlarged = levelPages.flatMap((plan) => {
        if (plan.key === own.key || readAgain(own, plan) || !isEnlargedPlan(plan.denominator, own.denominator) || !together(own.key, plan.key)) return [];
        const perimeters = perimeterOn(plan, line);
        if (perimeters.length === 0) return [];
        const [frame, planFrame] = framesOf(own.key, plan.key);
        const [dx, dy] = [planFrame[4] - frame[4], planFrame[5] - frame[5]];
        const projected = perimeters.map(([x0, y0, x1, y1]): Perimeter => [x0 + dx, y0 + dy, x1 + dx, y1 + dy]);
        const issues = [...(own.revisionIssues ?? []), ...(plan.revisionIssues ?? [])];
        if (issues.length > 0) {
          if (lengthWithin(overlapLine(line), projected) >= minCommonLength([own.denominator])) rememberRevisionIssues(line, issues);
          // A detail with a revision issue cannot drive coverage, but its recorded withdrawal still affects the quantity.
          if (savedCoverage.some((entry) => entry.detail_page_id === plan.key)) inactiveDetails.push({ plan, perimeters: projected });
          return [];
        }
        return [{ plan, perimeters: projected }];
      });
      const uncovered = uncoveredOn(line, enlarged);
      const length = uncovered ? stretchLength(uncovered) : 0;
      const concerned = uncovered && length > 0
        ? enlarged.filter((entry) => stretchesWithin(uncovered, entry.perimeters) > 0).map((entry) => entry.plan) : [];
      const shape = savedCoverage.length > 0 || concerned.length === 1 ? shapeOf(line, uncovered) : null;
      if (savedCoverage.length > 0) {
        coverageDebits.set(line.id, proveCoverageDebits(line, savedCoverage, shape, enlarged, inactiveDetails));
      }
      if (!uncovered) continue;
      if (!(length > 0)) {
        push(results, line.id, result("zone_coverage", "pass", "ZONE_COVERAGE_COMPLETE",
          `Tronçons de cette ligne situés dans le périmètre des plans agrandis du niveau ${level} : tous y sont dessinés.`, { level }));
        continue;
      }
      uncoveredOf.set(line.id, length);
      const target: QuantityReductionTarget | null = concerned.length === 1 && shape ? {
        reason: "coverage", detail_page_id: concerned[0].key, geometry_key: coverageKey(line, concerned[0].key, shape),
      } : null;
      open.push({ line, length, uncovered, concerned, target });
    }
    const legacyReduction = (line: ZoneLine) => line.quantity_reductions === undefined
      ? Math.max(0, (line.geometry.length_m ?? line.inputs.model_quantity) - line.quantity) : 0;
    const coverageConflictsWith = (line: ZoneLine, other: ZoneLine) => {
      const debits = coverageDebits.get(line.id);
      if (!debits) return debits === null;
      const shared = sharedStretches(line, other);
      return debits.some((stretches) => stretchesOverlap(stretches, shared));
    };
    const duplicateKeys = new Map<string, string>();
    const duplicateTarget = (line: ZoneLine, other: ZoneLine): QuantityReductionTarget => {
      const ordered = byText(line.id, other.id) <= 0 ? [line, other] : [other, line];
      const pair = pairKey(ordered[0].id, ordered[1].id);
      let key = duplicateKeys.get(pair);
      if (!key) {
        const geometries = ordered.map((entry, index) => {
          const partner = ordered[1 - index];
          return [entry.page_key, stretchKey(sharedStretches(entry, partner), entry.geometry.segments_m)];
        });
        key = createHash("sha256").update(JSON.stringify(geometries)).digest("hex");
        duplicateKeys.set(pair, key);
      }
      return { reason: "duplicate", partner_item_id: other.id, geometry_key: key };
    };
    const duplicateReduction = (line: ZoneLine, other: ZoneLine) => {
      if (line.quantity_reductions === undefined) return legacyReduction(line);
      const removed = removedForTarget(line.quantity_reductions, duplicateTarget(line, other));
      // Only a disjoint coverage withdrawal lets this duplicate debit prove which metres were removed.
      return removed > 0 && coverageConflictsWith(line, other) ? 0 : removed;
    };
    const duplicateConflictWith = (line: ZoneLine, uncovered: readonly Stretch[]) => {
      for (const entry of line.quantity_reductions ?? []) {
        if (entry.reason !== "duplicate") continue;
        const pair = pairsOf.get(line.id)?.find(({ other }) => other.id === entry.partner_item_id);
        if (!pair || !sameReductionTarget(entry, duplicateTarget(line, pair.other))) return "unproven";
        if (stretchesOverlap(uncovered, sharedStretches(line, pair.other))) return "overlap";
      }
      return null;
    };
    // An excluded line counts nothing: only included lines are the other side of a pair.
    const partnersOf = (id: string) => (pairsOf.get(id) ?? []).filter(({ other }) => !other.is_excluded);
    // Enlarged plans (TI-684, D14: « à indice cohérent, le détail agrandi fait foi dans son périmètre »). A line
    // yields when every included line that draws it again is on an enlarged plan of its page: the correction is then
    // its own, whatever those lines settle between them, and it joins no group. It never yields when it is applied (it
    // is never called to change: the pair stays with the current line, as with any applied partner), when it has a
    // copy on a plan of its own scale or a coarser one (it settles as before), or when it could be one run with a line
    // of a page that shares no frame (« zones non recalées » is then its result, and nothing would carry the pair).
    // Read on included lines only: an excluded line is shown as it would stand if it came back.
    const enlarges = (detail: ZoneLine, overview: ZoneLine) => {
      const finest = pages.get(detail.page_key);
      const coarsest = pages.get(overview.page_key);
      return !finest?.revisionIssues?.length && !coarsest?.revisionIssues?.length
        && isEnlargedPlan(finest?.denominator, coarsest?.denominator);
    };
    const yielding = new Map<string, boolean>();
    const yieldsAlone = (line: ZoneLine) => !line.frozen && !unregistered.has(line.id) && partnersOf(line.id).every(({ other }) => enlarges(other, line));
    // A page read again (TI-682, lot D) yields with all its included readings or not at all: an applied first reading never
    // yields, and the second yielding alone would let a reduction of the enlarged plan and of the second reading both pass,
    // the run counted nowhere once the second replaces the first. They then stay in one group, as before.
    const yields = (line: ZoneLine) => {
      if (!yielding.has(line.id)) {
        yielding.set(line.id, yieldsAlone(line) && (twinsOf.get(line.id) ?? []).every((twin) => twin.is_excluded || yieldsAlone(twin)));
      }
      return yielding.get(line.id) as boolean;
    };
    /** What the other line of a pair is to this one: on the enlarged plan this line yields to, on the overview that yields to this line, or neither. */
    const planOf = (line: ZoneLine, other: ZoneLine): ZoneOverlapPlan | undefined =>
      enlarges(other, line) && yields(line) ? "enlarged" : enlarges(line, other) && yields(other) ? "overview" : undefined;
    // The partners a line settles with as before: neither plan prevails.
    const peersOf = (line: ZoneLine) => partnersOf(line.id).filter(({ other }) => planOf(line, other) === undefined);
    // What partners cover of a line: with each partner, its continuous stretches of at least that pair's minimum; with
    // a copy read differently, the stretches no line of the same reading explains.
    const coveredOf = (line: ZoneLine, partners: readonly ZoneLine[]) => coveredBy(overlapLine(line),
      partners.filter((other) => !contradicted.get(line.id)?.has(other.id)).map((other) => ({ line: overlapLine(other),
        frames: framesOf(line.page_key, other.page_key), minimum: minimumOf(line.page_key, other.page_key) })), coverage,
      partners.flatMap((other) => contradicted.get(line.id)?.get(other.id) ?? []));
    // Groups of duplicates: included lines joined by pairs.
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      let root = id;
      while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string;
      if (root !== id) parent.set(id, root);
      return root;
    };
    for (const pair of zonePairs) {
      const [leftLine, rightLine] = [byId.get(pair.left) as ZoneLine, byId.get(pair.right) as ZoneLine];
      // A line that yields to an enlarged plan is in no group: its pairs are its own to settle.
      if (leftLine.is_excluded || rightLine.is_excluded || planOf(leftLine, rightLine) !== undefined) continue;
      const [left, right] = [find(pair.left), find(pair.right)];
      if (left !== right) parent.set(left, right);
    }
    const groupSize = new Map<string, number>();
    for (const line of levelLines) {
      if (!line.is_excluded && peersOf(line).length > 0) groupSize.set(find(line.id), (groupSize.get(find(line.id)) ?? 0) + 1);
    }
    /**
     * A line's group and whether it is counted once. A reduction says how much a line removed, never where: it settles
     * an isolated pair (settlePair), never a group of three lines or more, whose lines stay failed until each is
     * excluded or accepted; `overlap_m` is then what other lines draw of the line. An excluded line is shown as it
     * would stand if it came back, with its partners and their groups.
     */
    type Entry = ReturnType<typeof partnersOf>[number];
    const peerOutcome = (line: ZoneLine, partners: readonly Entry[]) => {
      const roots = new Set(partners.map(({ other }) => find(other.id)));
      const size = line.is_excluded ? 1 + [...roots].reduce((sum, root) => sum + (groupSize.get(root) ?? 1), 0) : groupSize.get(find(line.id)) ?? 1;
      if (size === 2) {
        const [{ other, overlap_m }] = partners;
        return { size, ...settlePair(overlap_m, [duplicateReduction(line, other), duplicateReduction(other, line)]) };
      }
      return { size, settled: false, deficit_m: coveredOf(line, partners.map(({ other }) => other)) };
    };
    /**
     * A line that yields removes what the enlarged plans draw of it: the union of what they draw, by its own reduction
     * alone (theirs may settle the pairs they form between them, and a reduction never says where). With a single
     * enlarged line that has no other copy, the pair settles as any pair: either reduction removes the common length
     * (a detail reduced before its job was applied still counts). `returning`: an excluded line of an enlarged plan,
     * shown as it would stand if it came back.
     */
    const yielded = new Map<string, ReturnType<typeof settlePair>>();
    const isolatedPartner = (line: ZoneLine, partners: readonly Entry[]) => partners.length === 1
      && partnersOf(partners[0].other.id).every(({ other }) => other.id === line.id);
    /** What the enlarged plans draw of a line that yields, and the reduction its single partner without other copy carries. */
    const yieldTerms = (line: ZoneLine, partners: readonly Entry[]) => {
      const [first] = partners;
      return { drawn: partners.length === 1 ? first.overlap_m : coveredOf(line, partners.map(({ other }) => other)),
        own: partners.length === 1 ? duplicateReduction(line, first.other) : legacyReduction(line),
        carried: isolatedPartner(line, partners) ? duplicateReduction(first.other, line) : 0 };
    };
    const yieldOf = (line: ZoneLine, returning?: Entry) => {
      const cached = returning ? undefined : yielded.get(line.id);
      if (cached) return cached;
      const { drawn, own, carried } = yieldTerms(line, returning ? [...partnersOf(line.id), returning] : partnersOf(line.id));
      const outcome = settlePair(drawn, [own, carried]);
      if (!returning) yielded.set(line.id, outcome);
      return outcome;
    };
    const duplicateDetails = (line: ZoneLine, partners: readonly Entry[]) => {
      const other = partners.length === 1 ? partners[0].other : null;
      const target = other ? duplicateTarget(line, other) : null;
      const partnerTarget = other ? duplicateTarget(other, line) : null;
      // The other line may already have removed this length. A targeted debit still requires review
      // if either target changed, or a detail's withdrawal is no longer credited to an isolated pair.
      const uncertain = hasUnattributedReduction(line) || partners.some((partner) => hasUnattributedReduction(partner.other))
        || partners.some(({ other }) => coverageConflictsWith(line, other) || coverageConflictsWith(other, line))
        || (other !== null && target !== null && partnerTarget !== null && (
          hasOtherDuplicateReduction(line, target) || hasOtherDuplicateReduction(other, partnerTarget)
          || (yields(line) && !isolatedPartner(line, partners) && removedForTarget(other.quantity_reductions ?? [], partnerTarget) > 0)
        ));
      const reduction = !uncertain && target ? reductionDetails(line, target) : {};
      // With only this pair on both sides, the overview (or either at equal scale) owes the same common length
      // whether the detail has priority or the pair is treated as an ordinary overlap.
      const revisionIndependent = reduction.reduction_target && other
        && partnersOf(line.id).length === 1 && isolatedPartner(line, partners)
        && !isEnlargedPlan(pages.get(line.page_key)?.denominator, pages.get(other.page_key)?.denominator);
      return { duplicate_reduction_uncertain: uncertain, ...reduction,
        ...(revisionIndependent ? { duplicate_revision_independent: true as const } : {}) };
    };

    for (const line of levelLines) {
      const zone = pages.get(line.page_key)?.zone ?? null;
      if (unregistered.has(line.id)) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_UNREGISTERED",
          `Zones non recalées : les plans du niveau ${level} ne se superposent pas de façon fiable, un tronçon peut y être compté deux fois.`,
          { level }));
        continue;
      }
      const all = partnersOf(line.id);
      if (all.length === 0 && (twinsOf.get(line.id) ?? []).some((other) => !other.is_excluded)) {
        // Its only copies are on its own page read again by another takeoff (an excluded one counts nothing).
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_SAME_PAGE",
          `Même page de plan lue par un autre métré de la version : ce n’est pas un doublon entre zones. À l’application, « Pages déjà au devis » remplace la mesure précédente ou garde les deux.`,
          { level }));
        continue;
      }
      if (all.length === 0) {
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_NONE",
          `Aucun tronçon commun avec une autre page du niveau ${level}.`, { level }));
        continue;
      }
      const listed = (entries: readonly Entry[], resolved: boolean): ZoneOverlapPartner[] => entries.map(({ other, overlap_m }) => {
        const [differs, plan] = [differsOf(line.id, other.id), planOf(line, other)];
        return { item_id: other.id, job_id: other.job_id, zone: pages.get(other.page_key)?.zone ?? null, designation: other.designation,
          overlap_m, resolved, ...(differs ? { differs } : {}), ...(plan ? { plan } : {}) };
      }).sort((left, right) => right.overlap_m - left.overlap_m || byText(left.item_id, right.item_id));
      const described = (entries: readonly ZoneOverlapPartner[]) => entries.map((partner) =>
        `${metres(partner.overlap_m)} avec « ${partner.designation} »${partner.zone ? ` (${partner.zone})` : ""}${
          partner.differs ? `, lu autrement (${partner.differs.map((difference) => ZONE_OVERLAP_DIFFERENCE_LABELS[difference]).join(", ")})` : ""}`).join(", ");
      const zonesOf = (entries: readonly ZoneOverlapPartner[]) => entries.map((partner) => partner.zone ?? "une autre page").join(", ");
      const checkQuantities = "Un retrait peut déjà couvrir cette longueur. Vérifiez les quantités des lignes concernées.";
      if (yields(line)) {
        // Every copy of the line is on an enlarged plan, which prevails: the line carries the correction.
        const outcome = yieldOf(line);
        const partners = listed(all, outcome.settled);
        if (outcome.settled) {
          push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_RESOLVED",
            `Longueur commune avec le plan agrandi (${zonesOf(partners)}) déjà retirée.`, { level, partners }));
        } else {
          const reduction = duplicateDetails(line, all);
          push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
            `Tronçon du plan d’ensemble dessiné aussi sur un plan agrandi du niveau ${level} : ${described(partners)}. ${reduction.duplicate_reduction_uncertain
              ? checkQuantities : `Le plan agrandi fait foi dans son périmètre : cette ligne garde encore ${metres(outcome.deficit_m)} qu’il dessine, retirez cette longueur de cette ligne, ou excluez-la si elle est entièrement en double.`}${
              partners.some((partner) => partner.differs) ? " Pour une copie lue autrement, la lecture du plan agrandi fait foi ; si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée." : ""}`,
            { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
        }
        continue;
      }
      // The line's peers settle with it as before. Its copies on an overview that yields to it are that overview's to
      // remove: the line fails with them until then (a duplicate never settles by itself), and names only what is open.
      const included = all.filter(({ other }) => planOf(line, other) === undefined);
      const yieldTo = (entry: Entry) => yieldOf(entry.other, line.is_excluded ? { other: line, overlap_m: entry.overlap_m } : undefined);
      const pending = all.filter((entry) => planOf(line, entry.other) === "overview" && !yieldTo(entry).settled);
      const outcome = included.length > 0 ? peerOutcome(line, included) : { size: 1, settled: true, deficit_m: 0 };
      if (outcome.settled && pending.length === 0) {
        const partners = listed(all, true);
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_RESOLVED", included.length === all.length
          ? `Longueur commune avec ${zonesOf(partners)} déjà retirée par les réductions des deux lignes.`
          : `Longueur commune avec ${zonesOf(partners)} déjà retirée.`, { level, partners }));
        continue;
      }
      if (outcome.settled) {
        const partners = listed(pending, false);
        const [first] = pending;
        const drawn = pending.length === 1 ? Math.min(first.overlap_m, yieldTo(first).deficit_m) : coveredOf(line, pending.map(({ other }) => other));
        const { duplicate_reduction_uncertain } = duplicateDetails(line, pending);
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné aussi sur le plan d’ensemble du niveau ${level} : ${described(partners)}. ${duplicate_reduction_uncertain
            ? checkQuantities : "Ce plan agrandi fait foi dans son périmètre : la longueur commune se retire de la ligne du plan d’ensemble, pas de celle-ci."}${
            partners.some((partner) => partner.differs) ? " Pour une copie lue autrement, la lecture de ce plan fait foi ; si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée." : ""}`,
          { level, partners, partner_count: partners.length, overlap_m: drawn, duplicate_reduction_uncertain }));
        continue;
      }
      const peers = listed(included, false);
      const partners = [...peers, ...listed(pending, false)];
      const reduction = duplicateDetails(line, included);
      const where = described(peers);
      const readDifferently = peers.some((partner) => partner.differs);
      const overviews = pending.length > 0 ? ` Sa copie sur le plan d’ensemble (${described(listed(pending, false))}) se retire de la ligne du plan d’ensemble.` : "";
      if (outcome.size === 2 && reduction.duplicate_reduction_uncertain) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné au même endroit sur une autre page du niveau ${level} : ${where}. ${checkQuantities}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else if (outcome.size === 2 && readDifferently) {
        // One run counted twice with a wrong reading, or two pipes drawn over each other: the rule cannot tell.
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné au même endroit sur une autre page du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}. Si c’est le même tronçon, la version compte encore ${metres(outcome.deficit_m)} deux fois et l’une des deux lectures est fausse : ${included[0].other.frozen && !line.frozen
            ? `retirez cette longueur de cette ligne (« ${included[0].other.designation} » est dans un job appliqué), ou excluez-la si elle est mal lue.`
            : "retirez cette longueur d’une des lignes, ou excluez la ligne mal lue."} Si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée.${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else if (outcome.size === 2) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon compté aussi sur une autre page du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}. La version compte encore ${metres(outcome.deficit_m)} deux fois : ${included[0].other.frozen && !line.frozen
            ? `retirez cette longueur de cette ligne (« ${included[0].other.designation} » est dans un job appliqué), ou excluez-la si elle est entièrement en double.`
            : "retirez cette longueur d’une des lignes, ou excluez une ligne entièrement en double."}${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné aussi sur d’autres pages du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}, soit ${metres(outcome.deficit_m)} de cette ligne. ${outcome.size} lignes se recouvrent : une correction de quantité ne règle pas un groupe de plus de deux lignes. ${reduction.duplicate_reduction_uncertain
            ? checkQuantities : "Excluez chaque ligne entièrement en double, ou acceptez (V) chaque ligne une fois vérifiée."}${
            readDifferently ? " Une copie lue autrement est soit le même tronçon mal lu, soit un autre tuyau dessiné au même endroit." : ""}${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, group_size: outcome.size,
            duplicate_reduction_uncertain: reduction.duplicate_reduction_uncertain }));
      }
    }

    // Coverage (TI-684, D14: « le détail agrandi fait foi dans son périmètre, et le plan d'ensemble contrôle la
    // couverture »). A line of an overview is read against the enlarged plans of its page that share its frame:
    // - a recognizable building outline bounds each network drawn within it, including excluded lines. If the
    //   registration anchors cannot establish an outline, use the historical bounds of the network;
    // - what the enlarged plans draw of the line: its copies there, of its reading or read differently, excluded or
    //   not (an exclusion settles a quantity, the run is still drawn);
    // - what is left inside the perimeters is a run the enlarged plan does not draw: one its reading missed, or a copy
    //   drawn too far from its twin for a duplicate. The line fails until its own targeted reduction removes that length
    //   or until it is accepted. An old untargeted reduction is counted past what its duplicates take of it;
    // - an excluded line counts nothing and has no result (two excluded lines are not compared: what the enlarged plan
    //   draws of it would not be whole).
    /**
     * What the duplicates of a line take of its reduction, and whether another line's reduction settled part of them:
     * - a line that yields: what the enlarged plans draw of it, less what its single partner without other copy removed;
     * - its copy on an overview that yields to it: nothing, unless they are two lines alone (either reduction then
     *   settles the pair: the line owes what the overview's did not remove);
     * - an isolated pair of peers: the common length less what the other line removed;
     * - « what the other line removed » is its reduction past its own uncovered run (`credit`);
     * - a group of three lines or more, which no reduction settles: all its peers draw of the line.
     */
    // What the other line of a pair removed of it: its reduction past its own uncovered run, which it pays first. Two
    // lines never each count the other's whole reduction (both would settle with too little removed).
    const credit = (other: ZoneLine) => Math.max(0, legacyReduction(other) - (uncoveredOf.get(other.id) ?? 0));
    const owedBy = (line: ZoneLine): { owed: number; shared: boolean } => {
      const partners = partnersOf(line.id);
      if (partners.length === 0) return { owed: 0, shared: false };
      const shareOf = ({ other, overlap_m }: Entry) => ({ owed: pairShare(overlap_m, credit(other)), shared: credit(other) > 0 });
      if (yields(line)) {
        const { drawn, carried } = yieldTerms(line, partners);
        // `carried`: the reduction of its single partner without other copy, the only one that counts for the pair.
        return carried > 0 ? shareOf({ other: partners[0].other, overlap_m: drawn }) : { owed: drawn, shared: false };
      }
      const peers = peersOf(line);
      if (peers.length === 0) {
        const alone = partners.length === 1 && partnersOf(partners[0].other.id).length === 1;
        return alone ? shareOf(partners[0]) : { owed: 0, shared: false };
      }
      if (peers.length === 1 && groupSize.get(find(line.id)) === 2) return shareOf(peers[0]);
      return { owed: coveredOf(line, peers.map(({ other }) => other)), shared: false };
    };
    for (const { line, length, concerned, uncovered, target } of open) {
      const zones = [...new Set(concerned.map((plan) => plan.zone ?? "une autre page"))].sort(byText).join(", ");
      const { owed, shared } = line.quantity_reductions === undefined ? owedBy(line) : { owed: 0, shared: false };
      const removed = line.quantity_reductions === undefined ? legacyReduction(line)
        : target ? removedForTarget(line.quantity_reductions, target) : 0;
      const outcome = settleCoverage(length, removed, owed, shared);
      if (outcome.settled) {
        push(results, line.id, result("zone_coverage", "pass", "ZONE_COVERAGE_RESOLVED",
          `Longueur que le plan agrandi (${zones}) ne dessine pas déjà retirée de cette ligne.`, { level }));
        continue;
      }
      // What the line's duplicates still take of a reduction, to the millimetre: the review offers none before.
      const left = Math.max(0, Math.round((owed - removed) * 1000) / 1000);
      // What a V accepts: these plans and this length. Another plan, or another length, is a failure nobody saw.
      const key = createHash("sha256").update(JSON.stringify({ plans: concerned.map((plan) => plan.key).sort(byText),
        uncovered_mm: Math.round(length * 1000) })).digest("hex");
      const conflict = duplicateConflictWith(line, uncovered);
      const guidance = conflict === "unproven"
        ? "Le tracé d’un retrait pour doublon précédent ne peut plus être confirmé. Vérifiez les quantités des lignes concernées."
        : conflict === "overlap"
          ? "Un retrait pour doublon peut déjà couvrir cette longueur. Vérifiez les quantités des lignes concernées."
          : `Le plan agrandi fait foi dans son périmètre : retirez cette longueur de cette ligne si le tronçon n’existe pas${
            left > 0 ? " (une réduction retire d’abord ses doublons)" : ""}, ou acceptez (V) la ligne une fois vérifié que le tronçon existe et manque au plan agrandi.`;
      push(results, line.id, result("zone_coverage", "fail", "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN",
        `Tronçon du plan d’ensemble que le plan agrandi (${zones}) ne dessine pas : ${metres(length)} de cette ligne sont dans son périmètre au niveau ${level} sans y être dessinés${
          outcome.deficit_m < length ? `, dont ${metres(outcome.deficit_m)} encore comptés` : ""}. ${guidance}`,
        { level, uncovered_m: outcome.deficit_m, ...(left > 0 ? { owed_m: left } : {}), quantity_context_key: line.quantity_reductions !== undefined && target ? target.geometry_key : key,
          ...(target && !conflict ? reductionDetails(line, target) : {}) }));
    }
    for (const [id, issues] of revisionIssues) {
      const warning = planRevisionWarning([...issues]);
      push(results, id, result("plan_revision", "fail", "PLAN_REVISION_CONFLICT", warning.reason,
        { quantity_context_key: warning.key, plan_revision_issues: warning.proof }));
    }
  }
  return { transforms, registrations };
}

function push(results: Map<string, TakeoffRuleResult[]>, id: string, entry: TakeoffRuleResult) {
  const list = results.get(id);
  if (list) list.push(entry);
  else results.set(id, [entry]);
}

const RULE_ORDER = new Map<TakeoffRuleId, number>([
  ["plan_revision", -1],
  ["non_observable", 0], ["dn_network", 1], ["zone_overlap", 2], ["zone_coverage", 3], ["scale_dimension", 4], ["area_printed", 5], ["room_overlap", 6],
  ["closed_box", 7],
]);

/** Every rule on every line of the version; a line without inputs gets no result. */
export function evaluateTakeoffRules(input: { lines: readonly RuleLine[]; pages: readonly RulePage[] }): RuleEvaluation {
  const pages = new Map(input.pages.map((page) => [page.key, page]));
  const areaContexts = areaQuantityContexts(input.lines, pages);
  const results = new Map<string, TakeoffRuleResult[]>();
  for (const line of input.lines) {
    const page = line.page_key === null ? undefined : pages.get(line.page_key);
    const scale = scaleDimension(line, page);
    if (!line.inputs) {
      if (scale) push(results, line.id, scale);
      continue;
    }
    for (const entry of [nonObservable(line, line.inputs), dnNetwork(line.inputs), scale,
      areaPrinted(line, line.inputs, areaContexts.get(line.id), page), closedBox(line, line.inputs)]) {
      if (entry) push(results, line.id, entry);
    }
  }
  roomOverlaps(input.lines, results);
  const zone = zoneOverlaps(input.lines, pages, results);
  // Alternative drawings reveal overlaps before a reviewer retains their quantities. Keep the included-line
  // calculation above unchanged: an excluded alternative never spends a reduction or changes an applied quantity.
  const candidates = new Set(input.lines.filter(line => line.is_excluded && line.unselected_vector && !line.frozen).map(line => line.id));
  if (candidates.size > 0) {
    const preview = new Map<string, TakeoffRuleResult[]>();
    zoneOverlaps(input.lines.map(line => candidates.has(line.id) ? { ...line, is_excluded: false } : line), pages, preview);
    for (const id of candidates) {
      const overlap = preview.get(id)?.find(entry => entry.code === "ZONE_OVERLAP_DUPLICATE");
      if (!overlap) continue;
      const partners = overlap.details?.partners ?? [];
      const reason = `Lecture vectorielle non retenue : recouvrement avec ${partners.map(partner => `« ${partner.designation} » (${partner.zone ?? "autre page"})`).join(", ")}. Comparez les tracés avant de retenir les quantités ; cette ligne reste exclue du devis.`;
      const existing = results.get(id) ?? [];
      results.set(id, [...existing.filter(entry => entry.rule !== "zone_overlap"), { ...overlap, reason }]);
    }
  }

  for (const list of results.values()) list.sort((left, right) => (RULE_ORDER.get(left.rule) ?? 9) - (RULE_ORDER.get(right.rule) ?? 9));
  return { results, transforms: zone.transforms, registrations: zone.registrations };
}
