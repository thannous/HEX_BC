import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A symbol search's doubtful copies on a sheet (fictional marks): the review presents the copies without doubt first and
// says why it doubts the others; « Écarter tous les douteux » and « Ne garder que ce repère » remove marks at once, asking
// first when they would erase answers already given.

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountSymbolReviewReader } from "@/components/takeoff/count-marks/CountSymbolReview";
import { CountSymbolReviewProvider } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { CountSymbolSearchScope } from "@/components/takeoff/count-marks/CountSymbolSearch";
import type { ItemDetailReading } from "@/lib/takeoff/item-detail";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";

import { ANSWER, answer, double, frame, id, mark, PROJECT, summary, view } from "./CountMarks.test-utils";

const ITEM = "b0000000-0000-4000-8000-000000000009";
const PLAN = "b1000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";

const EXAMPLE = { answerId: ANSWER, page: 7, box: { x0: 0.1, y0: 0.45, x1: 0.12, y1: 0.55 }, isEquipment: true as const };
/** An earlier search of the same poste on the same sheet, by another example. */
const EARLIER = { answerId: ANSWER, page: 7, box: { x0: 0.8, y0: 0.45, x1: 0.82, y1: 0.55 } };

/**
 * A copy proposed by a search by example at its place on page 7 (the search shown, or the earlier one): without doubt, or
 * asked with its doubts.
 */
const copy = (n: number, x: number, options: { version?: string; confidence?: number; state?: TakeoffCountMark["state"]; earlier?: boolean } = {}) =>
  mark(n, { x, y: 0.5, box: null, state: options.state ?? "proposed", proposals: [{ answerId: ANSWER, method: "symbol_vector",
    methodVersion: options.version ?? "symbol-v2", sourceKey: `symbole:${n}`, qualified: true, diameterMm: null, x,
    sourceRef: `example:e4000000-0000-4000-8000-00000000000${options.earlier ? 1 : 2}`,
    symbolProof: { example: options.earlier ? EARLIER : EXAMPLE }, publishedAt: options.earlier ? "2026-11-20T10:00:00Z" : "2026-11-22T10:00:00Z",
    y: 0.5, box: [x - 0.01, 0.49, x + 0.01, 0.51], state: "proposed", itemId: ITEM, confidence: options.confidence ?? 1 }] as never });

const search = (page: Record<string, number> = {}) => ({
  report: { example: EXAMPLE, exclusions: [],
    elapsedMs: 1, omittedPlans: 0, plans: [{ answerId: ANSWER, planKey: PLAN, fileId: JOB, jobId: JOB, generation: null, planName: "Plan fictif",
      revision: null, sha256: "0".repeat(64), pages: [{ page: 7, status: "vector", matches: 5, ...page }] }] },
  added: 5, answerIds: [ANSWER], stale: false, verifiedTotal: null,
});
const readings = [{ planKey: PLAN, sent: false, answer: { answerId: ANSWER, jobId: JOB, searchedPages: [7], unreadablePages: [] } }] as
  unknown as ItemDetailReading[];

function mount(marks: TakeoffCountMark[], page: Record<string, number> = {}) {
  const served = double(view(marks, { symbolSearch: search(page) as never, summary: summary({ proposed: marks.length, scopePages: 1 }) }));
  const pageFrame = frame({ drawing: { answerId: ANSWER, canvas: createRef<HTMLCanvasElement>() } });
  render(
    <CountSymbolReviewProvider itemId={ITEM}>
      <CountMarksScope projectId={PROJECT} answer={{ ...answer, scopePages: [7] }} page={7} itemLabels={{}} reader={served.reader}>
        <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 7 }} readings={readings}
          onSaved={() => {}} onPage={() => {}}>
          <CountSymbolReviewReader className=""><CountMarksLayer frame={pageFrame} /><CountMarksPanel /></CountSymbolReviewReader>
        </CountSymbolSearchScope>
      </CountMarksScope>
    </CountSymbolReviewProvider>,
  );
  return served;
}

beforeEach(() => {
  window.sessionStorage.clear();
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e3000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const sheet = [
  copy(1, 0.11),
  copy(2, 0.3, { version: "symbol-v2.q.size", confidence: 0.3 }),
  copy(3, 0.5),
  copy(4, 0.7, { version: "symbol-v2.q.pen", confidence: 0.475 }),
];

describe("the doubtful copies of a symbol search", () => {
  it("reviews the copies without doubt first, then the questions from the most probable, saying why each is asked", async () => {
    mount(sheet);
    const guided = await screen.findByRole("region", { name: "Revue guidée des symboles" });
    fireEvent.click(within(guided).getByRole("button", { name: "Revoir les candidats" }));
    const current = screen.getByTestId("symbol-review-current");
    const order = [];
    for (let step = 0; step < 4; step++) {
      order.push(current.getAttribute("data-mark"));
      if (step === 2) expect(within(guided).getByTestId("symbol-doubts")).toHaveTextContent("À vérifier · trait d’une autre couleur");
      if (step < 2) expect(within(guided).queryByTestId("symbol-doubts")).toBeNull();
      fireEvent.click(within(guided).getByRole("button", { name: "Retenir ce candidat" }));
    }
    expect(order).toEqual([id(1), id(3), id(4), id(2)]);
  });

  it("says what the page left to check, and removes the undecided doubtful copies at once, nothing answered being erased", async () => {
    mount(sheet, { doubtful: 2, unpresented: 12, setAside: 3 });
    const bar = await screen.findByTestId("symbol-doubt-review");
    expect(within(bar).getByRole("status")).toHaveTextContent(
      "2 copies douteuses à vérifier · 12 autres douteuses non présentées · 3 écartées : texte différent");
    expect(screen.getByRole("button", { name: /^Page 7 · 5 détections · dont 2 copies douteuses à vérifier/ })).toBeInTheDocument();
    fireEvent.click(within(bar).getByRole("button", { name: "Écarter tous les douteux" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("2 gestes non enregistrés");
    expect(within(screen.getByTestId("symbol-doubt-review")).queryByRole("button", { name: "Écarter tous les douteux" })).toBeNull();
  });

  it("asks before erasing answers already given, and says how many", async () => {
    mount([...sheet.slice(0, 3), copy(4, 0.7, { version: "symbol-v2.q.pen", confidence: 0.475, state: "retained" })]);
    const bar = await screen.findByTestId("symbol-doubt-review");
    fireEvent.click(within(bar).getByRole("button", { name: "Écarter tous les douteux" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Écarter 2 copies douteuses de cette feuille ?");
    expect(dialog).toHaveTextContent("Cela efface 1 réponse déjà donnée : un repère retenu sera retiré.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(screen.queryByTestId("reperes-session")).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Écarter tous les douteux" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Écarter et effacer 1 réponse" }));
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("2 gestes non enregistrés");
  });

  it("keeps only the framed symbol, removing every other copy the search proposed on its sheet once confirmed", async () => {
    const served = mount([...sheet.slice(0, 2), copy(3, 0.5, { state: "retained" }), sheet[3]]);
    const bar = await screen.findByTestId("symbol-doubt-review");
    fireEvent.click(within(bar).getByRole("button", { name: "Ne garder que ce repère" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("3 autres repères proposés par la recherche sur cette feuille seront retirés.");
    expect(dialog).toHaveTextContent("Cela efface 1 réponse déjà donnée");
    fireEvent.click(within(dialog).getByRole("button", { name: "Écarter et effacer 1 réponse" }));
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("3 gestes non enregistrés");
    expect(served.edits).toHaveLength(0);
  });

  it("leaves the copies of an earlier search of the poste on the sheet, retained or not, out of both gestures", async () => {
    const earlier = [copy(5, 0.85, { version: "symbol-v2.q.pen", confidence: 0.4, state: "retained", earlier: true }),
      copy(6, 0.95, { version: "symbol-v2.q.size", confidence: 0.3, earlier: true })];
    mount([...sheet, ...earlier], { doubtful: 2 });
    const bar = await screen.findByTestId("symbol-doubt-review");
    // Its two doubtful copies only: the earlier search's retained one is neither erased nor asked about.
    fireEvent.click(within(bar).getByRole("button", { name: "Écarter tous les douteux" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("2 gestes non enregistrés");
    cleanup();
    mount([...sheet, ...earlier]);
    fireEvent.click(within(await screen.findByTestId("symbol-doubt-review")).getByRole("button", { name: "Ne garder que ce repère" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("3 gestes non enregistrés");
  });
});
