import { buildHierarchyIndex, clampMaxSectionDepth, resolveSectionLevel } from "./hierarchy";
import { isKitSection, kitComponentIds } from "./kit-presentation";
import { computeEstimateItemNumbering } from "./numbering";
import type { EditorEstimateItem } from "./editor-items";

export function sectionDestinationAllowed(items: readonly EditorEstimateItem[], id: string | null) {
  if (id === null) return true;
  const item = items.find(row => row.id === id);
  return item?.item_type === "section" && !isKitSection(item) && !kitComponentIds(items).has(id);
}

export function sectionPlacement(items: readonly EditorEstimateItem[], parent: string | null, maxDepth?: number) {
  if (!sectionDestinationAllowed(items, parent)) throw new Error("Section de destination inconnue ou non modifiable.");
  const level = parent ? resolveSectionLevel(buildHierarchyIndex(items), parent) : 0;
  if (level === null || level + 1 > clampMaxSectionDepth(maxDepth)) throw new Error("Profondeur de sections dépassée.");
  const prefix = parent ? computeEstimateItemNumbering(items)[parent] : "";
  const siblings = items.filter(row => row.parent_id === parent).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const destination = parent ? prefix + " " + items.find(row => row.id === parent)!.title : "Racine du devis";
  return { level, prefix, destination, offset: siblings.length, siblings: siblings.map(row => [row.id, row.position]) };
}

export type SectionPlacement = ReturnType<typeof sectionPlacement>;
export function sectionNumber(placement: SectionPlacement, index: number) {
  const ordinal = placement.offset + index + 1;
  return placement.prefix ? placement.prefix + "." + ordinal : String(ordinal).padStart(2, "0");
}

export type AppendSections = (parent: string | null, titles: string[], beforeSend: (token: string) => void,
  checkPlacement: (items: EditorEstimateItem[], maxDepth?: number) => void) => Promise<string[] | null>;
