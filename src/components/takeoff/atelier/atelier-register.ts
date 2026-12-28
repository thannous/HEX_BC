import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { foldText } from "@/lib/text/fold";

import type { ItemListSnapshotItem } from "../AddManualPosteDialog";
import { atelierProofs, type AtelierProof } from "../atelier-review-navigation";

export type RegisterFilter = {
  query: string;
  system: string;
  filter: "all" | "pending" | "located" | "unlocated";
  folded: ReadonlySet<string>;
};

export const INITIAL_REGISTER_FILTER: RegisterFilter = { query: "", system: "", filter: "all", folded: new Set() };
export type RegisterIndex = ReadonlyMap<string, ItemListSnapshotItem>;

// Keep a network's spelling. In particular, never infer a network from a DPGF chapter or
// turn a suggested classification of a single stroke into the system of the whole post.
export function registerSystem(item?: ItemListSnapshotItem) {
  const name = item?.qualifiers?.network?.trim().replace(/\s+/g, " ");
  return { name: name || "À classer", key: name ? "network:" + name.toLowerCase() : "unassigned" };
}

export function systemColor(name: string) {
  if (name === "À classer") return "var(--muted-foreground)";
  const hash = Array.from(name.toLowerCase()).reduce((value, char) => (value * 31 + char.charCodeAt(0)) >>> 0, 0);
  return `var(--chart-${1 + hash % 5})`;
}

function searchable(value: string) {
  return foldText(value).replace(/(\d),(?=\d)/g, "$1.").replace(/[ø⌀]\s*/g, "");
}

export function registerGroups(rows: readonly ItemTableResponseLine[], index: RegisterIndex, filters: RegisterFilter, planKey?: string) {
  const groups = new Map<string, { name: string; key: string; rows: ItemTableResponseLine[] }>();
  const words = searchable(filters.query).split(/\s+/).filter(Boolean);
  for (const row of rows) {
    const item = index.get(row.itemId);
    const system = registerSystem(item);
    let group = groups.get(system.key);
    if (!group) {
      group = { ...system, rows: [] };
      groups.set(system.key, group);
    }
    if (filters.system && filters.system !== system.key) continue;
    if (filters.filter === "pending" && row.decision !== "pending") continue;
    if ((filters.filter === "located" || filters.filter === "unlocated") &&
      (atelierProofs(row, planKey).length > 0) !== (filters.filter === "located")) continue;
    if (words.length) {
      const haystack = searchable([row.label, system.name, item?.qualifiers?.diameter, item?.qualifiers?.material,
        row.reference?.dpgfReference, ...row.sectionPath, ...(item?.synonyms ?? []), ...row.readings.map(entry => entry.planName)].join(" "));
      if (!words.every(word => haystack.includes(word))) continue;
    }
    group.rows.push(row);
  }
  // A corrected gap can be the last one for the selected system. Keep its explicit
  // filter visible even at zero, so the selector and the rows cannot disagree.
  if (filters.system && !groups.has(filters.system)) {
    const active = [...index.values()].map(registerSystem).find(system => system.key === filters.system);
    groups.set(filters.system, { key: filters.system, name: (active?.name ?? "À classer") + " (0)", rows: [] });
  }
  return [...groups.values()].sort((a, b) => Number(a.key === "unassigned") - Number(b.key === "unassigned"));
}

export type RegisterMatch = { label: string; target: AtelierProof };

// A stroke can support several distinct posts. Offer all the explicit matches on this
// reading and this sheet. Never select by name, by proximity or by network colour.
export function registerMatches(rows: readonly ItemTableResponseLine[], jobId: string, page: number, planKey: string, vectorId: string) {
  const matches: RegisterMatch[] = [];
  for (const { itemId, label, readings } of rows) {
    for (const reading of readings) {
      const answer = reading.answer;
      if (reading.planKey !== planKey || answer?.jobId !== jobId) continue;
      if (answer.observations.some(entry => entry.page === page && entry.vectorItemId === vectorId)) {
        matches.push({ label, target: { itemId, answerId: answer.answerId, answerRevision: answer.revision, page } });
      }
    }
  }
  return matches;
}
