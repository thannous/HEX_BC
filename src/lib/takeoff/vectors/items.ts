import { hasRetainedDoubt, type ConfidenceDoubtCode } from "@/lib/takeoff/confidence-doubts";
import { NETWORKS } from "@/lib/takeoff/trade-keys";
import { vectorTotalDoubts } from "@/lib/takeoff/vectors/doubts";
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
// (EU/EV for EUV), the material and « DN n », so that the bench reads the same
// key as from a level C answer. A run whose label says it is insulated adds
// an insulation item of the same length (« HW calorifuge DN 35 »). Confidence (TI-749): a length carries the doubts
// of its total (vectors/doubts.ts), its insulation the same ones; 0.9 when none of them is retained by the confidence
// rule (confidence-doubts.ts), 0.5 « à revoir » otherwise (among them a length without DN or without material). A
// room has no doubt: 0.9.

// 3 (TI-749): confidence from the retained doubts of the total, no longer from its DN and material alone.
export const VECTOR_ITEMS_VERSION = 3;
export const VECTOR_ITEM_CONFIDENCE = { labelled: 0.9, review: 0.5 } as const;

/** The category of an insulation line, which no other vector line carries. */
export const VECTOR_INSULATION_CATEGORY = "calorifuge (lecture vectorielle)";

/** The confidence of a vector line with these doubts: high only when the rule retains none of them. */
export function vectorLineConfidence(doubts: readonly ConfidenceDoubtCode[]) {
  return hasRetainedDoubt(doubts) ? VECTOR_ITEM_CONFIDENCE.review : VECTOR_ITEM_CONFIDENCE.labelled;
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

/**
 * The designation of a network line as vectorItems prints it (« EF cuivre DN 22 », « EU fonte SMU Ø 110 »): the
 * network's code, its material and its size as the plan prints it (printedSize, TI-683). Shared with the bench's
 * vision pass (TI-664), which rewrites a line it corrected.
 */
export const UNRESOLVED_EXTENT = "Tracé hors des faces mesurées, à vérifier";
export function materialLegendEvidence(source?: string) {
  return source ? ` Matière indiquée en légende « ${source} ».` : "";
}
export function vectorNetworkDesignation(network: keyof typeof NETWORKS, material: string | null, size: string | null) {
  const label = material ? MATERIAL_LABELS[material] ?? material : null;
  return [NETWORKS[network].aliases[0], label, size].filter(Boolean).join(" ");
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
  for (const total of reading.networks?.totals ?? []) {
    if (total.length_m === null || total.length_m < 0.01) continue;
    const zone = total.scale_zone === undefined ? undefined : reading.scale.zones?.[total.scale_zone];
    const scale = zone ? `1/${zone.denominator} · ${zone.title}` : pageScale;
    const code = NETWORKS[total.network].aliases[0];
    const size = total.dn === null ? null : printedSize(total.dn, total.notation);
    const designation = total.reviewExtent ? code + " · " + UNRESOLVED_EXTENT : vectorNetworkDesignation(total.network, total.material, size);
    const totalDoubts = vectorTotalDoubts(reading, total);
    const confidence = vectorLineConfidence(totalDoubts);
    doubts.push(totalDoubts);
    items.push({
      designation, quantity: round(total.length_m, 2), unit: "ml", category: "réseau (lecture vectorielle)", source_page: reading.page,
      source_file: sourceFile, confidence,
      evidence: `Lecture vectorielle : ${total.runs} tronçon${total.runs > 1 ? "s" : ""} d’axe, échelle ${scale}.${materialLegendEvidence(total.materialLegend)}`,
    });
    if (total.insulated_m !== null && total.insulated_m >= 0.01 && total.dn !== null) {
      doubts.push([...totalDoubts]);
      items.push({
        designation: `${code} calorifuge ${size}`, quantity: round(total.insulated_m, 2), unit: "ml", category: VECTOR_INSULATION_CATEGORY,
        source_page: reading.page, source_file: sourceFile, confidence,
        evidence: `Lecture vectorielle : tronçons dont le libellé indique un calorifuge, échelle ${scale}.`,
      });
    }
  }
  for (const surface of reading.surfaces) {
    if (surface.polygon_m2 === null || surface.polygon_m2 <= 0) continue;
    doubts.push([]);
    items.push({
      designation: `Surface « ${surface.room} »`, quantity: pricedSurfaceQuantity(surface, reading.scale.status)!, unit: "m2", ...surfaceWording(surface, pageScale),
      source_page: reading.page, source_file: sourceFile, confidence: VECTOR_ITEM_CONFIDENCE.labelled,
    });
  }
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
