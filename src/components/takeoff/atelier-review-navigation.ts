import { HAND_ANALYSIS_REASON } from "@/lib/takeoff/hand-analysis-contracts";
import type { ItemTableResponse, ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { UUID_PATTERN } from "@/lib/value-guards";

export const ATELIER_REVIEW_PARAM = "revue";
export const ATELIER_REVIEW_VALUE = "affaire";
export const ATELIER_COUNT_PARAM = "comptage";
const PROOF_PARAMS = ["lecture", "feuille", "preuve", "surface", "zoneDeduite", ATELIER_COUNT_PARAM];

export function returnToAtelierReview(query: string) {
  const search = new URLSearchParams(query);
  for (const name of PROOF_PARAMS) search.delete(name);
  return search.toString();
}

export function readAtelierOpeningItemId(params: URLSearchParams) {
  const itemId = params.get("depuisPostes");
  return params.has("lecture") && itemId && UUID_PATTERN.test(itemId) ? itemId : null;
}

export function readAtelierItemTableAddress(params: URLSearchParams) {
  const address = readItemTableAddress(params, "poste");
  if (address.filter.gap === "review" && !readAtelierOpeningItemId(params)) address.filter.decisions = ["pending"];
  return address;
}

export type AtelierProof = {
  itemId: string;
  answerId: string;
  answerRevision: string;
  page: number;
};

export type AtelierPlanVisit = { query: string; id: number; controller: AbortController };

function proofAddress(query: string) {
  const params = new URLSearchParams(query);
  return params.get(ATELIER_REVIEW_PARAM) === ATELIER_REVIEW_VALUE && params.has("lecture")
    ? JSON.stringify([params.get("ligne"), params.get("lecture"), params.get("feuille")]) : null;
}

export function createAtelierPlanVisits() {
  let visit: AtelierPlanVisit | null = null;
  let sequence = 0;
  return {
    read: () => visit,
    update(query: string, reset = false) {
      const proof = proofAddress(query);
      if (!reset && visit && !visit.controller.signal.aborted && proof === proofAddress(visit.query)) {
        if (visit.query !== query) visit = { ...visit, query };
        return visit;
      }
      visit?.controller.abort();
      visit = proof ? { query, id: ++sequence, controller: new AbortController() } : null;
      return visit;
    },
    dispose() { visit?.controller.abort(); },
  };
}

type Answer = NonNullable<ItemTableResponseLine["readings"][number]["answer"]>;

// The hand command attests the pages but creates no observations. Make those sheets
// navigable without manufacturing a proof, contribution or count.
export function manualSheets(answer: Answer) {
  return answer.reasonCode === HAND_ANALYSIS_REASON ? answer.searchedPages : [];
}

export function atelierProofs(row: ItemTableResponseLine, planKey?: string, includeManual = false, currentPage?: number): AtelierProof[] {
  return row.readings.flatMap(({ answer, planKey: key }) => {
    if (!answer || (planKey && key !== planKey)) return [];
    const manual = includeManual ? manualSheets(answer) : [];
    // The register links to the current sheet. The heading offers all the other
    // sheets, without multiplying every row by the number of pages of the PDF.
    const sheets = manual.length && currentPage ? [manual.includes(currentPage) ? currentPage : manual[0]] : manual;
    return [...new Set([...answer.observations.map(({ page }) => page), ...sheets])].flatMap(page =>
      page === null ? [] : [{ itemId: row.itemId, answerId: answer.answerId, answerRevision: answer.revision, page }]);
  });
}

/** The sheets a count covers: the pages its reading searched and the ones it could not read, in the plan's order. */
export function countPages(answer: Pick<Answer, "searchedPages" | "unreadablePages">) {
  return [...new Set([...answer.searchedPages, ...answer.unreadablePages])].sort((a, b) => a - b);
}

export function atelierCountProof(row: ItemTableResponseLine, answerId: string, page: number): AtelierProof | null {
  if (!isTakeoffCountUnit(row.expectedUnit)) return null;
  const answer = row.readings.find(({ answer }) => answer?.answerId === answerId)?.answer;
  if (!answer || (!answer.searchedPages.includes(page) && !answer.unreadablePages.includes(page))) return null;
  return { itemId: row.itemId, answerId, answerRevision: answer.revision, page };
}

export function firstAtelierCountProof(row: ItemTableResponseLine): AtelierProof | null {
  if (!isTakeoffCountUnit(row.expectedUnit)) return null;
  for (const { answer } of row.readings) {
    const page = answer?.searchedPages[0] ?? answer?.unreadablePages[0];
    if (answer && page !== undefined) return { itemId: row.itemId, answerId: answer.answerId, answerRevision: answer.revision, page };
  }
  return null;
}

export function createAtelierReviewNavigation({ projectId, lifetime, query, data, countLine, pinnedLine, location, navigate, visits, canLeavePlan }: {
  projectId: string;
  lifetime?: () => AbortSignal | undefined;
  query: string;
  data: ItemTableResponse;
  countLine?: ItemTableResponseLine;
  pinnedLine?: ItemTableResponseLine;
  location: () => URL;
  navigate: (query: string, replace: boolean) => void;
  visits: ReturnType<typeof createAtelierPlanVisits>;
  canLeavePlan: () => boolean;
}) {
  const address = new URLSearchParams(query);
  const pathname = `/dashboard/affaires/${projectId}/takeoff`;
  const workshop = address.has("lecture");
  const current = () => {
    const url = location();
    return !lifetime?.()?.aborted && address.get(ATELIER_REVIEW_PARAM) === ATELIER_REVIEW_VALUE &&
      url.pathname === pathname && url.searchParams.toString() === query && data.projectId === projectId;
  };
  const currentProof = (proof: AtelierProof) => address.get("ligne") === proof.itemId
    && address.get("lecture") === proof.answerId && address.get("feuille") === String(proof.page);

  function move(values: Record<string, string | null>, replace = false) {
    const next = new URLSearchParams(address);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const target = next.toString();
    if (target !== query) navigate(target, replace);
    return target;
  }

  function filter(gaps: boolean, section?: string | null, page?: { offset: number; byPercent: boolean; reset: boolean }) {
    if (!current() || !canLeavePlan()) return null;
    const fromItems = readAtelierOpeningItemId(address);
    return move({ ...(fromItems && { depuisPostes: null, posteDecision: null, posteFocus: null }),
      posteGap: gaps ? "review" : null, ...(section !== undefined && { posteSection: section }),
      ...(page?.reset && { postePlan: null, posteFamily: null, posteState: null, posteLocation: null, posteDecision: null, posteAnalyse: null }),
      ...(page && { posteFocus: null }), posteGapOrder: page?.byPercent ? "percent" : null,
      posteOffset: page?.offset ? String(page.offset) : null, ligne: null, repere: null, lecture: null, feuille: null, preuve: null, surface: null, zoneDeduite: null,
      [ATELIER_COUNT_PARAM]: null });
  }

  // A correction may have taken this poste out of the filtered results. Keep only the
  // open poste navigable until the member leaves it, without changing the table.
  const pinned = workshop && pinnedLine?.itemId === address.get("ligne") ? pinnedLine : undefined;
  const findLine = (id: string | null) => data.page.lines.find(row => row.itemId === id)
    ?? (id === pinned?.itemId ? pinned : undefined);

  function open(proof: AtelierProof, assisted = false, count = false) {
    const onCount = address.get(ATELIER_COUNT_PARAM) === "1";
    const sameAnswer = address.get("lecture") === proof.answerId && address.get("ligne") === proof.itemId;
    if (!current() || ((assisted || (count !== onCount) || (onCount && !sameAnswer)) && !canLeavePlan())) return null;
    const row = count && countLine?.itemId === proof.itemId ? countLine : findLine(proof.itemId);
    const allowed = row && (count ? atelierCountProof(row, proof.answerId, proof.page)?.answerRevision === proof.answerRevision
      : atelierProofs(row, undefined, address.has("depuisPreparation")).some(target => target.answerId === proof.answerId &&
        target.answerRevision === proof.answerRevision && target.page === proof.page));
    if (!allowed) return null;
    if (currentProof(proof) && count === onCount) return visits.read();
    const repere = `${proof.answerId}:${proof.page}`;
    if (!workshop) move({ ligne: proof.itemId, repere }, true);
    move({ ligne: proof.itemId, repere, ...(address.has("depuisPreparation") && { objetAtelier: null }),
      lecture: proof.answerId, feuille: String(proof.page),
      preuve: null, surface: null, zoneDeduite: null, [ATELIER_COUNT_PARAM]: count ? "1" : null });
    return visits.read();
  }

  return { data, query, workshop, lifetime, current, currentProof, filter, open, canLeavePlan,
    selected: () => address.get(ATELIER_COUNT_PARAM) === "1" && data.scope.kind === "plan"
      ? (countLine?.itemId === address.get("ligne") ? countLine : undefined) : findLine(address.get("ligne")),
    visit: visits.read,
    openCount: (proof: AtelierProof) => open(proof, false, true),
    paginate: (offset: number) => move({ posteOffset: String(offset), ligne: null, repere: null }),
    selectReceipt: (id: string | null) => move({ preuve: id }, true),
  };
}

export type AtelierReviewNavigation = ReturnType<typeof createAtelierReviewNavigation>;
