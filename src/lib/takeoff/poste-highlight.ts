import { browserStorage, createPrefixedStore } from "./browser-preference-store";
import { labelTokens, ownCitedTerms } from "./cited-terms";
import type { TakeoffCountMarkPageFacts } from "./count-marks";
import { PLAN_BRING, unionBoxes, type PlanBox } from "./plan-bring";
import { searchPlanSheet, type PlanSearchSheetIndex } from "./plan-search";

/**
 * « Surbrillance du poste »: when a poste is shown on its plan (poste detail, Atelier review), the elements located for it
 * on the page shown (its count marks the plan draws: machine proposals and the members' marks) stand out from the plan as
 * « Symboles identiques » sets its copies apart, with the same « Affichage ». This module holds what is pure: whether the
 * member wants it (kept per device, as the display), the box the plan is brought to, where else the poste has elements,
 * and what the bar says, and, for an answer with no element located, the text its reading cites (posteHighlightCited).
 * Positions are normalised on the visible page, from its top left corner.
 */

const PREFIX = "mergeone:takeoff:poste-highlight:v1:";

/** The browser's entry for a member; one for the device when the member is not known yet. */
export function posteHighlightKey(viewer: { tenantId?: string | null; userId?: string | null }) {
  return `${PREFIX}${viewer.tenantId && viewer.userId ? JSON.stringify([viewer.tenantId, viewer.userId]) : "device"}`;
}

// When the browser keeps nothing (storage refused), a choice still lasts for the page.
const inPage = new Map<string, string>();
const posteHighlight = createPrefixedStore(PREFIX);

/** What the member chose: whether the highlight shows (on until they turn it off), and which elements it shows. */
export const POSTE_HIGHLIGHT_GROUPS = ["all", "label", "room"] as const;
export type PosteHighlightGroupChoice = (typeof POSTE_HIGHLIGHT_GROUPS)[number];
export type PosteHighlightChoice = { on: boolean; group: PosteHighlightGroupChoice };
export const POSTE_HIGHLIGHT_DEFAULT: PosteHighlightChoice = Object.freeze({ on: true, group: "all" });

// One object per stored text, so that a store read twice gives the same value (useSyncExternalStore).
const parsed = new Map<string, PosteHighlightChoice>();

/** The member's choice on this device; a missing or unknown part is the default, so a stored entry never breaks it. */
export function readPosteHighlight(key: string): PosteHighlightChoice {
  let text: string | null = inPage.get(key) ?? null;
  if (text === null) {
    try {
      text = browserStorage()?.getItem(key) ?? null;
    } catch {
      text = null;
    }
  }
  if (text === null) return POSTE_HIGHLIGHT_DEFAULT;
  const known = parsed.get(text);
  if (known) return known;
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const group = POSTE_HIGHLIGHT_GROUPS.find((value) => value === record.group) ?? POSTE_HIGHLIGHT_DEFAULT.group;
  const value = Object.freeze({ on: record.on !== false, group });
  parsed.set(text, value);
  return value;
}

/** Keeps a change of the member's choice on this device and tells every reader in this page. */
export function writePosteHighlight(key: string, part: Partial<PosteHighlightChoice>) {
  const next = { ...readPosteHighlight(key), ...part };
  const text = JSON.stringify({ on: next.on !== false, group: POSTE_HIGHLIGHT_GROUPS.includes(next.group) ? next.group : "all" });
  try {
    const store = browserStorage();
    if (!store) throw new Error("no storage");
    store.setItem(key, text);
    inPage.delete(key);
  } catch {
    inPage.set(key, text);
  }
  posteHighlight.notify();
}

/** For useSyncExternalStore: this page's changes, and another tab's through the storage event. */
export const subscribePosteHighlight = posteHighlight.subscribe;

/**
 * Where an element was located, as the bar tells them apart:
 * - « schéma »: a label read where the analysis read it (`label_text`, `label_ocr`, any `label_…` method): a printed word
 *   such as « WC » in a « TYPE » sanitary schematic or in the plan's text;
 * - « pièces »: a fixture located in the rooms of the floor plan: every other machine method (vision tiles, a vision block,
 *   vector or symbol readings, methods still to come) and the members' own marks.
 * A machine mark is « schéma » only when every proposal it holds is a label's.
 */
export type PosteHighlightGroup = "label" | "room";
export const isLabelMethod = (method: string) => method.startsWith("label_");
export function posteHighlightGroup(mark: { origin: "machine" | "manual"; proposals?: readonly { method: string }[] | null }):
  PosteHighlightGroup {
  const proposals = mark.proposals ?? [];
  return mark.origin === "machine" && proposals.length > 0 && proposals.every(({ method }) => isLabelMethod(method)) ? "label" : "room";
}

/** The elements shown for a choice: all of them, or one group; a choice whose group the page lacks shows all. */
export function posteHighlightChosen<T extends { group: PosteHighlightGroup }>(marks: readonly T[], choice: PosteHighlightGroupChoice) {
  if (choice === "all") return marks;
  const chosen = marks.filter((mark) => mark.group === choice);
  return chosen.length ? chosen : marks;
}

/** How many of each group the page holds, and whether the bar offers the choice (both groups present). */
export function posteHighlightGroups(marks: readonly { group: PosteHighlightGroup }[]) {
  const label = marks.filter((mark) => mark.group === "label").length;
  return { label, room: marks.length - label, both: label > 0 && label < marks.length };
}

/** Around the elements brought together, this share of their extent stays free on each side. */
const MARGIN = 0.08;

/**
 * The box to bring so that the plan fits every highlighted element of the page: the union of their boxes with a margin.
 * The shared rule (plan-bring.ts) shows a box at PLAN_BRING.share of the free area, made for one target among its
 * surroundings; a group is shown nearly whole: the box handed to it is the union shrunk around its centre by that share.
 * The rule's floor (the fitted sheet) and ceiling (a lone small element never blown up) stay its own.
 */
export function posteHighlightBringBox(boxes: readonly PlanBox[]): PlanBox | null {
  const union = unionBoxes(boxes);
  if (!union) return null;
  const factor = PLAN_BRING.share * (1 + 2 * MARGIN);
  const cx = (union.x0 + union.x1) / 2, cy = (union.y0 + union.y1) / 2;
  const half = { x: ((union.x1 - union.x0) * factor) / 2, y: ((union.y1 - union.y0) * factor) / 2 };
  return { x0: cx - half.x, y0: cy - half.y, x1: cx + half.x, y1: cy + half.y };
}

/** The marks a page holds that the plan draws (proposed, to attribute, retained, pending), as the server counts them. */
export const drawnOnPage = (facts: Pick<TakeoffCountMarkPageFacts, "proposed" | "toAttribute" | "retained" | "pending">) =>
  facts.proposed + facts.toAttribute + facts.retained + facts.pending;

/** The other pages where the poste has elements located, in page order, each with how many. */
export function posteHighlightOtherPages(pages: readonly TakeoffCountMarkPageFacts[], shown: number) {
  return pages.filter((facts) => facts.page !== shown && drawnOnPage(facts) > 0)
    .map((facts) => ({ page: facts.page, count: drawnOnPage(facts) }))
    .sort((a, b) => a.page - b.page);
}

const elements = (count: number) => (count === 1 ? "1 élément situé" : `${count} éléments situés`);

/** « 9 comptés », and « au total » when the answer read several pages: the page's share is not mistaken for the whole. */
const countedWords = (counted: number, overall: boolean) =>
  `${counted} ${counted === 1 ? "compté" : "comptés"}${overall ? " au total" : ""}`;

/**
 * What the bar says of the page shown, by where its elements were located: both groups there, « 4 dans le schéma · 4 dans
 * les pièces » (then « · 9 comptés » when the answer counted them); one group, « 7 éléments situés dans les pièces sur 9
 * comptés ». `overall`: the answer read several pages, its count is said « au total ». `announced`: what the live region
 * reads, the total first.
 */
export function posteHighlightStatus(groups: { label: number; room: number }, counted: number | null, overall = false) {
  const total = groups.label + groups.room;
  if (groups.label && groups.room) {
    const text = `${groups.label} dans le schéma · ${groups.room} dans les pièces${counted === null ? "" : ` · ${countedWords(counted, overall)}`}`;
    return { text, announced: `${elements(total)} : ${text}` };
  }
  const text = `${elements(total)} ${groups.label ? "dans le schéma" : "dans les pièces"}${counted === null ? "" : ` sur ${countedWords(counted, overall)}`}`;
  return { text, announced: text };
}

/** The poste's elements are on another page only: « 4 éléments situés en page 3 ». */
export const posteHighlightElsewhere = (count: number, page: number) => `${elements(count)} en page ${page}`;

/** An observation of the answer as the detail shows it: only what it counted (a contribution) says what was read. */
export type PosteHighlightObservation = { page: number | null; evidence: string | null; role: string };

/**
 * The evidences of the answer's observations on the page shown that cite terms of their own (cited-terms.ts: quotes,
 * else capital words), the poste's own label never standing in: what the fallback reads, and whether it reads at all.
 */
export function posteHighlightCitedEvidence(observations: readonly PosteHighlightObservation[], page: number) {
  return observations.flatMap((observation) => observation.role === "contribution" && observation.page === page
    && observation.evidence && ownCitedTerms(observation.evidence).length ? [observation.evidence] : []);
}

/** Whether a hit's text holds the term as whole words (« LM » is not in « FILM »), a plural of the plan's allowed. */
function wholeWords(text: string, wanted: string) {
  const tokens = labelTokens(text).map((token) => token.text);
  for (let first = 0; first < tokens.length; first += 1) {
    let joined = "";
    for (let last = first; last < tokens.length && joined.length < wanted.length + 1; last += 1) {
      joined += tokens[last];
      if (joined === wanted || (wanted.length >= 3 && joined.length === wanted.length + 1 &&
        joined.startsWith(wanted) && (joined.endsWith("s") || joined.endsWith("x")))) return true;
    }
  }
  return false;
}

export type PosteHighlightCitedHit = { id: string; box: PlanBox };
export type PosteHighlightCited = { terms: string[]; hits: PosteHighlightCitedHit[] };
const NOTHING_CITED: PosteHighlightCited = { terms: [], hits: [] };
const overlaps = (left: PlanBox, right: PlanBox) => left.x0 <= right.x1 && right.x0 <= left.x1 && left.y0 <= right.y1 && right.y0 <= left.y1;

/**
 * An answer with no element located on the page shown (a reading from before positions were recorded): the occurrences,
 * in the page's text layer (plan-search.ts), of what its observations there cite, outside the legend and the title block,
 * whole words only, one per place. Shown as its elements would be, they count nothing and are no mark: « Situer sur le
 * plan » makes marks of them, to verify. `terms`: the terms found, as the evidence writes them.
 */
export function posteHighlightCited(index: PlanSearchSheetIndex, evidences: readonly string[]): PosteHighlightCited {
  const occurrences = new Map<string, ReturnType<typeof searchPlanSheet>>();
  const found = (term: string) => {
    const known = occurrences.get(term);
    if (known) return known;
    const wanted = labelTokens(term).map(token => token.text).join("");
    const labels = new Map<string, boolean>();
    const hits = searchPlanSheet(index, term).filter(hit => {
      if (hit.zone !== null) return false;
      const knownLabel = labels.get(hit.text);
      if (knownLabel !== undefined) return knownLabel;
      const matches = wholeWords(hit.text, wanted);
      labels.set(hit.text, matches);
      return matches;
    });
    occurrences.set(term, hits);
    return hits;
  };
  const terms: string[] = [], hits: PosteHighlightCitedHit[] = [];
  const folded = new Set<string>();
  for (const evidence of evidences) {
    for (const term of ownCitedTerms(evidence, (each) => found(each).length > 0)) {
      const key = labelTokens(term).map((token) => token.text).join(" ");
      if (folded.has(key)) continue;
      folded.add(key);
      // Results of one query arrive in page order. Only compare with earlier
      // terms in the same horizontal band. Keep touching boxes inclusive.
      const matches = found(term);
      const earlier = hits.toSorted((a, b) => a.box.y0 - b.box.y0);
      let start = 0;
      const place = matches.filter((hit) => {
        const box = hit.planBox;
        while (start < earlier.length && earlier[start].box.y1 < box.y0) start++;
        for (let i = start; i < earlier.length && earlier[i].box.y0 <= box.y1; i++) {
          if (overlaps(earlier[i].box, box)) return false;
        }
        return true;
      });
      if (!place.length) continue;
      terms.push(term);
      hits.push(...place.map((hit) => ({ id: hit.id, box: hit.planBox })));
    }
  }
  return hits.length ? { terms, hits } : NOTHING_CITED;
}

/** At most this many cited terms are named in the bar; the rest are counted. */
const CITED_NAMED = 2;
/** « Aucun élément situé · texte cité par la lecture : « SEPARATEUR EU GRAISSE » ». */
export function posteHighlightCitedStatus(terms: readonly string[]) {
  const named = terms.slice(0, CITED_NAMED).map((term) => `« ${term} »`).join(", ");
  const more = terms.length > CITED_NAMED ? ` et ${terms.length - CITED_NAMED} autre${terms.length - CITED_NAMED > 1 ? "s" : ""}` : "";
  return `Aucun élément situé · texte cité par la lecture : ${named}${more}`;
}

export const POSTE_HIGHLIGHT_WORDS = {
  tool: "Surbrillance du poste",
  show: "Éléments montrés",
  groups: { all: "Tout", label: "Schéma", room: "Pièces" } as Record<PosteHighlightGroupChoice, string>,
  none: "Aucun élément situé pour ce poste",
  previous: "Élément précédent",
  next: "Élément suivant",
  close: "Fermer la surbrillance",
  goTo: (page: number) => `Aller à la page ${page}`,
  position: (current: number, count: number) => `Élément ${current} sur ${count}`,
  findInRooms: "Trouver dans les pièces",
} as const;
