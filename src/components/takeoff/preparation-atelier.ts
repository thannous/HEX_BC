import type { TakeoffVectorViews } from "./review/AtelierVectorViews";
import type { RegisterFilter } from "./atelier/atelier-register";
import { UUID_PATTERN } from "@/lib/value-guards";
import { atelierProofHref } from "@/lib/takeoff/atelier-proof";
import { atelierCountProof, ATELIER_COUNT_PARAM, manualSheets } from "./atelier-review-navigation";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

type Address = Pick<URLSearchParams, "get">;

// One tab-local return, without persisting drawings, measurements or search text.
// Map keys already include the answer revision, logical plan and sheet.
export type PreparationCountMark = { address: string; source: string; markId: string };
type Framing = {
  count?: PreparationCountMark;
  filters: RegisterFilter;
  vectors: ReadonlyMap<string, TakeoffVectorViews>;
  zoom: ReadonlyMap<string, number>;
};
let lastView: { owner: string; framing: Framing } | undefined;

export function rememberPreparationView(owner: string, framing: Framing) {
  lastView = { owner, framing };
}

export function previousPreparationView(owner: string) {
  return lastView?.owner === owner ? lastView.framing : undefined;
}

const returnKeys = ["ligne", "lecture", "feuille", "preuve", "surface", "zoneDeduite", ATELIER_COUNT_PARAM, "objetAtelier"];
function copyPosition(from: Address, to: URLSearchParams) {
  for (const key of returnKeys) {
    const value = from.get(key);
    if (value && value.length <= 200) to.set(key, value);
  }
}

/** Only an address inside the same affaire. No return URL, launch switch or tool command. */
export function preparationReturnHref(projectId: string, search: Address, vector?: string | null) {
  const file = search.get("depuisPreparation");
  const set = search.get("launchPlanSet");
  if (!file || !UUID_PATTERN.test(file) || !set || !UUID_PATTERN.test(set)) return null;
  const next = new URLSearchParams({ view: "takeoff", metreOptions: "1", launchPlanSet: set, metrePlan: file });
  copyPosition(search, next);
  if (vector) next.set("objetAtelier", vector);
  return `/dashboard/affaires/${projectId}?${next}#metre`;
}

/** Resolve the picked plan against the current list, including items outside its first page.
 * A historical analysis without an item table keeps its existing review destination. */
export async function preparationAtelierHref(input: {
  projectId: string; planSetId: string; fileId: string; planKey: string | null; jobId: string;
  measure: boolean; page: number; previous: URLSearchParams; signal: AbortSignal;
}) {
  const { projectId, planSetId, fileId, planKey, jobId, measure, previous, signal } = input;
  const fallback = takeoffReviewHref({ projectId, jobId });
  if (!planKey) return fallback;
  const resume = previous.get("metrePlan") === fileId && !measure;
  const sameSheet = resume && input.page === Number(previous.get("feuille"));
  const resumeCount = sameSheet && previous.get(ATELIER_COUNT_PARAM) === "1";
  const params = new URLSearchParams({ depuisPreparation: fileId, launchPlanSet: planSetId, postePlan: planKey, posteLimit: "100" });
  if (resume && previous.get("ligne")) params.set("posteFocus", previous.get("ligne")!);
  const address = readItemTableAddress(params, "poste");
  while (!signal.aborted) {
    const { page, scope } = await fetchItemTable(projectId, address, true, { signal });
    if (signal.aborted || scope.kind !== "plan" || scope.planKey !== planKey) return fallback;
    const sheets = page.lines.flatMap(row => row.readings.flatMap(({ answer, planKey: key }) => {
      if (!answer || key !== planKey || answer.jobId !== jobId) return [];
      const pages = new Set(answer.observations.flatMap(obs => obs.page === null ? [] : [obs.page]));
      const manual = manualSheets(answer);
      if (manual.length) pages.add(manual.includes(input.page) ? input.page : manual[0]);
      // Counting also covers sheets without a recorded observation. Only reopen the exact count in scope.
      if (resumeCount && row.itemId === previous.get("ligne") && answer.answerId === previous.get("lecture")
        && atelierCountProof(row, answer.answerId, input.page)) pages.add(input.page);
      return [...pages].map(number => ({
        answerId: answer.answerId, itemId: row.itemId, page: number, hasVectorReference: false,
      }));
    }));
    const saved = sameSheet && sheets.find(sheet => sheet.itemId === previous.get("ligne") &&
      sheet.answerId === previous.get("lecture") && sheet.page === Number(previous.get("feuille")));
    const preferred = resume && sheets.find(sheet => sheet.itemId === previous.get("ligne") && sheet.page === input.page);
    const sheet = saved || preferred || sheets.find(target => target.page === input.page) || sheets[0];
    if (sheet) {
      params.set("posteFocus", sheet.itemId);
      if (measure) params.set("mesurer", "1");
      const href = atelierProofHref(projectId, sheet, params.toString());
      if (!saved) return href;
      const [path, search] = href.split("?");
      const next = new URLSearchParams(search);
      copyPosition(previous, next);
      next.set("reprendreAtelier", "1");
      return `${path}?${next}`;
    }
    const offset = page.offset + page.limit;
    if (offset >= page.total || offset <= address.offset) break;
    address.offset = offset;
    address.focusItemId = null;
  }
  return fallback;
}
