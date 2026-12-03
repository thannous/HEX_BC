import type { ItemTableResponse, ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { UUID_PATTERN } from "@/lib/value-guards";

export const ATELIER_REVIEW_PARAM = "revue";
export const ATELIER_REVIEW_VALUE = "affaire";
const PROOF_PARAMS = ["lecture", "feuille", "preuve", "surface", "zoneDeduite"];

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

export function atelierProofs(row: ItemTableResponseLine, planKey?: string): AtelierProof[] {
  return row.readings.flatMap(({ answer, planKey: key }) => {
    if (!answer || (planKey && key !== planKey)) return [];
    return [...new Set(answer.observations.map(({ page }) => page))].flatMap(page =>
      page === null ? [] : [{ itemId: row.itemId, answerId: answer.answerId, answerRevision: answer.revision, page }]);
  });
}

export function createAtelierReviewNavigation({ projectId, lifetime, query, data, location, navigate, visits, canLeavePlan }: {
  projectId: string;
  lifetime?: () => AbortSignal | undefined;
  query: string;
  data: ItemTableResponse;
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

  function filter(gaps: boolean, section?: string | null) {
    if (!current() || !canLeavePlan()) return null;
    const fromItems = readAtelierOpeningItemId(address);
    return move({ ...(fromItems && { depuisPostes: null, posteDecision: null, posteFocus: null }),
      posteGap: gaps ? "review" : null, ...(section !== undefined && { posteSection: section }),
      posteOffset: null, ligne: null, repere: null, lecture: null, feuille: null, preuve: null, surface: null, zoneDeduite: null });
  }

  function open(proof: AtelierProof, assisted = false) {
    if (!current() || (assisted && !canLeavePlan())) return null;
    const row = data.page.lines.find(({ itemId }) => itemId === proof.itemId);
    if (!row || !atelierProofs(row).some(target => target.answerId === proof.answerId &&
        target.answerRevision === proof.answerRevision && target.page === proof.page)) return null;
    if (currentProof(proof)) return visits.read();
    const repere = `${proof.answerId}:${proof.page}`;
    if (!workshop) move({ ligne: proof.itemId, repere }, true);
    move({ ligne: proof.itemId, repere, lecture: proof.answerId, feuille: String(proof.page),
      preuve: null, surface: null, zoneDeduite: null });
    return visits.read();
  }

  return { data, query, workshop, lifetime, current, currentProof, filter, open,
    paginate: (offset: number) => move({ posteOffset: String(offset), ligne: null, repere: null }),
    selectReceipt: (id: string | null) => move({ preuve: id }, true),
  };
}

export type AtelierReviewNavigation = ReturnType<typeof createAtelierReviewNavigation>;
