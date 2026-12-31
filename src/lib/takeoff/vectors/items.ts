import { hasRetainedDoubt, type ConfidenceDoubtCode } from "@/lib/takeoff/confidence-doubts";
import { isAirNetwork, NETWORKS } from "@/lib/takeoff/trade-keys";
import { AIR_DUCT_CATEGORY, PROPOSED_EXTENT } from "@/lib/takeoff/vectors/alternatives";
import { isHeldWhole, totalRuns, vectorTotalDoubts } from "@/lib/takeoff/vectors/doubts";
import { bridgeSummary } from "./pipe-gaps";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { MeasuredNetwork, NetworkRun, ReviewExtent } from "@/lib/takeoff/vectors/measure";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import type { RoomSurface } from "@/lib/takeoff/vectors/surfaces";
import type { TakeoffItem } from "@/lib/takeoff/types";
import { printedSize } from "@/lib/takeoff/vectors/vocabulary";
import { supportsPrintedAreaComparison, surfaceBasis } from "@/lib/takeoff/quantity-policy";

// Takeoff items of a vector reading (TI-662): one item per network, material
// and DN measured on a page whose scale is measurable (« ml »), one per room
// whose closed polygon was found or whose floor was filled between walls
// (« m2 », protective quantity only for an explicitly comparable net-floor label;
// geometry and rule inputs retain the independent measured area). The designation prints the network's code as plans and devis do
// (EU/EV for EUV), the sub-network its labels print after it (« EF · EF-Nord », measure.ts rule 23), the material and
// « DN n », so that the bench reads the same
// key as from a level C answer. A run whose label says it is insulated adds
// an insulation item of the same length (« HW calorifuge DN 35 »). Confidence (TI-749): a length carries the doubts
// of its total (vectors/doubts.ts), its insulation the same ones; 0.9 when none of them is retained by the confidence
// rule (confidence-doubts.ts), 0.5 « à revoir » otherwise (among them a length without DN or without material). A
// room has no doubt: 0.9. A length whose branches inherit their DN at a tee says how much in its evidence (TI-788).

// 3 (TI-749): confidence from the retained doubts of the total, no longer from its DN and material alone.
// 4 (TI-788): a length and its insulation say in their evidence how much of them is branches whose DN is inherited at a tee.
// 5: a length in the grey of the sheet's background is a line of its own, to be checked, its sizes in its evidence.
// 6: so is a length held for another reason (measure.ts ReviewExtent), one line for each network, sub-network and reason.
export const VECTOR_ITEMS_VERSION = 6;
export const VECTOR_ITEM_CONFIDENCE = { labelled: 0.9, review: 0.5 } as const;

/** The category of an insulation line, which no other vector line carries. */
export const VECTOR_INSULATION_CATEGORY = "calorifuge (lecture vectorielle)";
export const VECTOR_NETWORK_CATEGORY = "réseau (lecture vectorielle)";
/**
 * AIR_DUCT_CATEGORY: an air duct's length (lot 1 of the air ducts), evidence only, never selected nor matched
 * (alternatives.ts). Its insulation is no line: a duct's is priced by area (a later lot).
 */
export { AIR_DUCT_CATEGORY };

/** The confidence of a vector line with these doubts: high only when the rule retains none of them, never for a length held for a reason. */
export function vectorLineConfidence(doubts: readonly ConfidenceDoubtCode[], reviewExtent?: ReviewExtent) {
  return typeof reviewExtent === "string" || hasRetainedDoubt(doubts) ? VECTOR_ITEM_CONFIDENCE.review : VECTOR_ITEM_CONFIDENCE.labelled;
}

/** Geometry remains the measured net floor; only an explicitly comparable label can raise the priced quantity. */
export function pricedSurfaceQuantity(surface: Pick<RoomSurface, "room" | "polygon_m2" | "printed_m2">, scaleStatus: string) {
  if (surface.polygon_m2 === null) return null;
  return supportsPrintedAreaComparison(scaleStatus) && surfaceBasis(surface.room) === "net_floor"
    ? Math.max(surface.polygon_m2, surface.printed_m2) : surface.polygon_m2;
}

const MATERIAL_LABELS: Record<string, string> = {
  "inox-316l": "Inox 316L", "inox-304l": "Inox 304L", inox: "Inox", pvc: "PVC", "pvc-pression": "PVC pression",
  multicouche: "multicouche", per: "PER", pehd: "PEHD", pp: "PP", cuivre: "cuivre", fonte: "fonte SMU",
  "acier-galvanise": "acier galvanisé", "acier-noir": "acier noir", acier: "acier",
};

export const UNRESOLVED_EXTENT = "Tracé hors des faces mesurées, à vérifier";
export const BACKGROUND_EXTENT = "En gris, comme l’existant, à vérifier";
/** The reason a length is held, as its line says it (measure.ts ReviewExtent). */
export const HELD_EXTENTS: Readonly<Record<Exclude<ReviewExtent, true>, string>> = {
  background: BACKGROUND_EXTENT, surface: "Bords d’une surface pleine, peut-être une gaine, à vérifier",
  return: "Autre couleur, peut-être le bouclage, à vérifier", loose: "Petits tracés isolés, à vérifier",
  proposed: PROPOSED_EXTENT,
};
/** What a line whose length is only to be checked says instead of a size, or after it for what a card proposes: no hand measure starts from one (pipe-trace-sheet-server.ts). */
export const EXTENTS_TO_CHECK: readonly string[] = [UNRESOLVED_EXTENT, ...Object.values(HELD_EXTENTS)];
export function extentToCheck({ network, subNetwork, reviewExtent, material, dn, notation }: Pick<MeasuredNetwork, "network" | "subNetwork" | "reviewExtent" | "material" | "dn" | "notation">) {
  if (!reviewExtent) return null;
  const name = reviewExtent === "proposed" ? vectorNetworkDesignation(network, material, dn === null ? null : printedSize(dn, notation), subNetwork) : vectorNetworkName(network, subNetwork);
  return `${name} · ${reviewExtent === true ? UNRESOLVED_EXTENT : HELD_EXTENTS[reviewExtent]}`;
}
/**
 * The insulation line of a total, null where it has none: a duct's is priced by area. Held for a reason, it says it as its
 * pipe's line does, instead of a size that would offer it to a poste (poste-exchange-merge.ts): its sizes are in its evidence. What
 * a card proposes keeps its size, and is offered to no poste (poste-reading.ts).
 */
export function insulationDesignation(total: Pick<MeasuredNetwork, "network" | "subNetwork" | "reviewExtent" | "dn" | "notation" | "insulated_m">) {
  const { network, subNetwork, reviewExtent, dn, notation, insulated_m } = total;
  if (insulated_m === null || insulated_m < 0.01 || isAirNetwork(network)) return null;
  const size = dn === null || isHeldWhole(reviewExtent) ? null : printedSize(dn, notation), held = typeof reviewExtent === "string" ? `· ${HELD_EXTENTS[reviewExtent]}` : null;
  return size || held ? [vectorNetworkName(network, subNetwork), "calorifuge", size, held].filter(Boolean).join(" ") : null;
}
/** What a line counts: the axes of its pipes, or the edges of a surface, twice the length of a pipe that would be drawn so. */
function runsEvidence(count: number, reviewExtent: ReviewExtent | undefined, rest: string) {
  const plural = count > 1 ? "s" : "";
  return reviewExtent === "surface" ? `${count} bord${plural}${rest} Un tuyau a deux bords : n’en retenir qu’un.` : `${count} tronçon${plural} d’axe${rest}`;
}
const UNSIZED = "sans taille";
/** What a line proposed by a card asks of the person who reads it. */
const proposalEvidence = (reviewExtent: ReviewExtent | undefined) =>
  (reviewExtent === "proposed" ? " Réseau proposé par l’IA : vérifiez le réseau et que cette conduite est à poser." : "");
/** What is read along a length held for a reason, material, size and insulation, each with its length: its line prints none of them. */
function heldSizesEvidence(runs: readonly NetworkRun[], denominator: number | null) {
  const sizes = new Map<string, { metres: number; insulated: number }>();
  for (const { reviewExtent, material, dn, notation, insulated, length_pt } of runs) {
    if (!isHeldWhole(reviewExtent) || denominator === null) continue;
    const size = [material && (MATERIAL_LABELS[material] ?? material), dn === null ? null : printedSize(dn, notation)].filter(Boolean).join(" ") || UNSIZED;
    const known = sizes.get(size) ?? { metres: 0, insulated: 0 }, metres = pointsToMetres(length_pt, denominator);
    sizes.set(size, { metres: known.metres + metres, insulated: known.insulated + (insulated ? metres : 0) });
  }
  if (sizes.size === 0 || (sizes.size === 1 && sizes.has(UNSIZED))) return "";
  const shown = (metres: number) => `${metres.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m`;
  return ` Tailles lues : ${[...sizes].sort(([, left], [, right]) => right.metres - left.metres)
    .map(([size, { metres, insulated }]) => `${size} (${shown(metres)}${insulated > 0 ? `, dont ${shown(insulated)} calorifugés` : ""})`).join(", ")}.`;
}
function bridgeEvidence(runs: readonly NetworkRun[]) {
  const summary = bridgeSummary(runs.flatMap(run => run.bridges ?? []));
  return summary ? ` Raccords déduits à vérifier — ${summary}.` : "";
}
function materialLegendEvidence(source?: string) {
  return source ? ` Matière indiquée en légende « ${source} ».` : "";
}
/**
 * The part of a length (the runs it counts) whose branches inherit, at a tee, the DN of the pipe they leave (measure.ts
 * rule 21), in its evidence: their drawn length at the scale, rounded once, to the centimetre.
 */
function inheritedBranchEvidence(runs: readonly NetworkRun[], denominator: number | null) {
  const points = runs.reduce((sum, run) => sum + (run.attached === "inherited" ? run.length_pt : 0), 0);
  const metres = denominator === null ? 0 : pointsToMetres(points, denominator);
  if (metres < 0.005) return "";
  const shown = metres.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return ` Dont ${shown} m de dérivations au diamètre de la conduite qu’elles quittent, à vérifier.`;
}
/** The runs a line counts: a total's, or those of one `part` of it (persistence.ts partOf). */
type LineRuns = { runs: readonly NetworkRun[]; reviewExtent: ReviewExtent | undefined; scale: string | null; denominator: number | null; part?: string };
const readAlong = ({ runs, reviewExtent, denominator }: LineRuns) =>
  `${heldSizesEvidence(runs, denominator)}${inheritedBranchEvidence(runs, denominator)}${bridgeEvidence(runs)}${proposalEvidence(reviewExtent)}`;
/** The evidence of a length, here and in the lines the worker persists (persistence.ts). */
export function pipeEvidence(line: LineRuns & { count: number; materialLegend: string | undefined }) {
  const { count, reviewExtent, materialLegend, scale, part = "" } = line;
  return `Lecture vectorielle : ${runsEvidence(count, reviewExtent, `${part}, échelle ${scale}.`)}${materialLegendEvidence(materialLegend)}${readAlong(line)}`;
}
/** The evidence of the insulation of a length. */
export function insulationEvidence(line: LineRuns) {
  return `Lecture vectorielle : tronçons dont le libellé indique un calorifuge${line.part ?? ""}, échelle ${line.scale}.${readAlong(line)}`;
}
/**
 * The network of a vector line as its designation prints it: its code (« EU/EV » for EUV), then the sub-network its
 * labels print, as printed (« EF · EF-Nord »), so that every reader of a designation still reads the network first.
 */
export function vectorNetworkName(network: keyof typeof NETWORKS, subNetwork?: string | null) {
  const code = NETWORKS[network].aliases[0];
  return subNetwork ? `${code} · ${subNetwork}` : code;
}
/**
 * The designation of a network line as vectorItems prints it (« EF cuivre DN 22 », « EU fonte SMU Ø 110 »): the
 * network's code, its material and its size as the plan prints it (printedSize, TI-683). Shared with the bench's
 * vision pass (TI-664), which rewrites a line it corrected.
 */
export function vectorNetworkDesignation(network: keyof typeof NETWORKS, material: string | null, size: string | null, subNetwork?: string | null) {
  const label = material ? MATERIAL_LABELS[material] ?? material : null;
  return [vectorNetworkName(network, subNetwork), label, size].filter(Boolean).join(" ");
}

function round(value: number, digits: number) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function vectorItems(reading: VectorPageReading, sourceFile: string): TakeoffItem[] {
  return vectorItemsWithDoubts(reading, sourceFile).items;
}

/**
 * The items of vectorItems with the doubts of each, in their order (the bench's parallel list: a TakeoffItem has no
 * room for them). A room's doubts are an empty list.
 */
export function vectorItemsWithDoubts(reading: VectorPageReading, sourceFile: string): { items: TakeoffItem[]; doubts: ConfidenceDoubtCode[][] } {
  const items: TakeoffItem[] = [];
  const doubts: ConfidenceDoubtCode[][] = [];
  const pageScale = reading.scale.denominator === null ? null : `1/${round(reading.scale.denominator, 2)} (${reading.scale.status})`;
  const totals = reading.networks?.totals ?? [];
  const addTotal = (total: MeasuredNetwork) => {
    if (total.length_m === null || total.length_m < 0.01) return;
    const zone = total.scale_zone === undefined ? undefined : reading.scale.zones?.[total.scale_zone];
    const scale = zone ? `1/${zone.denominator} · ${zone.title}` : pageScale;
    const size = total.dn === null ? null : printedSize(total.dn, total.notation);
    const designation = extentToCheck(total) ?? vectorNetworkDesignation(total.network, total.material, size, total.subNetwork);
    const totalDoubts = vectorTotalDoubts(reading, total);
    const confidence = vectorLineConfidence(totalDoubts, total.reviewExtent);
    // The denominator the measure read this total at (pipeline.ts): its zone's, else the page's.
    const denominator = zone?.denominator ?? reading.scale.denominator ?? reading.scale.calibration?.denominator ?? null;
    const runs = totalRuns(reading.networks?.runs ?? [], total);
    doubts.push(totalDoubts);
    items.push({
      designation, quantity: round(total.length_m, 2), unit: "ml", category: isAirNetwork(total.network) ? AIR_DUCT_CATEGORY : VECTOR_NETWORK_CATEGORY, source_page: reading.page,
      source_file: sourceFile, confidence,
      evidence: pipeEvidence({ runs, reviewExtent: total.reviewExtent, count: total.runs, materialLegend: total.materialLegend, scale, denominator }),
    });
    const insulation = insulationDesignation(total), insulated = runs.filter((run) => run.insulated);
    if (insulation) {
      doubts.push([...totalDoubts]);
      items.push({
        designation: insulation, quantity: round(total.insulated_m!, 2), unit: "ml", category: VECTOR_INSULATION_CATEGORY,
        source_page: reading.page, source_file: sourceFile, confidence,
        evidence: insulationEvidence({ runs: insulated, reviewExtent: total.reviewExtent, scale, denominator }),
      });
    }
  };
  // What a card proposes comes after the rooms: a line's place is its key (poste-reading.ts posteVectorKey), and no other may move.
  totals.filter(({ reviewExtent }) => reviewExtent !== "proposed").forEach(addTotal);
  for (const surface of reading.surfaces) {
    if (surface.polygon_m2 === null || surface.polygon_m2 <= 0) continue;
    const zone = surface.scale_zone === undefined ? undefined : reading.scale.zones?.[surface.scale_zone];
    const scale = zone ? `1/${zone.denominator} · ${zone.title}` : pageScale;
    doubts.push([]);
    items.push({
      designation: `Surface « ${surface.room} »`, quantity: pricedSurfaceQuantity(surface, zone?.status ?? reading.scale.status)!, unit: "m2", ...surfaceWording(surface, scale),
      source_page: reading.page, source_file: sourceFile, confidence: VECTOR_ITEM_CONFIDENCE.labelled,
    });
  }
  totals.filter(({ reviewExtent }) => reviewExtent === "proposed").forEach(addTotal);
  return { items, doubts };
}

/** Category and evidence of a room surface item: a closed polygon, or a floor filled between walls (TI-662 L3c). */
export function surfaceWording(surface: Pick<RoomSurface, "method" | "polygon_points"> & Partial<Pick<RoomSurface, "polygon_m2" | "printed_m2" | "room">>, scale: string | null) {
  const evidence = typeof surface.polygon_m2 === "number" && typeof surface.printed_m2 === "number"
    ? ` Mesure conservée : ${surface.polygon_m2.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} m² ; annotation : ${surface.printed_m2.toLocaleString("fr-FR", { maximumFractionDigits: 3 })} m².` : "";
  return surface.method === "fill" ? {
    category: "surface (remplissage entre murs)",
    evidence: `Aire du remplissage entre murs (contour de ${surface.polygon_points} points), échelle ${scale} ; surface imprimée en contrôle.${evidence}`,
  } : {
    category: "surface (polygone fermé)",
    evidence: `Aire du polygone fermé (${surface.polygon_points} points), échelle ${scale} ; surface imprimée en contrôle.${evidence}`,
  };
}
