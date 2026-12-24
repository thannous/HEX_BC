import type { PdfPageFailure } from "@/components/takeoff/review/usePdfPage";
import { formatDecimal } from "@/lib/format/fr";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { CLASS_SOURCE_LABELS, isModelSource, type ClassSource } from "@/lib/takeoff/vectors/classify";
import { foldSubNetwork, preferredSpelling } from "@/lib/takeoff/vectors/vocabulary";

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

/** What a card alone proposes stands apart: its length is no part of its network's. */
const PROPOSED = " · proposé par l’IA";

export function networkLabel(item: VectorPage["items"][number]) {
  return `${item.geometry.network ?? "à revoir"}${item.geometry.proposed ? PROPOSED : ""}`;
}

/** The order of the toggles, which gives the networks their colours: what a card proposes comes last, and changes no other's. */
export function byNetworkLabel(left: string, right: string) {
  return Number(left.endsWith(PROPOSED)) - Number(right.endsWith(PROPOSED)) || (left < right ? -1 : 1);
}

/** The network of an item as the inspector names it: its network, then the sub-network its plan labels print (« EF · EF-Nord »). */
export function networkDisplayLabel(item: VectorPage["items"][number]) {
  return item.geometry.sub_network ? `${networkLabel(item)} · ${item.geometry.sub_network}` : networkLabel(item);
}

/** The length of each sub-network of a network, spelled as most of its items print it, in its toggle's words (« Dont EF-Nord 12.00 m »). */
export function subNetworkLengths(items: VectorPage["items"], network: string) {
  const lengths = new Map<string, { spellings: Map<string, number>; length: number }>();
  for (const item of items) {
    const name = item.geometry.sub_network;
    if (item.geometry.kind !== "network" || !name || networkLabel(item) !== network) continue;
    const key = foldSubNetwork(name);
    const entry = lengths.get(key) ?? { spellings: new Map<string, number>(), length: 0 };
    entry.spellings.set(name, (entry.spellings.get(name) ?? 0) + 1);
    entry.length += item.geometry.length_m ?? 0;
    lengths.set(key, entry);
  }
  const parts = [...lengths.values()].map(({ spellings, length }) => ({ name: preferredSpelling(spellings) ?? "", length }))
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  return parts.length ? `Dont ${parts.map((part) => `${part.name} ${formatDecimal(part.length, 2)} m`).join(" · ")}` : null;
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
