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

/**
 * A poste that took something on the page: its designation (null when it is no longer in the current list: a removed
 * poste, which cannot be opened), and what it took, here and over the whole copy of the plan.
 */
export type AlreadyTakenPoste = { itemId: string; label: string | null; taken: string;
  /** Its current decision accepts its marks (« Valider 4 u »): said « Validé pour », not « Déjà pris par ». */
  accepted: boolean };

/**
 * A taken mark, once per mark: the postes that took it (most often one). `contested`: the poste shown holds the same
 * mark without having taken it (a proposal, a mark to attribute): retaining it would count it twice.
 */
export type AlreadyTakenMark = { key: string; x: number; y: number; itemIds: string[]; contested: boolean };
/** A tracé of another poste. */
export type AlreadyTakenTrace = { key: string; kind: "length" | "surface"; points: readonly PlanLayerPoint[]; itemIds: string[] };

export type AlreadyTakenPage = {
  page: number;
  marks: AlreadyTakenMark[];
  traces: AlreadyTakenTrace[];
  postes: Map<string, AlreadyTakenPoste>;
  /** The page holds more retained marks than the read keeps: what is shown as taken is incomplete. */
  incomplete: boolean;
};

const NUMBER = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

/** « 2 repères ici · 7 au total », « 12,5 ml ici · 30 ml au total »: the total when it is known. */
const hereAndTotal = (here: string, total: string | null) => (total === null ? `${here} ici` : `${here} ici · ${total} au total`);
const marksWord = (count: number) => (count === 1 ? "1 repère" : `${count} repères`);

/**
 * What the page holds that other postes took, from the sheet's layers (plan-layers): the marks taken, one per mark
 * whatever the number of postes that took it, and the tracés, without the poste shown (`shownItemId`) nor any item
 * `skipped` (drawn in colour by « Calques du plan », the member's own choice there). A mark is taken by a poste that
 * retained it, or whose current decision accepts its marks (`acceptedAnswerIds`) while it is still attributed to it
 * (proposed, to attribute); a removed mark is nobody's. A mark the poste shown took too is its own and is not drawn
 * again; one it only holds as a proposal stays, `contested`. Each poste is said by its designation and what it took, on
 * this page and in all: « 2 repères ici · 7 au total ».
 */
export function alreadyTakenOnPage(data: PlanLayersResponse, shownItemId: string, skipped: (itemId: string) => boolean = () => false):
  AlreadyTakenPage {
  const shown = shownItemId.toLowerCase();
  const kept = (itemId: string) => itemId !== shown && !skipped(itemId);
  const byMark = new Map<string, AlreadyTakenMark>();
  const accepted = new Set(data.acceptedAnswerIds.map((id) => id.toLowerCase()));
  const taken = (mark: PlanLayersResponse["countMarks"][number]) => mark.state === "retained" || accepted.has(mark.answerId.toLowerCase());
  const ownTaken = new Set<string>();
  const ownHeld = new Set<string>();
  for (const mark of data.countMarks) {
    if (mark.itemId.toLowerCase() !== shown) continue;
    ownHeld.add(mark.id.toLowerCase());
    if (taken(mark)) ownTaken.add(mark.id.toLowerCase());
  }
  const counts = new Map<string, number>();
  const acceptedItems = new Set<string>();
  for (const mark of data.countMarks) {
    const itemId = mark.itemId.toLowerCase();
    if (!taken(mark) || !kept(itemId)) continue;
    counts.set(itemId, (counts.get(itemId) ?? 0) + 1);
    if (accepted.has(mark.answerId.toLowerCase())) acceptedItems.add(itemId);
    const id = mark.id.toLowerCase();
    if (ownTaken.has(id)) continue;
    const known = byMark.get(id);
    if (known) { if (!known.itemIds.includes(itemId)) known.itemIds.push(itemId); continue; }
    byMark.set(id, { key: id, x: mark.x, y: mark.y, itemIds: [itemId], contested: ownHeld.has(id) });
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
  const items = new Map(data.items.map((item) => [item.itemId.toLowerCase(), item]));
  const postes = new Map<string, AlreadyTakenPoste>();
  // Every poste that took something here, even one the summaries miss: a grey element always names its poste.
  for (const itemId of new Set([...counts.keys(), ...lengths.keys(), ...surfaces.keys()])) {
    const item = items.get(itemId);
    const parts: string[] = [];
    const count = counts.get(itemId) ?? 0;
    const countTotal = (acceptedItems.has(itemId) ? item?.acceptedCountMarksTotal : item?.retainedCountMarksTotal) ?? null;
    if (count) parts.push(hereAndTotal(marksWord(count), countTotal === null || countTotal < count ? null : String(countTotal)));
    const length = lengths.get(itemId);
    const lengthTotal = item?.lengthMTotal ?? null;
    if (length) parts.push(length.complete ? hereAndTotal(`${NUMBER.format(length.metres)} ml`,
      lengthTotal === null ? null : `${NUMBER.format(lengthTotal)} ml`) : "longueur sans échelle");
    const surface = surfaces.get(itemId);
    const surfaceTotal = item?.surfaceM2Total ?? null;
    if (surface) parts.push(surface.complete ? hereAndTotal(`${NUMBER.format(surface.squareMetres)} m²`,
      surfaceTotal === null ? null : `${NUMBER.format(surfaceTotal)} m²`) : "surface sans échelle");
    postes.set(itemId, { itemId, label: item?.listed ? item.label : null, taken: parts.join(" ; "), accepted: acceptedItems.has(itemId) });
  }
  return { page: data.page, marks: [...byMark.values()], traces, postes, incomplete: data.truncated.retainedCountMarks };
}

/** What a grey element says: who took it (or that its poste left the list), and what that poste took. */
export function alreadyTakenSaying(poste: AlreadyTakenPoste) {
  const who = poste.label === null ? ALREADY_TAKEN_WORDS.removed
    : poste.accepted ? `Validé pour « ${poste.label} »` : `Déjà pris par « ${poste.label} »`;
  return `${who} · ${poste.taken}`;
}

/** What the layer says of the page, for assistive technology, once read. */
export function alreadyTakenSummary(page: Pick<AlreadyTakenPage, "postes" | "incomplete">) {
  const count = page.postes.size;
  const said = count === 0 ? "Rien n’est déjà pris par un autre poste sur cette page"
    : `Déjà pris sur cette page par ${count === 1 ? "1 autre poste" : `${count} autres postes`}`;
  return page.incomplete ? `${said} (${ALREADY_TAKEN_WORDS.incomplete})` : said;
}

export const ALREADY_TAKEN_WORDS = {
  tool: "Déjà pris",
  open: "Ouvrir le poste",
  close: "Fermer",
  element: "Élément déjà pris",
  removed: "Déjà pris par un poste retiré de la liste",
  /** On the poste shown's own proposal that another poste retained or validated. */
  contested: "Proposé aussi pour ce poste : le retenir le compterait deux fois.",
  incomplete: "lecture incomplète : la page porte trop de repères retenus",
} as const;
