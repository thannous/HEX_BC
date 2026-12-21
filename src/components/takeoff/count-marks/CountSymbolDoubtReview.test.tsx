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
import { checkSymbolPositions } from "@/lib/takeoff/count-marks-position-check";
import { draftMove, emptyCountMarkDraft, shownCountMarks } from "@/lib/takeoff/count-marks-view";

import { ANSWER, answer, broughtTo, double, frame, id, mark, OTHER_ANSWER, PROJECT, SIZE, summary, view } from "./CountMarks.test-utils";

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
    proposalId: id(n), methodVersion: options.version ?? "symbol-v2", sourceKey: `symbole:${n}`, qualified: true, diameterMm: null, x,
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

function mount(marks: TakeoffCountMark[], page: Record<string, number> = {}, options: {
  stale?: boolean; excluded?: { answerId: string; page: number }; otherHash?: string;
} = {}) {
  const result = search(page);
  const excluded = options.excluded;
  const exclusions = excluded ? [{ ...excluded, box: { x0: 0.69, y0: 0.49, x1: 0.71, y1: 0.51 } }] : [];
  if (options.otherHash) result.report.plans.push({ ...result.report.plans[0], planKey: id(77), answerId: OTHER_ANSWER,
    sha256: options.otherHash, pages: [{ page: 7, status: "duplicate", matches: 0 }] });
  const symbolSearch = { ...result, stale: !!options.stale, report: { ...result.report, exclusions } };
  const served = double(view(marks, { symbolSearch: symbolSearch as never, summary: summary({
    proposed: marks.filter((m) => m.state === "proposed").length, retained: marks.filter((m) => m.state === "retained").length, scopePages: 1,
  }) }));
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
  return { served, bring: pageFrame.bring };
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

describe("Contrôle des positions sur la feuille", () => {
  const first = copy(1, 0.11, { state: "retained" });
  const second = copy(2, 0.7, { state: "retained" });
  const moved = { ...second, x: 0.119 };

  it("montre le doublon et l’emplacement oublié malgré deux repères pour deux détections, sans rien décider", async () => {
    const { served, bring } = mount([first, moved], { matches: 2 });
    const summary = await screen.findByText("1 doublon possible · 1 détection sans repère retenu");
    fireEvent.click(summary);
    fireEvent.click(screen.getByRole("button", { name: "Voir les repères 1 et 2" }));
    expect(broughtTo(bring)?.around).toEqual({ x: 0.11, y: 0.5 });
    fireEvent.click(screen.getByRole("button", { name: "Voir la détection du repère 2" }));
    expect(broughtTo(bring)?.around).toEqual({ x: 0.7, y: 0.5 });
    expect(screen.queryByTestId("reperes-session")).toBeNull();
    expect(served.edits).toHaveLength(0);
  });

  it("suspend les alertes quand la sélection de plans a changé", async () => {
    mount([first, moved], { matches: 2 }, { stale: true });
    await screen.findByRole("region", { name: "Revue guidée des symboles" });
    expect(screen.queryByText(/doublon possible/)).toBeNull();
  });

  it("ignore les anciennes détections après une relance sans résultat", async () => {
    mount([first, moved], { matches: 0 });
    await screen.findByRole("region", { name: "Revue guidée des symboles" });
    expect(screen.queryByText(/doublon possible|détection sans repère retenu/)).toBeNull();
  });

  it.each([
    { source: "la feuille", answerId: ANSWER, page: 7, otherHash: undefined, hidden: true },
    { source: "une copie du PDF", answerId: OTHER_ANSWER, page: 7, otherHash: "0".repeat(64), hidden: true },
    { source: "une autre page", answerId: ANSWER, page: 8, otherHash: undefined, hidden: false },
    { source: "un autre PDF", answerId: OTHER_ANSWER, page: 7, otherHash: "1".repeat(64), hidden: false },
  ])("respecte la portée d’une exclusion sur $source sans masquer les repères déplacés", async ({ answerId, page, otherHash, hidden }) => {
    mount([first, moved], { matches: hidden ? 1 : 2 }, { excluded: { answerId, page }, otherHash });
    const alert = await screen.findByText(/1 doublon possible/);
    fireEvent.click(alert);
    expect(screen.getByRole("button", { name: "Voir les repères 1 et 2" })).toBeVisible();
    expect(Boolean(screen.queryByRole("button", { name: "Voir la détection du repère 2" }))).toBe(!hidden);
  });

  it("montre le candidat non couvert si un doublon masque l’oubli, sans compter les repères éloignés", () => {
    const manual = mark(3, { state: "retained", origin: "manual", x: 0.118 });
    const unreviewed = copy(2, 0.7);
    const at = (extra: TakeoffCountMark[]) =>
      checkSymbolPositions(shownCountMarks([first, unreviewed, manual, ...extra], null, 7), EXAMPLE, SIZE);
    expect(at([]).missing.map((d) => d.number)).toEqual([2]);
    expect(at([copy(4, 0.6), { ...manual, x: 0.81, markId: id(5) }]).missing).toEqual([]);
  });

  it("recalcule sur le brouillon, puis tient compte d’un repère manuel de remplacement", () => {
    const draft = draftMove(emptyCountMarkDraft(ANSWER, 3, id(10)), {
      id: id(11), markId: id(2), page: 7, state: "retained", point: moved, distinct: false, others: {},
    }, id(12));
    const positions = (extra: TakeoffCountMark[]) =>
      checkSymbolPositions(shownCountMarks([first, second, ...extra], draft, 7), EXAMPLE, SIZE);
    expect(positions([]).missing.map((d) => d.number)).toEqual([2]);
    expect(positions([mark(3, { state: "retained", origin: "manual", x: 0.7 })]).missing).toEqual([]);
    expect(checkSymbolPositions(shownCountMarks([first, second], null, 7), EXAMPLE, SIZE)).toEqual({ duplicates: [], missing: [] });
  });

  it("respecte les voisins distincts, les retraits, les autres exemples et les candidats encore à relire", () => {
    const shown = shownCountMarks([first, copy(2, 0.112, { state: "retained" }), copy(3, 0.5),
      { ...moved, markId: id(4), state: "removed" }, { ...copy(5, 0.8, { earlier: true, state: "retained" }), x: 0.42 }], null, 7);
    expect(checkSymbolPositions(shown, EXAMPLE, SIZE)).toEqual({ duplicates: [], missing: [] });
  });

  it("à cheval sur deux cadres, rapproche chaque repère d’un seul centre, en points de la feuille", () => {
    const nearby = { ...copy(2, 0.116, { state: "retained" }), x: 0.114 };
    const shown = shownCountMarks([first, nearby], null, 7);
    expect(checkSymbolPositions(shown, EXAMPLE, SIZE)).toEqual({ duplicates: [], missing: [] });
    const extra = mark(3, { state: "retained", origin: "manual", x: 0.11, y: 0.508 });
    const vertical = { ...first, proposals: first.proposals.map((p) => ({ ...p, box: null })) };
    const positions = checkSymbolPositions(shownCountMarks([vertical, extra], null, 7), EXAMPLE, SIZE);
    expect(positions.duplicates[0]?.nearby).toEqual([1, 2]);
  });
});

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
    const { served } = mount([...sheet.slice(0, 2), copy(3, 0.5, { state: "retained" }), sheet[3]]);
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
