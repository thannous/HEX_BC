import type { PlanBox } from "@/lib/takeoff/plan-bring";
import { readPlanTexts } from "@/lib/takeoff/plan-pdf-client";
import { compactSearchText, indexPlanSheet, searchPlanSheet, type PlanSearchHit, type PlanSearchSheetIndex } from "@/lib/takeoff/plan-search";
import { hiddenOptionalContent } from "@/lib/takeoff/plan-traces/drawn-strokes-pdf";
import type { PdfPageState } from "./review/usePdfPage";

type ShownPage = Pick<PdfPageState, "pdfPage" | "optionalContent">;
export type PlanLabelHit = { label: string; box: PlanBox };
export type PlanLabelResult = { status: "ok"; hits: PlanLabelHit[]; total: number; selected?: PlanLabelHit }
  | { status: "no_text" | "hidden_layer" | "unavailable" };

const unavailable = { status: "unavailable" } as const;
const MAX_HITS = 8;

// Keep qualifiers such as PMR. A generic sanitary room is not evidence of a WC.
function alternatives(query: string) {
  const name = compactSearchText(query.trim().replace(/^(?:les?|la|des?|du)\s+|^l['’]/i, ""));
  const wc = /^(?:toilettes?|wc)(.*)$/.exec(name);
  if (wc) return ["wc", "toilette", "toilettes"].map(prefix => prefix + wc[1]);
  const sanitary = /^sanitaires?(.*)$/.exec(name);
  if (sanitary) return ["sanitaire", "sanitaires"].map(prefix => prefix + sanitary[1]);
  return [name];
}

// A search result can cover a note or several labels. The centre of that box
// is not a usable drawing target. Check gaps before collapsing whitespace.
function labelKind({ text, box }: PlanSearchHit, terms: string[]) {
  const words = text.normalize("NFKC").replace(/(wc|toilettes?|sanitaires?)(?=pmr\b|wc|toilettes?|sanitaires?)/giu, "$1 ")
    .match(/[\p{L}\p{M}]+|\p{N}+/gu)?.map(compactSearchText) ?? [];

  // Match whole words including punctuated initials, never “kWc” or “WCAG”.
  const longest = Math.max(...terms.map(term => term.length));
  let match: { start: number; end: number } | undefined;
  for (let start = 0; start < words.length; start++) {
    let phrase = "";
    for (let i = start; i < words.length && phrase.length < longest; i++) {
      phrase += words[i];
      if (!terms.includes(phrase)) continue;
      if (match) return "group";
      match = { start, end: i + 1 };
      break;
    }
  }
  if (!match) return "ignore";
  // searchPlanSheet cuts the displayed text at 120, but keeps the whole box.
  if (text.length >= 120 || /[\t\r\n]|[\s\p{C}]{4}/u.test(text)) return "group";
  // A qualifier may only match one of two labels sharing a box, e.g. “WC PMR W.C.”.
  if (terms.length > 1 && (words.join(" ").match(/\b(?:w ?c|toilettes?|sanitaires?)\b/g)?.length ?? 0) > 1) return "group";

  // A room number may precede the name. Keep short, open-ended qualifiers
  // (public, enfants, du personnel...) without accepting sentences about it.
  const prefix = words.slice(0, match.start).join("");
  if (prefix && !/^(?:[a-z]?\d{1,4}[a-z]?|bloc|local|zone)$/.test(prefix)) return "ignore";
  if (words.length - match.end > 3 || /[,;:=]/.test(text)) return "ignore";
  const width = box.x1 - box.x0, height = box.y1 - box.y0;
  // A padded run may already have been trimmed by the index. Use both axes for rotated labels.
  if (Math.max(width, height) > 2 * text.length * Math.min(width, height)) return "group";
  return "label";
}

// A slightly taller font on the right must not become the first choice on a line.
// Anchor each row at its first hit so successive small offsets cannot bridge two rows.
function readingOrder(hits: PlanLabelHit[]) {
  hits.sort((a, b) => a.box.y0 - b.box.y0 || a.box.x0 - b.box.x0);
  const result: PlanLabelHit[] = [];
  for (let first = 0; first < hits.length;) {
    const row = hits[first].box;
    let end = first + 1;
    while (end < hits.length) {
      const next = hits[end].box;
      const twiceDistance = Math.abs(next.y0 + next.y1 - row.y0 - row.y1);
      if (twiceDistance > Math.min(next.y1 - next.y0, row.y1 - row.y0)) break;
      end++;
    }
    const group = hits.slice(first, end).sort((a, b) => a.box.x0 - b.box.x0);
    for (const hit of group) result.push(hit);
    first = end;
  }
  return result;
}

function locate(index: PlanSearchSheetIndex, query: string, wantedOccurrence?: number): PlanLabelResult {
  const places = new Map<string, PlanLabelHit>();
  const terms = alternatives(query);
  let grouped = false;
  for (const term of terms) {
    for (const hit of searchPlanSheet(index, term)) {
      if (hit.zone || /^(?:l[ée]gendes?|cartouche|nomenclatures?|projet|[ée]chelle)\b/iu.test(hit.text)) continue;
      const { x0, x1, y0, y1 } = hit.planBox;
      if (!(0 <= x0 && x0 < x1 && x1 <= 1 && 0 <= y0 && y0 < y1 && y1 <= 1)) continue;
      const key = [x0, y0, x1, y1].join(",");
      const kind = labelKind(hit, terms);
      if (kind === "group") grouped = true;
      if (kind === "label" && !places.has(key)) {
        const label = hit.text.replace(/[\s\p{C}]+/gu, " ").trim();
        places.set(key, { label, box: hit.planBox });
      }
    }
  }
  // Never auto-place a single remaining hit when a grouped label could be another choice.
  if (grouped && places.size < 2) return unavailable;
  const hits = readingOrder([...places.values()]);
  const selected = wantedOccurrence === undefined ? undefined : hits[wantedOccurrence - 1];
  return { status: "ok", hits: hits.slice(0, MAX_HITS), total: hits.length, ...(selected && { selected }) };
}

/** Only printed labels on the viewer's live page. A box describes the text, never a room outline or a count. */
export async function locatePlanLabel({ pdfPage, optionalContent }: ShownPage, query: string,
  signal: AbortSignal, wantedOccurrence?: number): Promise<PlanLabelResult> {
  if (!pdfPage || signal.aborted || query.length > 120 || compactSearchText(query).length < 2) return unavailable;
  const stopped = Promise.withResolvers<typeof unavailable>();
  const cancel = () => stopped.resolve(unavailable);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const read = async (): Promise<PlanLabelResult> => {
      // pdf.js also returns text for hidden layers. Never target a label the estimator might not see.
      if (hiddenOptionalContent(await optionalContent?.()).size) return { status: "hidden_layer" };
      signal.throwIfAborted();
      const { texts, width, height } = await readPlanTexts(pdfPage);
      signal.throwIfAborted();
      if (!(width > 0 && height > 0)) return unavailable;
      const index = indexPlanSheet("visible", texts, { width, height });
      return index.pieces.length ? locate(index, query, wantedOccurrence) : { status: "no_text" };
    };
    return await Promise.race([read(), stopped.promise]);
  } catch {
    return unavailable;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
