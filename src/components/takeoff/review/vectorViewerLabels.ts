import type { PdfPageFailure } from "@/components/takeoff/review/usePdfPage";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { CLASS_SOURCE_LABELS, isModelSource, type ClassSource } from "@/lib/takeoff/vectors/classify";

/** The words of the Atelier's vector viewer (TakeoffVectorViewer): its network toggles, their sources, its plan notes. */

type VectorPage = TakeoffVectorReadingResponse["pages"][number];

export const SURFACES = "Surfaces";

export const percent = (value: number) => `${Math.round(value * 100)} %`;

/**
 * How each network's class was read, from the groups its items measure: sources in order, a model's (Decisions, the
 * local plan's) at its lowest confidence.
 */
export function networkSources(page: VectorPage | null) {
  const groups = new Map((page?.reading.groups ?? []).map((group) => [group.id, group]));
  const found = new Map<string, { sources: Set<ClassSource>; lowest: Map<ClassSource, number> }>();
  for (const item of page?.items ?? []) {
    if (item.geometry.kind !== "network") continue;
    const entry = found.get(networkLabel(item)) ?? { sources: new Set<ClassSource>(), lowest: new Map<ClassSource, number>() };
    found.set(networkLabel(item), entry);
    for (const id of item.geometry.groups) {
      const group = groups.get(id);
      // A shared legend colour decided per run by the labels has no class of its own.
      const source = (group?.source ?? (group && group.candidates.length > 0 ? "label" : null)) as ClassSource | null;
      if (!source || !(source in CLASS_SOURCE_LABELS)) continue;
      entry.sources.add(source);
      if (isModelSource(source) && group?.confidence != null) entry.lowest.set(source, Math.min(entry.lowest.get(source) ?? 1, group.confidence));
    }
  }
  // In one order (keywords, legend, labels, document, user, Decisions, ChatGPT local), whatever the order of the item's groups.
  const order = Object.keys(CLASS_SOURCE_LABELS) as ClassSource[];
  return new Map([...found].map(([name, { sources, lowest }]) => [name, order.filter((source) => sources.has(source))
    .map((source) => (lowest.has(source) ? `${CLASS_SOURCE_LABELS[source]} ${percent(lowest.get(source) as number)}` : CLASS_SOURCE_LABELS[source]))
    .join(", ")]));
}

export function networkLabel(item: VectorPage["items"][number]) {
  return item.geometry.network ?? "à revoir";
}

/** The toggle an item follows: its network (an insulation with its pipe), « Surfaces » for a room polygon. */
export function toggleOf(item: VectorPage["items"][number]) {
  return item.geometry.kind === "surface" ? SURFACES : networkLabel(item);
}

/** Why the page's plan is not drawn under its geometry, in the viewer's words. */
export function planMessage(failure: PdfPageFailure | null, unavailable: string | null) {
  switch (failure) {
    case "unavailable": return unavailable ?? "Le plan source de cette page n’est pas disponible ; la géométrie reste visible.";
    case "load_failed": return unavailable ?? "Le plan de cette page n’a pas pu être affiché ; la géométrie reste visible.";
    case "page_missing":
    case "render_failed": return "Le plan de cette page n’a pas pu être affiché ; la géométrie reste visible.";
    default: return "";
  }
}
