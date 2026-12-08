import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The guided review of a symbol search's candidates (fictional marks): its last decision can be undone with a pointer as
// with Ctrl+Z / ⌘Z, the review over included (Codex review of #1108: the button went with the last sheet).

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

/** A candidate of a search by example, at its place on page 7. */
const candidate = (n: number, x: number): TakeoffCountMark => mark(n, { x, y: 0.5, box: null, proposals: [{ answerId: ANSWER,
  method: "symbol_vector", methodVersion: "1", sourceKey: `symbole:${n}`, sourceRef: null, qualified: true, diameterMm: null, x, y: 0.5,
  box: [x - 0.01, 0.49, x + 0.01, 0.51], state: "proposed", itemId: ITEM }] as never });

const search = {
  report: { example: { answerId: ANSWER, page: 7, box: { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.12 }, isEquipment: true }, exclusions: [],
    elapsedMs: 1, omittedPlans: 0, plans: [{ answerId: ANSWER, planKey: PLAN, fileId: JOB, jobId: JOB, generation: null, planName: "Plan fictif",
      revision: null, sha256: "0".repeat(64), pages: [{ page: 7, status: "vector", matches: 2 }] }] },
  added: 2, answerIds: [ANSWER], stale: false, verifiedTotal: null,
};
const readings = [{ planKey: PLAN, sent: false, answer: { answerId: ANSWER, jobId: JOB, searchedPages: [2, 7], unreadablePages: [] } }] as
  unknown as ItemDetailReading[];

beforeEach(() => {
  window.sessionStorage.clear();
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e3000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the guided review of the candidates", () => {
  it("keeps « Annuler la dernière décision » once the review is over, and undoing brings the candidate back", async () => {
    const served = double(view([candidate(1, 0.3), candidate(2, 0.7)], { symbolSearch: search as never,
      summary: summary({ proposed: 2, scopePages: 1 }) }));
    const pageFrame = frame({ drawing: { answerId: ANSWER, canvas: createRef<HTMLCanvasElement>() } });
    render(
      <CountSymbolReviewProvider itemId={ITEM}>
        <CountMarksScope projectId={PROJECT} answer={{ ...answer, scopePages: [7] }} page={7} itemLabels={{}} reader={served.reader}>
          <CountSymbolSearchScope projectId={PROJECT} itemId={ITEM} source={{ answerId: ANSWER, page: 7 }} readings={readings}
            onSaved={() => {}} onPage={() => {}}>
            <CountSymbolReviewReader className="">
              <CountMarksLayer frame={pageFrame} /><CountMarksPanel />
            </CountSymbolReviewReader>
          </CountSymbolSearchScope>
        </CountMarksScope>
      </CountSymbolReviewProvider>,
    );
    const guided = await screen.findByRole("region", { name: "Revue guidée des symboles" });
    fireEvent.click(within(guided).getByRole("button", { name: "Revoir les candidats" }));
    const current = screen.getByTestId("symbol-review-current");
    expect(current).toHaveAttribute("data-mark", id(1));
    fireEvent.click(within(guided).getByRole("button", { name: "Retenir ce candidat" }));
    expect(current).toHaveAttribute("data-mark", id(2));
    // While a sheet is reviewed, one undo button, under the candidate's gestures.
    expect(within(guided).getAllByRole("button", { name: "Annuler la dernière décision" })).toHaveLength(1);
    await act(async () => {
      fireEvent.click(within(guided).getByRole("button", { name: "Retenir ce candidat" }));
    });
    expect(current).toHaveTextContent("Revue des candidats terminée");
    const undo = within(guided).getAllByRole("button", { name: "Annuler la dernière décision" });
    expect(undo).toHaveLength(1);
    fireEvent.click(undo[0]!);
    expect(current).toHaveAttribute("data-mark", id(2));
    expect(within(guided).getByRole("button", { name: "Retenir ce candidat" })).toBeInTheDocument();
    expect(screen.getByTestId("reperes-session")).toHaveTextContent("1 geste non enregistré");
  });
});
