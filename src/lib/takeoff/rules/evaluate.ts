import { createHash } from "node:crypto";

import { scoredUnit } from "@/lib/takeoff/bench/item-keys";
import { MATERIALS, NETWORKS } from "@/lib/takeoff/trade-keys";
import { isSquareMetres } from "@/lib/takeoff/quantity-policy";
import { areaQuantityContexts, comparableFloor, comparableSurfaceScale, expectedSurfaceBasis, printedSurfaceBasis, type AreaQuantityContext } from "@/lib/takeoff/rules/area-context";
import { validNote } from "@/lib/takeoff/rules/acceptance-note";
import { DIAMETER_FAMILIES } from "@/lib/takeoff/diameters";
import {
  WRAPPING_MATERIALS,
  checkNetworkDiameter,
  type ResolvedSize,
  type SizeCandidate,
} from "@/lib/takeoff/rules/network-diameters";
import { sizeReadings } from "@/lib/takeoff/rules/inputs";
import {
  isBoxLabel,
  isBoxShape,
  polygonPoints,
  roomsOverlap,
  sharedArea,
} from "@/lib/takeoff/rules/rooms";
import { netSurfaceTouchesCalibrationZone } from "@/lib/takeoff/surface-deduction-scale";
import type {
  NonObservableCause,
  TakeoffRuleId,
  TakeoffRuleInputs,
  TakeoffRuleResult,
} from "@/lib/takeoff/rules/types";
import { lengthWithin } from "@/lib/takeoff/rules/zone-overlap";
import { isTakeoffAreaUnit, isTakeoffLengthUnit } from "@/lib/takeoff/units";
import { isContradictedScale } from "@/lib/takeoff/vectors/scale";
import { activeCalibrationChecks, calibrationPerimeter, calibrationZoneTouchesSurface, type CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import type { RuleEvaluation, RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";
import { percent, squareMetres } from "@/lib/takeoff/rules/reason-quantities";
import { push, result } from "@/lib/takeoff/rules/rule-results";
import { zoneOverlaps } from "@/lib/takeoff/rules/zone-overlap-rule";

export type { LevelRegistration, RuleEvaluation, RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";
export { TAKEOFF_RULE_VERSIONS } from "@/lib/takeoff/rules/rule-results";
export type { ZoneLine } from "@/lib/takeoff/rules/zone-overlap-rule";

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
// - Versions: each result carries the version of its rule (TAKEOFF_RULE_VERSIONS,
//   rule-results.ts), which moves with its thresholds or reference table.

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
  // is not. Verifying never settles it. The version stays 1 (TAKEOFF_RULE_VERSIONS, rule-results.ts): a line edited
  // without a category fails again with a key of its own, and V never accepted it.
  if (line.quantity_entered === true) {
    return result("non_observable", "pass", "NON_OBSERVABLE_ENTERED", `Quantité saisie (${CAUSE_LABELS[cause]}).`, details, false);
  }
  return result("non_observable", "fail", "NON_OBSERVABLE_TO_ENTER",
    `Quantité non observable sur le plan (${CAUSE_LABELS[cause]}) : à saisir, jamais proposée par la lecture.`, details, false);
}

function checkTouchesGeometry(geometry: RuleLine["geometry"], zone: NonNullable<CalibrationCheck["zone"]>, denominator: number) {
  if (!geometry) return false;
  const perimeter = calibrationPerimeter(zone, denominator);
  return geometry.segments_m.length
    ? lengthWithin({ segments: geometry.segments_m }, [perimeter], 0) > 0
    : calibrationZoneTouchesSurface(geometry, perimeter);
}

/** True for a dependent line and null when its saved floor cannot be located in the check's zone. */
export function calibrationCheckApplies(line: RuleLine, check: CalibrationCheck, denominator: number,
  zones?: readonly { denominator: number }[]): boolean | null {
  const unit = scoredUnit(line.unit);
  const area = isTakeoffAreaUnit(line.unit) || isSquareMetres(line.unit);
  if (line.ambiguousCalibrationSource || line.inputs?.kind === "count" ||
      (!area && !isTakeoffLengthUnit(line.unit) && unit !== "ml")) return false;
  if (check.zone === null) return true;
  const linked = line.calibrationSurface;
  if (area && !linked && !line.geometry) return null;
  const measured = linked ? netSurfaceTouchesCalibrationZone(linked.geometry, linked.deductions, check.zone, denominator) : null;
  if (measured !== null) return measured;
  const geometry = linked?.geometry ?? line.geometry;
  const local = geometry?.scale_zone;
  const lineDenominator = local === undefined ? denominator : zones?.[local]?.denominator;
  return lineDenominator === undefined ? null : checkTouchesGeometry(geometry, check.zone, lineDenominator);
}

function scaleDimension(line: RuleLine, page: RulePage | undefined): TakeoffRuleResult | null {
  const scale = page?.scale;
  if (!scale || line.inputs?.kind === "count") return null;
  const calibration = scale.calibration;
  const unit = scoredUnit(line.unit);
  const usesScale = isSquareMetres(line.unit) || unit === "ml"
    || Boolean(calibration && (isTakeoffLengthUnit(line.unit) || isTakeoffAreaUnit(line.unit)));
  if (!usesScale || (calibration && line.ambiguousCalibrationSource)) return null;
  const checks = calibration ? activeCalibrationChecks(calibration.checks).filter(check => !check.comparison.consistent)
    .map(check => ({ id: check.id, applies: calibrationCheckApplies(line, check, calibration.denominator, scale.zones) })) : [];
  const definite = checks.filter(check => check.applies === true);
  const pageMismatch = scale.status === "unverified" && isContradictedScale(scale.reason);
  if (definite.length > 0) {
    const key = createHash("sha256").update(definite.map(check => check.id).sort().join("|")).digest("hex");
    return result("scale_dimension", "fail", "SCALE_DIMENSION_MISMATCH",
      "Une seconde cote contredit la calibration utilisée pour cette mesure.",
      { scale_reason: "dimension_mismatch", scale_source: "calibration", quantity_context_key: key });
  }
  if (pageMismatch && (line.inputs || calibration)) {
    return result("scale_dimension", "fail", "SCALE_DIMENSION_MISMATCH",
      calibration ? "Une seconde cote contredit la calibration de cette feuille."
        : `${scale.reason === "view_scale_differs" ? "Le fichier dessine cette page à une autre échelle que son cartouche" : "Une cote de la page contredit l’échelle du cartouche"} : longueurs et surfaces de cette page ne sont pas fiables.`,
      { scale_reason: scale.reason, ...(calibration ? { scale_source: "calibration" as const } : {}) });
  }
  if (checks.some(check => check.applies === null)) {
    return result("scale_dimension", "fail", "SCALE_DIMENSION_SCOPE_UNLOCATED",
      "Le contour manque ou est incomplet. Situez cette surface par rapport à la zone où la cote est hors tolérance avant de retenir la quantité.",
      { scale_reason: "dimension_mismatch", scale_source: "calibration" }, false);
  }
  if (!line.inputs) return null;
  if (scale.status === "zoned") {
    const zone = line.geometry?.scale_zone === undefined ? undefined : scale.zones?.[line.geometry.scale_zone];
    return zone?.status === "verified" ? result("scale_dimension", "pass", "SCALE_DIMENSION_CONSISTENT",
      zone.cotes?.length === 0 ? "Le fichier donne l’échelle de la zone contenant ce tracé." : "Une cote vérifie l’échelle de la zone contenant ce tracé.", { scale_reason: null }) : null;
  }
  return result("scale_dimension", "pass", "SCALE_DIMENSION_CONSISTENT",
    calibration ? "Aucune cote de contrôle applicable ne contredit la calibration."
      : scale.status === "verified" && scale.view && scale.view.denominator === page?.denominator ? "Le fichier donne l’échelle de cette page." : "Aucune cote ne contredit l’échelle du cartouche.",
    { scale_reason: scale.reason });
}

function roomLabel(inputs: TakeoffRuleInputs) {
  return inputs.room ? `« ${inputs.room} »` : "la pièce";
}

function areaPrinted(line: RuleLine, inputs: TakeoffRuleInputs, context: AreaQuantityContext | undefined,
  page: RulePage | undefined, scale: TakeoffRuleResult | null | undefined): TakeoffRuleResult | null {
  if (inputs.kind !== "surface" || !isSquareMetres(line.unit) || inputs.printed_m2 == null || inputs.printed_m2 <= 0) return null;
  const printed = inputs.printed_m2;
  const measured = line.geometry?.area_m2 ?? inputs.model_quantity;
  const deviation = Math.round(((measured - printed) / printed) * 10_000) / 10_000;
  const { basisPage, printedBasis } = printedSurfaceBasis(line, page);
  const expectedBasis = expectedSurfaceBasis(line);
  const sameBasis = comparableFloor(printedBasis, expectedBasis);
  const comparable = sameBasis && comparableSurfaceScale(line, page, scale);
  const details = { printed_m2: printed, measured_m2: measured, deviation, comparable,
    ...(expectedBasis ? { expected_basis: expectedBasis } : {}),
    ...(printedBasis ? { printed_basis: printedBasis } : {}),
    ...(basisPage ? { surface_basis_page_id: basisPage.key, page_surface_basis: basisPage.surfaceBasis ?? null,
      surface_basis_sheet: basisPage.surfaceSheet } : {}),
    ...(context ? { quantity_context_key: context.key } : {}) };
  if (basisPage && !printedBasis) return result("area_printed", "fail", "AREA_PRINTED_BASIS_TO_DECLARE",
    "Déclarez la base des surfaces imprimées pour cette page.", { ...details, cause: "basis_unknown" }, false);
  if (!printedBasis || !expectedBasis) return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "Base de la surface imprimée ou de la prestation inconnue : confirmez la base avant de comparer les quantités.",
    { ...details, cause: "basis_unknown" });
  if (!sameBasis) return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "Les bases de la surface imprimée, du contour mesuré et de la prestation doivent correspondre pour comparer les quantités.",
    { ...details, cause: "basis_mismatch" });
  if (!comparable) return result("area_printed", "fail", "AREA_PRINTED_MISMATCH",
    "Échelle non vérifiée : confirmez la mesure avant de comparer les surfaces.", { ...details, cause: "scale_unverified" });
  const policy = context?.policy;
  const compared = { ...details, ...(line.is_excluded ? {} : { retained_m2: Math.max(printed, measured) }) };
  const text = `${squareMetres(measured)} mesurés pour ${squareMetres(printed)} imprimés dans ${roomLabel(inputs)} (${percent(deviation)}).`;
  return policy && !policy.requiresReview
    ? result("area_printed", "pass", "AREA_PRINTED_CONSISTENT", `Aire cohérente : ${text}`, compared)
    : result("area_printed", "fail", "AREA_PRINTED_MISMATCH", `${text} L’écart cumulé de la ligne dépasse 1 %.`,
      { ...compared, cause: "quantity_gap" });
}

function equippedSurface(line: RuleLine) {
  const details = { expected_basis: "equipped" as const };
  return line.quantity_entered && line.quantity > 0 && validNote(line.quantity_entry_note ?? "")
    ? result("area_printed", "pass", "AREA_EQUIPPED_ENTERED", "Surface réellement équipée saisie et justifiée.", details, false)
    : result("area_printed", "fail", "AREA_EQUIPPED_TO_ENTER",
      "Saisissez et justifiez la surface réellement équipée du plancher chauffant à partir de sa source.", details, false);
}

function closedBox(line: RuleLine, inputs: TakeoffRuleInputs): TakeoffRuleResult | null {
  if (inputs.kind !== "surface" || !isSquareMetres(line.unit)) return null;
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
    if (line.inputs?.kind !== "surface" || !isSquareMetres(line.unit) || line.page_key === null || !line.geometry?.polygon_m
      || expectedSurfaceBasis(line) === "equipped") continue;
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


const RULE_ORDER = new Map<TakeoffRuleId, number>([
  ["plan_revision", -1],
  ["non_observable", 0], ["dn_network", 1], ["zone_overlap", 2], ["zone_coverage", 3], ["scale_dimension", 4], ["area_printed", 5], ["room_overlap", 6],
  ["closed_box", 7],
]);

/** Rules of the version, including controls that only need the line's designation or calibration. */
export function evaluateTakeoffRules(input: { lines: readonly RuleLine[]; pages: readonly RulePage[] }): RuleEvaluation {
  const pages = new Map(input.pages.map((page) => [page.key, page]));
  const pageOf = (line: RuleLine) => line.page_key === null ? undefined : pages.get(line.page_key);
  const scaleChecks = new Map(input.lines.map(line => [line.id, scaleDimension(line, pageOf(line))]));
  const areaContexts = areaQuantityContexts(input.lines, pages, scaleChecks);
  const results = new Map<string, TakeoffRuleResult[]>();
  for (const line of input.lines) {
    if (expectedSurfaceBasis(line) === "equipped" && (isTakeoffAreaUnit(line.unit) || isSquareMetres(line.unit))) {
      push(results, line.id, equippedSurface(line));
      continue;
    }
    const scale = scaleChecks.get(line.id);
    if (!line.inputs) {
      if (scale) push(results, line.id, scale);
      continue;
    }
    for (const entry of [nonObservable(line, line.inputs), dnNetwork(line.inputs), scale,
      areaPrinted(line, line.inputs, areaContexts.get(line.id), pageOf(line), scale), closedBox(line, line.inputs)]) {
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
