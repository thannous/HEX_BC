import type { PlanLayerPoint, PlanLayersResponse } from "./plan-layers/contracts";

/**
 * « Déjà pris »: on the plan of a poste's detail, what other postes already took on the page shown, in a neutral grey
 * under the poste's own elements, so that nothing is counted twice and what is left to count stands out. Taken means:
 * a count mark a poste retained (its current reading of this copy of the plan), a tracé (a length, a surface) laid for a
 * poste and not removed. A proposal, a mark to attribute or a removed one is nobody's yet. The poste shown is never in
 * grey: its own elements keep their look. This module holds what is pure: whether the member wants it (on until they
 * turn it off, kept per device as « Surbrillance du poste »), what the page holds, and what is said of it.
 */

const PREFIX = "mergeone:takeoff:already-taken:v1:";

/** The browser's entry for a member; one for the device when the member is not known yet. */
export function alreadyTakenKey(viewer: { tenantId?: string | null; userId?: string | null }) {
  return `${PREFIX}${viewer.tenantId && viewer.userId ? JSON.stringify([viewer.tenantId, viewer.userId]) : "device"}`;
}

// When the browser keeps nothing (storage refused), a choice still lasts for the page.
const inPage = new Map<string, boolean>();
const listeners = new Set<() => void>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** Whether the member shows it on this device: on unless they turned it off; an unreadable entry is the default. */
export function readAlreadyTaken(key: string): boolean {
  const kept = inPage.get(key);
  if (kept !== undefined) return kept;
  try {
    return storage()?.getItem(key) !== "off";
  } catch {
    return true;
  }
}

/** Keeps the member's choice on this device and tells every reader in this page. */
export function writeAlreadyTaken(key: string, on: boolean) {
  try {
    const store = storage();
    if (!store) throw new Error("no storage");
    store.setItem(key, on ? "on" : "off");
    inPage.delete(key);
  } catch {
    inPage.set(key, on);
  }
  listeners.forEach((listener) => listener());
}

/** For useSyncExternalStore: this page's changes, and another tab's through the storage event. */
export function subscribeAlreadyTaken(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** A poste that took something on the page: its designation and what it took there, as said. */
export type AlreadyTakenPoste = { itemId: string; label: string; taken: string };

/** A retained mark, once per mark: the postes that retained it (most often one). */
export type AlreadyTakenMark = { key: string; x: number; y: number; itemIds: string[] };
/** A tracé of another poste. */
export type AlreadyTakenTrace = { key: string; kind: "length" | "surface"; points: readonly PlanLayerPoint[]; itemIds: string[] };

export type AlreadyTakenPage = {
  page: number;
  marks: AlreadyTakenMark[];
  traces: AlreadyTakenTrace[];
  postes: Map<string, AlreadyTakenPoste>;
};

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/**
 * What the page holds that other postes took, from the sheet's layers (plan-layers): the retained marks, one per mark
 * whatever the number of postes that retained it, and the tracés, without the poste shown (`shownItemId`) nor any item
 * `skipped` (drawn in colour by « Calques du plan », the member's own choice there). Each poste is said by its
 * designation and what it took on this page: « 4 repères retenus · 12,5 ml ».
 */
export function alreadyTakenOnPage(data: PlanLayersResponse, shownItemId: string, skipped: (itemId: string) => boolean = () => false):
  AlreadyTakenPage {
  const shown = shownItemId.toLowerCase();
  const kept = (itemId: string) => itemId !== shown && !skipped(itemId);
  const byMark = new Map<string, AlreadyTakenMark>();
  // A mark the poste shown holds is drawn as its own: never again in grey.
  const ownMarks = new Set(data.countMarks.filter((mark) => mark.itemId.toLowerCase() === shown).map((mark) => mark.id.toLowerCase()));
  const counts = new Map<string, number>();
  for (const mark of data.countMarks) {
    const itemId = mark.itemId.toLowerCase();
    if (mark.state !== "retained" || !kept(itemId)) continue;
    counts.set(itemId, (counts.get(itemId) ?? 0) + 1);
    const id = mark.id.toLowerCase();
    if (ownMarks.has(id)) continue;
    const known = byMark.get(id);
    if (known) { if (!known.itemIds.includes(itemId)) known.itemIds.push(itemId); continue; }
    byMark.set(id, { key: id, x: mark.x, y: mark.y, itemIds: [itemId] });
  }
  const lengths = new Map<string, { metres: number; complete: boolean }>();
  const surfaces = new Map<string, { squareMetres: number; complete: boolean }>();
  const traces: AlreadyTakenTrace[] = [];
  for (const trace of data.traces) {
    const itemId = trace.itemId.toLowerCase();
    if (!kept(itemId)) continue;
    traces.push({ key: trace.id.toLowerCase(), kind: trace.kind, points: trace.points, itemIds: [itemId] });
    if (trace.kind === "length") {
      const sum = lengths.get(itemId) ?? { metres: 0, complete: true };
      if (trace.value?.unit === "m") sum.metres += trace.value.value; else sum.complete = false;
      lengths.set(itemId, sum);
    } else {
      const sum = surfaces.get(itemId) ?? { squareMetres: 0, complete: true };
      if (trace.value?.unit === "m2") sum.squareMetres += trace.value.value; else sum.complete = false;
      surfaces.set(itemId, sum);
    }
  }
  const postes = new Map<string, AlreadyTakenPoste>();
  for (const item of data.items) {
    const itemId = item.itemId.toLowerCase();
    if (!kept(itemId)) continue;
    const parts: string[] = [];
    const count = counts.get(itemId) ?? 0;
    if (count) parts.push(count === 1 ? "1 repère retenu" : `${count} repères retenus`);
    const length = lengths.get(itemId);
    if (length) parts.push(length.complete ? `${NUMBER.format(length.metres)} ml` : "longueur sans échelle");
    const surface = surfaces.get(itemId);
    if (surface) parts.push(surface.complete ? `${NUMBER.format(surface.squareMetres)} m²` : "surface sans échelle");
    if (parts.length) postes.set(itemId, { itemId, label: item.label, taken: parts.join(" · ") });
  }
  return { page: data.page, marks: [...byMark.values()], traces, postes };
}

/** What a grey element says: who took it, and what that poste took on this page. */
export function alreadyTakenSaying(poste: AlreadyTakenPoste) {
  return `Déjà pris par « ${poste.label} » · ${poste.taken} sur cette page`;
}

/** What the layer says of the page, for assistive technology, once read. */
export function alreadyTakenSummary(page: Pick<AlreadyTakenPage, "postes">) {
  const count = page.postes.size;
  return count === 0 ? "Rien n’est déjà pris par un autre poste sur cette page"
    : `Déjà pris sur cette page par ${count === 1 ? "1 autre poste" : `${count} autres postes`}`;
}

export const ALREADY_TAKEN_WORDS = {
  tool: "Déjà pris",
  open: "Ouvrir le poste",
  close: "Fermer",
  element: "Élément déjà pris",
} as const;
