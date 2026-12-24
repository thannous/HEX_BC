import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Réseaux à nommer » over the plan of the targeted review, as the member meets it. Ways it fails, written before the code:
// - an answer refused or cut shows as kept, or takes its question out of the list; sending it again sends another one;
// - a network looks chosen before the member chose, or a key answers by accident;
// - the second tap of a double tap answers the question that comes next;
// - the member does not know how many sheets one answer is for, or a sheet they spared leaves with the others;
// - the way back comes under the finger that folds the panel, or writes something else once the list has moved on;
// - the sheets they left out, or an answer that failed, are forgotten because they looked at another question;
// - they answer for strokes not drawn yet, or never learn that an answer changes nothing until the plan is read again, or, for
//   a plan sent item by item, that the items take the length at once;
// - they look for a label the panel tells on a sheet that does not carry it, or lose the sheet they turned to;
// - a tap meant for a question catches the wall drawn under it, two pens bear the same name, a wall hides the labels;
// - what the sorting set aside, or « Ne pas compter », can no longer be found nor changed;
// - a reader is offered buttons that the server refuses; an empty list leaves an empty panel, or silences the screen's keys;
// - the plan moves under a trace in progress, or does not come back to the line once the questions are folded.
// Every plan is fictional.

const { getDocument } = vi.hoisted(() => ({ getDocument: vi.fn() }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));

import { TakeoffVectorViewer } from "@/components/takeoff/review/TakeoffVectorViewer";
import { TargetedReviewQuestions, useTargetedPanels } from "@/components/takeoff/review/TargetedReviewFrame";
import { reviewQuestionsSchema, type ReviewAnswerCommand, type ReviewQuestionsView } from "@/lib/takeoff/vectors/review-questions-contracts";

import { PIPE_NETWORK_CODES } from "@/lib/takeoff/trade-keys";

import { QuestionsWaiting } from "./QuestionsWaiting";
import { entryAt, NETWORK_GROUPS, penNames, questionEntries } from "./review-questions-model";
import { useQuestionList } from "./useQuestionList";
import { useReviewQuestions } from "./useReviewQuestions";

const JOB = "11111111-1111-4111-8111-111111111111";
const sheetId = (n: number) => `7777777${n}-7777-4777-8777-777777777777`;
const LINE = "88888881-8888-4888-8888-888888888888", LAST_LINE = "88888883-8888-4888-8888-888888888888";
const SIZE = [1000, 500] as const;
const pen = (color: string, dash: string | null = null, layer: string | null = null) => ({ colors: [color], width: 0.5, dash, layer });
const on = (group: string, ...pages: number[]) => pages.map((n) => ({ page: sheetId(n), groups: [group] }));
const MAGENTA = "c:#c000c0|w:0.5|d:6,3@0", GREEN = "c:#00a000|w:0.5|d:", GREY = "c:#808080|w:0.5|d:", FRAME = "c:#000000|w:0.2|d:", BLUE = "oc:12R";

const LIST: ReviewQuestionsView = reviewQuestionsSchema.parse({
  can_answer: true,
  sheets: [1, 2, 3].map((n) => ({ id: sheetId(n), file: "Plan fictif.pdf", page: n, sorted: true })),
  questions: [
    { id: `${sheetId(1)}|${MAGENTA}`, pen: pen("#c000c0", "6,3@0"), targets: on(MAGENTA, 1, 2, 3), evidence: [{ text: "3 étiquettes EU le long de ces traits", pages: [1, 2, 3].map(sheetId) }],
      choices: ["EU", "EV", "EP"], shared: false },
    { id: `${sheetId(2)}|${GREEN}`, pen: pen("#00a000"), targets: on(GREEN, 2), evidence: [], choices: ["EF", "ECS", "EU"], shared: true },
  ],
  answered: [{ id: `${sheetId(3)}|${BLUE}`, pen: pen("#0000ff", null, "LOT_DIVERS"), targets: on(BLUE, 3), answer: "autre", counted: false }],
  aside: [
    { id: `${sheetId(1)}|${GREY}`, pen: pen("#808080"), targets: on(GREY, 1), reason: "gris ou noir, sans étiquette sûre", answerable: true, choices: ["EF", "ECS", "EU"] },
    { id: `${sheetId(1)}|${FRAME}`, pen: pen("#000000"), targets: on(FRAME, 1, 2), reason: "ses étiquettes nomment plusieurs réseaux", answerable: false, choices: ["EF", "ECS", "EU"] },
  ],
  left_out: 2, waiting: 1,
});
/** Across the sheet at these heights (in parts of 100 000), one stroke each. */
const HEIGHTS: Record<string, number> = { [MAGENTA]: 20_000, [GREEN]: 40_000, [GREY]: 60_000, [FRAME]: 95_000, [BLUE]: 80_000, "oc:L1": 70_000 };
const strokesOf = (view: ReviewQuestionsView, page: string) => Object.fromEntries([...view.questions, ...view.answered, ...view.aside]
  .flatMap(({ targets }) => targets.filter((target) => target.page === page).flatMap(({ groups }) => groups))
  .map((group) => [group, { cut: false, at: [10_000, HEIGHTS[group], 90_000, HEIGHTS[group]] }]));

/** The server's own semantics: all the sheets named or none, the entry leaves where it was for where it goes. */
function answered(view: ReviewQuestionsView, { answer, targets }: ReviewAnswerCommand): ReviewQuestionsView {
  const key = (target: { page: string; groups: readonly string[] }) => `${target.page} ${target.groups[0]}`;
  const taken = new Set(targets.map(key));
  const asked = [...LIST.questions, ...LIST.answered, ...LIST.aside, ...view.questions, ...view.aside].find((entry) => entry.targets.some((target) => taken.has(key(target))))!;
  const without = <Entry extends { id: string; targets: typeof targets }>(entries: readonly Entry[]) => entries.flatMap((entry) => {
    const rest = entry.targets.filter((target) => !taken.has(key(target)));
    return rest.length ? [{ ...entry, id: key(rest[0]).replace(" ", "|"), targets: rest }] : [];
  });
  const next = { ...view, questions: without(view.questions), answered: without(view.answered), aside: without(view.aside) };
  if (answer) next.answered = [{ id: key(targets[0]).replace(" ", "|"), pen: asked.pen, targets, answer, counted: false }, ...next.answered];
  else if ("reason" in asked) next.aside = [{ ...asked, targets }, ...next.aside];
  else if ("choices" in asked) next.questions = [{ ...asked, targets }, ...next.questions];
  next.waiting = next.answered.filter(({ counted }) => !counted).length;
  return reviewQuestionsSchema.parse(next);
}

const json = (data: unknown, status = 200) => new Response(JSON.stringify(status < 400 ? { ok: true, data } : { ok: false, error: { code: "X", message: data } }), { status });
let state: ReviewQuestionsView;
let sent: ReviewAnswerCommand[];
/** What the next answers meet: a status and its sentence, a cut line, or a wait. */
let refusals: Array<{ status: number; message: string } | "cut" | Promise<void>>;
let unreadable: boolean;
/** What the strokes of the sheets wait for, and whether they can be read; what the sheets wait for. */
let strokesWait: Promise<void> | null;
let sheetsWait: Promise<void> | null;
let strokesLost: boolean;
let listRead: number;
/** How many groups of strokes each sheet leaves to review. */
let toReview: number;

beforeEach(() => {
  [state, sent, refusals, unreadable, listRead, strokesWait, sheetsWait, strokesLost, toReview] = [LIST, [], [], false, 0, null, null, false, 4];
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1400);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const slot = this.closest("[data-workspace-slot]");
    return (slot ? { left: 0, top: 0, right: 0, bottom: 0, x: 0, y: 0, width: 0, height: 0 }
      : { left: 0, top: 0, right: 1400, bottom: 700, x: 0, y: 0, width: 1400, height: 700 }) as DOMRect;
  });
  getDocument.mockImplementation(() => ({ promise: new Promise(() => undefined), destroy: () => Promise.resolve() }));
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    const page = /vector-pages\/([^/]+)\/questions$/.exec(url)?.[1];
    if (page) {
      await strokesWait;
      return strokesLost ? json("Panne fictive.", 500) : json({ strokes: { ...strokesOf(state, page), ...strokesOf(LIST, page) } });
    }
    if (url.endsWith("/vector-pages")) await sheetsWait;
    if (url.endsWith("/vector-pages")) return json({ job_id: JOB, source_download_url: null, pages: [1, 2, 3].map((n) => ({ id: sheetId(n), plan_file_id: null,
      source_file_name: "Plan fictif.pdf", source_page: n, reading: { schema_version: 1, reading_version: 4, mode: "layers", size_pt: SIZE, rotate: 0,
        location: { zone: null, level: null, source: null }, scale: { status: "format", reason: null, denominator: 50, cartouche: null,
          format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null }, legend: [], detection: 1, groups: [], groups_total: 0,
        labels: null, surfaces: [], to_review: toReview },
      items: n !== 2 ? [{ takeoff_item_id: n === 1 ? LINE : LAST_LINE, geometry: { schema_version: 1, kind: "network", network: "EF", material: "per", dn: 16, zone: null, level: null,
        groups: [], segments_m: [[1.25, 6.03, 6.25, 6.03]], polygon_m: null, length_m: 5, area_m2: null, transform: null } }] : [] })) });
    if (!url.endsWith("/questions")) return new Response(null, { status: 404 });
    if (init?.method === "POST") {
      const command = JSON.parse(String(init.body)) as ReviewAnswerCommand;
      sent.push(command);
      const refusal = refusals.shift();
      if (refusal === "cut") throw new TypeError("Failed to fetch");
      if (refusal instanceof Promise) await refusal;
      else if (refusal) return json(refusal.message, refusal.status);
      state = answered(state, command);
      return json(state);
    }
    listRead += 1;
    return unreadable ? json("Impossible de lire les questions.", 500) : json(state);
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** What the address asked for: the strokes set aside or what is to name, on a sheet. */
type Asked = { aside: boolean; sheet: string | null };
function Review({ open, postsHref, asked, lines = LINES }: Readonly<{ open: boolean; postsHref: string | null; asked?: Asked; lines?: string[] }>) {
  const root = useRef<HTMLDivElement>(null);
  const panels = useTargetedPanels(root, null, true, open);
  const { data } = useQuestionList(JOB, true);
  return (
    <div ref={root}>
      {data && data.questions.length + data.answered.length + data.aside.length > 0 ? <TargetedReviewQuestions count={data.questions.length} open={panels.open.questions}
        onOpen={() => panels.set("questions", true)} /> : null}
      <TakeoffVectorViewer jobId={JOB} planSetId={null} projectId={PROJECT} focusItemIds={lines} workshop={{ root, postLabel: "Ligne fictive", panels, posts: <p>Les lignes</p>,
        poste: <p>La décision</p>, questions: { open: panels.open.questions, control: panels.control("questions"), postsHref, asked } }} />
    </div>
  );
}
const LINES = [LINE], PROJECT = "44444444-4444-4444-8444-444444444444", REREAD = `/dashboard/affaires/${PROJECT}/takeoff?relirePlan=${JOB}`;
const POSTS = `/dashboard/affaires/${PROJECT}/takeoff/${JOB}/review`;
const show = (open = true, postsHref: string | null = null, asked?: Asked, cache = new Map()) => render(<SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Review open={open} postsHref={postsHref} asked={asked} /></SWRConfig>);
const button = (name: string | RegExp) => screen.getByRole("button", { name });
/** The panel's one way out, there while it is open; and the way in from the strip, shown once it is folded. */
const open = () => screen.queryByRole("button", { name: "Revenir aux lignes" }) !== null;
const entrance = (count: number) => screen.findByRole("button", { name: `${count} réseau${count > 1 ? "x" : ""} à nommer` });
const tab = (name: string) => screen.getByRole("tab", { name });
const lit = () => screen.queryByRole("img", { name: /^Traits/ })?.getAttribute("aria-label") ?? null;
const page = () => (screen.getByRole("combobox", { name: "Page lue" }) as HTMLSelectElement).value;
const shown = (name: string) => screen.findByRole("heading", { level: 3, name: new RegExp(`${name}$`) });
/** The question shown, its strokes drawn: it may be answered. */
async function asked(name: string) {
  const title = await shown(name);
  await waitFor(() => expect(button("Ne pas compter")).toBeEnabled());
  return title;
}
/** A tap on the plan, in parts of the sheet. */
function tap(x: number, y: number) {
  const plan = document.querySelector("[data-workshop-frame]")!;
  const [left, top] = (document.querySelector<HTMLElement>("[data-workshop-sheet]")!.style.transform.match(/-?[\d.]+(?=px)/g) ?? []).map(Number);
  const drawing = screen.getByLabelText("Géométrie mesurée");
  const at = { clientX: left + x * Number(drawing.getAttribute("width")), clientY: top + y * Number(drawing.getAttribute("height")), pointerId: 1, isPrimary: true, button: 0 };
  fireEvent.pointerDown(plan, at);
  fireEvent.pointerUp(plan, at);
}
/** Past the moment a second tap is taken for the same gesture. */
const later = () => { const now = performance.now(); vi.spyOn(performance, "now").mockImplementation(() => now + 5_000); };
/** Not a moment later, however slow the machine that runs the test. */
const atOnce = () => { const now = performance.now(); vi.spyOn(performance, "now").mockImplementation(() => now); };

describe("« Réseaux à nommer » : the question shown", () => {
  it("stays folded on arrival, counted in the strip; open, it is alone beside the plan and shows the most useful question on it", async () => {
    show(false);
    const way = await entrance(2);
    expect(open()).toBe(false);
    expect(lit()).toBeNull();
    expect(screen.getByText("Les lignes")).toBeVisible();

    fireEvent.click(way);
    expect(await screen.findByRole("img", { name: "Traits : Magenta tireté" })).toBeInTheDocument();
    expect(await shown("Quel est ce réseau \\? Magenta tireté")).toBeVisible();
    expect(screen.getByText("3 étiquettes EU le long de ces traits")).toBeVisible();
    expect(screen.getByText("Les lignes")).not.toBeVisible();
    // One button folds the panel, and its sheets are counted once, where they are turned.
    expect(screen.queryByRole("button", { name: "Réseaux à nommer" })).toBeNull();
    expect(document.querySelector('[data-workspace-panel="questions"]')!.textContent!.match(/3 feuilles|sur 3/g)).toEqual(["sur 3"]);
    expect(screen.getByRole("group", { name: "Réponse pour 3 feuilles" })).toBeVisible();
    // Said once: the count is the list's while the panel is open.
    expect(screen.queryByRole("button", { name: "2 réseaux à nommer" })).toBeNull();
    // What the reading measured waits as well: no tap picks it instead of a question's strokes.
    expect(screen.queryByRole("button", { name: /^Réseau EF/ })).toBeNull();

    expect(screen.getByText("Page 1 · 1 sur 3")).toBeVisible();
    fireEvent.click(button("Feuille suivante"));
    await waitFor(() => expect(page()).toBe(sheetId(2)));
    expect(screen.getByText("Page 2 · 2 sur 3")).toBeVisible();
    expect(await shown("Magenta tireté")).toBeVisible();
    // Folded, the plan is back on the line's sheet, and the focus on the way in.
    button("Revenir aux lignes").focus();
    fireEvent.click(button("Revenir aux lignes"));
    await waitFor(() => expect(page()).toBe(sheetId(1)));
    expect(lit()).toBeNull();
    expect(screen.getByText("Les lignes")).toBeVisible();
    expect(await entrance(2)).toHaveFocus();
  });

  it("offers three networks alike, none chosen, focused nor set apart: Enter answers nothing", async () => {
    show();
    await asked("Magenta tireté");
    const offered = ["EU — Eaux usées", "EV — Eaux vannes", "EP — Eaux pluviales"].map((name) => button(name));
    expect(new Set(offered.map((element) => `${element.className} ${element.getAttribute("data-variant")}`)).size).toBe(1);
    for (const element of [...offered, button("Ne pas compter"), button("Autre réseau")]) {
      expect(element).not.toHaveFocus();
      expect(element).not.toHaveAttribute("aria-pressed");
      expect(element).toHaveAttribute("data-variant", "outline");
      expect(element.className).toMatch(/\bh-(11|14)\b/);
    }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Enter" });
    expect(sent).toEqual([]);
  });

  it("offers every other pipe network by its name, in the question's place; Escape folds them alone", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("Autre réseau"));
    expect(await shown("Autre réseau Magenta tireté")).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^EU\b/ })).toBeNull();
    const groups = ["Eau", "Évacuation", "Gaz et incendie", "Chauffage et froid"].map((name) => within(screen.getByRole("region", { name })).getAllByRole("button").length);
    expect(groups.reduce((sum, count) => sum + count, 0)).toBe(PIPE_NETWORK_CODES.length - 3);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(await asked("Magenta tireté")).toBeVisible();
    expect(button("Autre réseau")).toHaveFocus();
    expect(open()).toBe(true);
    expect(sent).toEqual([]);
  });

  it("says when nothing names the strokes, and still offers three networks and the others", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("Vert"));
    await shown("Vert");
    await waitFor(() => expect(lit()).toBe("Traits : Vert"));
    expect(page()).toBe(sheetId(2));
    expect(screen.getByText("Aucun indice trouvé sur le plan.")).toBeVisible();
    expect(screen.getByText("Sauf les tracés étiquetés")).toBeVisible();
    expect(within(screen.getByRole("group", { name: "Réponse pour 1 feuille" })).getAllByRole("button").map((element) => element.textContent))
      .toEqual(["EF", "ECS", "EU", "Autre réseau", "Ne pas compter"]);
    fireEvent.click(button("Autre réseau"));
    fireEvent.click(await screen.findByRole("button", { name: "CS Colonne sèche" }));
    await waitFor(() => expect(sent).toEqual([{ answer: "CS", seen: null, targets: on(GREEN, 2) }]));
  });

  it("opens on the sheet that carries what it says, and names it", async () => {
    const [magenta] = LIST.questions, evidence = [{ text: "3 étiquettes EP le long de ces traits", pages: [sheetId(3)] }, { text: "Même couleur que EP dans la légende", pages: [1, 2, 3].map(sheetId) }];
    state = { ...LIST, questions: [{ ...magenta, evidence }, LIST.questions[1]] };
    show();
    await asked("Magenta tireté");
    await waitFor(() => expect(page()).toBe(sheetId(3)));
    expect(screen.getByText("Page 3 · 3 sur 3")).toBeVisible();
    expect(screen.getByText("3 étiquettes EP le long de ces traits (page 3)")).toBeVisible();
    expect(screen.getByText("Même couleur que EP dans la légende")).toBeVisible();
    // The member turned the sheet: « Montrer ces traits » stays on theirs.
    fireEvent.click(button("Feuille suivante"));
    await waitFor(() => expect(page()).toBe(sheetId(1)));
    fireEvent.click(button("Montrer ces traits sur le plan"));
    await waitFor(() => expect(lit()).toBe("Traits : Magenta tireté"));
    expect(page()).toBe(sheetId(1));
    // So does a tap on its strokes, from another question.
    fireEvent.click(button("Vert"));
    await waitFor(() => expect(page()).toBe(sheetId(2)));
    await waitFor(() => expect(lit()).toBe("Traits : Vert"));
    tap(0.5, 0.2);
    await shown("Magenta tireté");
    await waitFor(() => expect(lit()).toBe("Traits : Magenta tireté"));
    expect(page()).toBe(sheetId(2));
    // Chosen in the list, it shows its proof again.
    fireEvent.click(button("Vert"));
    await shown("Vert");
    fireEvent.click(button("Magenta tireté"));
    await waitFor(() => expect(page()).toBe(sheetId(3)));
  });

  it("takes no answer before the strokes are drawn, or told missing", async () => {
    let drawn = () => undefined as void;
    strokesWait = new Promise((resolve) => { drawn = resolve; });
    strokesLost = true;
    show();
    await shown("Magenta tireté");
    expect(await screen.findByText("Chargement des traits…")).toBeVisible();
    for (const name of ["EU — Eaux usées", "Autre réseau", "Ne pas compter"]) expect(button(name)).toBeDisabled();
    await act(async () => drawn());
    expect(await screen.findByText("Traits non chargés.")).toBeVisible();
    expect(button("EU — Eaux usées")).toBeEnabled();
  });
});

describe("« Réseaux à nommer » : an answer", () => {
  it("is one for all its sheets, gives way to the next question, never to a second tap, and is taken back by « Annuler »", async () => {
    show();
    await asked("Magenta tireté");
    atOnce();
    fireEvent.click(button("EU — Eaux usées"));
    // While it is sent nothing says it is kept, and nothing else answers.
    expect(button("EV — Eaux vannes")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
    expect(await shown("Vert")).toHaveFocus();
    await waitFor(() => expect(button("Ne pas compter")).toBeEnabled());
    fireEvent.click(button("Ne pas compter"));
    expect(sent).toEqual([{ answer: "EU", seen: null, targets: on(MAGENTA, 1, 2, 3) }]);
    expect(screen.getByText("EU, enregistré pour 3 feuilles.")).toBeInTheDocument();
    expect(tab("À nommer 1")).toHaveAttribute("aria-selected", "true");
    // Told under the panel, away from what folds it.
    const undo = button("Annuler");
    expect(undo.parentElement).toHaveTextContent("Magenta tireté : EU, 3 feuilles");
    expect(undo.closest("[data-review-questions]")).toBeNull();
    expect(button("Revenir aux lignes").parentElement).not.toContainElement(undo);

    later();
    fireEvent.click(undo);
    expect(await shown("Magenta tireté")).toBeVisible();
    expect(sent[1]).toEqual({ answer: null, seen: "EU", targets: on(MAGENTA, 1, 2, 3) });
    expect(tab("À nommer 2")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
  });

  it("takes the last answer back as it was given, whatever the list holds since", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("EU — Eaux usées"));
    await shown("Vert");
    // Another member's change moved the list on: an answer given elsewhere puts it on the screen.
    state = { ...state, answered: state.answered.filter(({ answer }) => answer !== "EU") };
    refusals = [{ status: 409, message: "Un autre membre a répondu entre-temps." }];
    later();
    await waitFor(() => expect(button("Ne pas compter")).toBeEnabled());
    fireEvent.click(button("Ne pas compter"));
    fireEvent.click(await screen.findByRole("button", { name: "Recharger" }));
    expect(await screen.findByText("Répondues")).toBeVisible();
    await waitFor(() => expect(tab("Répondues 1")).toBeVisible());
    fireEvent.click(button("Annuler"));
    await waitFor(() => expect(sent[2]).toEqual({ answer: null, seen: "EU", targets: on(MAGENTA, 1, 2, 3) }));
  });

  it("leaves out the sheet shown (« Exclure cette feuille »), says which, remembers it, then asks about that sheet", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("Feuille suivante"));
    await waitFor(() => expect(page()).toBe(sheetId(2)));
    // Written in full: « Exclure » alone reads as « Ne pas compter », the answer beside it.
    expect(button("Exclure cette feuille")).toHaveTextContent(/^Exclure cette feuille$/);
    fireEvent.click(button("Exclure cette feuille"));
    expect(button("Feuille exclue")).toHaveTextContent(/^Feuille exclue$/);
    expect(button("Feuille exclue")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Sauf page 2")).toBeVisible();
    // Another question looked at, the choice is still there.
    fireEvent.click(button("Vert"));
    await asked("Vert");
    expect(screen.getByText("Sauf les tracés étiquetés")).toBeVisible();
    fireEvent.click(button("Magenta tireté"));
    await asked("Magenta tireté");
    expect(screen.getByText("Sauf page 2")).toBeVisible();
    expect(screen.getByRole("group", { name: "Réponse pour 2 feuilles" })).toHaveAccessibleDescription("Sauf page 2");
    fireEvent.click(button("EU — Eaux usées"));
    await waitFor(() => expect(sent).toEqual([{ answer: "EU", seen: null, targets: on(MAGENTA, 1, 3) }]));
    expect(await screen.findByRole("group", { name: "Réponse pour 1 feuille" })).toBeVisible();
    expect(await shown("Magenta tireté")).toBeVisible();
    expect(page()).toBe(sheetId(2));
    expect(screen.queryByRole("button", { name: /^(Exclure cette feuille|Feuille exclue)$/ })).toBeNull();
  });

  it("never leaves every sheet out", async () => {
    show();
    await asked("Magenta tireté");
    for (let turn = 0; turn < 2; turn += 1) {
      fireEvent.click(button("Exclure cette feuille"));
      fireEvent.click(button("Feuille suivante"));
    }
    await waitFor(() => expect(page()).toBe(sheetId(3)));
    expect(button("Exclure cette feuille")).toBeDisabled();
    expect(screen.getByText("Sauf pages 1, 2")).toBeVisible();
  });

  it("« Ne pas compter » is remembered: gone from the questions, found and changed in « Répondues »", async () => {
    const first = show();
    await asked("Magenta tireté");
    fireEvent.click(button("Ne pas compter"));
    await shown("Vert");
    expect(sent).toEqual([{ answer: "autre", seen: null, targets: on(MAGENTA, 1, 2, 3) }]);
    // The next opening of the review reads the server again.
    first.unmount();
    show();
    await shown("Vert");
    fireEvent.click(tab("Répondues 2"));
    fireEvent.click(button("Magenta tireté, non compté"));
    await shown("Non compté Magenta tireté");
    expect(button("Magenta tireté, non compté")).toHaveAttribute("aria-current", "true");
    expect(screen.queryByRole("button", { name: "Ne pas compter" })).toBeNull();
    await waitFor(() => expect(button("Annuler la réponse")).toBeEnabled());
    fireEvent.click(button("Annuler la réponse"));
    await waitFor(() => expect(sent[1]).toEqual({ answer: null, seen: "autre", targets: on(MAGENTA, 1, 2, 3) }));
    await waitFor(() => expect(tab("À nommer 2")).toHaveAttribute("aria-selected", "true"));
    expect(button("EU — Eaux usées")).toBeVisible();
    // Taken back by mistake: put back as it was.
    later();
    fireEvent.click(button("Rétablir"));
    await waitFor(() => expect(sent[2]).toEqual({ answer: "autre", seen: null, targets: on(MAGENTA, 1, 2, 3) }));
  });

  it("corrects an answer from what it was, without telling it twice", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(tab("Répondues 1"));
    fireEvent.click(button("Bleu, non compté"));
    expect(await shown("Non compté Bleu calque LOT_DIVERS")).toBeVisible();
    await waitFor(() => expect(button("Choisir un réseau")).toBeEnabled());
    fireEvent.click(button("Choisir un réseau"));
    fireEvent.click(await screen.findByRole("button", { name: "GAZ Gaz" }));
    await waitFor(() => expect(sent).toEqual([{ answer: "GAZ", seen: "autre", targets: on(BLUE, 3) }]));
    expect(await shown("GAZ — Gaz Bleu calque LOT_DIVERS")).toBeVisible();
    expect(button("Annuler la réponse")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
  });
});

describe("« Réseaux à nommer » : what is left to do with the answers", () => {
  it("is told in « Répondues »: how many wait for a new reading of the plan, and the way to it", async () => {
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("EU — Eaux usées"));
    await shown("Vert");
    fireEvent.click(tab("Répondues 2"));
    // Said before the member follows it: this way leads to another reading, at its price.
    expect(screen.getByText("2 réponses attendent une nouvelle analyse.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Relire le plan" })).toHaveAttribute("href", REREAD);
  });

  it("is the length to take in the items, for a plan read against their list", async () => {
    show(true, POSTS);
    await asked("Magenta tireté");
    fireEvent.click(button("EU — Eaux usées"));
    await shown("Vert");
    fireEvent.click(tab("Répondues 2"));
    // « Ne pas compter » leaves no length to take.
    expect(screen.getByText("1 longueur à prendre dans les postes.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ouvrir les postes" })).toHaveAttribute("href", POSTS);
    expect(screen.queryByRole("link", { name: "Relire le plan" })).toBeNull();
  });

  it("says nothing of it to a reader, nor once a reading holds every answer", async () => {
    for (const view of [{ ...LIST, can_answer: false }, { ...LIST, waiting: 0 }]) {
      state = view;
      const screenOf = show();
      await shown("Magenta tireté");
      fireEvent.click(tab("Répondues 1"));
      expect(await screen.findByRole("button", { name: "Bleu, non compté" })).toBeVisible();
      expect(screen.queryByRole("link", { name: "Relire le plan" })).toBeNull();
      screenOf.unmount();
    }
  });

  it("is told before the takeoff is sent", async () => {
    const reminder = (postsHref?: string) => render(<SWRConfig value={{ provider: () => new Map() }}><QuestionsWaiting jobId={JOB} projectId={PROJECT} postsHref={postsHref} /></SWRConfig>);
    state = { ...LIST, waiting: 3 };
    const first = reminder();
    expect(await screen.findByText("Réseaux à nommer : 3 réponses attendent une nouvelle analyse.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Relire le plan" })).toHaveAttribute("href", REREAD);
    first.unmount();
    state = answered(answered(LIST, { answer: "EU", seen: null, targets: on(MAGENTA, 1, 2, 3) }), { answer: "EF", seen: null, targets: on(GREEN, 2) });
    const second = reminder(POSTS);
    expect(await screen.findByText("Réseaux à nommer : 2 longueurs à prendre dans les postes.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ouvrir les postes" })).toHaveAttribute("href", POSTS);
    second.unmount();
    // Nothing waits; or, for a plan sent item by item, only what is no pipe.
    for (const [view, href, reads] of [[{ ...LIST, waiting: 0 }, undefined, 3], [LIST, POSTS, 4]] as const) {
      state = view;
      const { container, unmount } = reminder(href);
      await waitFor(() => expect(listRead).toBe(reads));
      await act(async () => { await Promise.resolve(); });
      expect(container).toBeEmptyDOMElement();
      unmount();
    }
  });
});

describe("« Réseaux à nommer » : an answer that fails", () => {
  it.each([["a cut line", "cut" as const, /La réponse n’est pas enregistrée/], ["a failure", { status: 500, message: "Panne fictive." }, /Panne fictive/]])(
    "keeps the question open after %s, says nothing is kept and sends the same answer again", async (_name, refusal, sentence) => {
      refusals = [refusal];
      show();
      await asked("Magenta tireté");
      fireEvent.click(button("EU — Eaux usées"));
      expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
      expect(await shown("Magenta tireté")).toBeVisible();
      expect(tab("À nommer 2")).toBeVisible();
      expect(screen.queryByText(/enregistré pour/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Annuler" })).toBeNull();
      expect(button("EU — Eaux usées")).toBeEnabled();
      // Another question looked at, the failure stays with its own, marked in the list.
      fireEvent.click(button("Vert"));
      await shown("Vert");
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(button("Magenta tireté, réponse non enregistrée"));
      expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
      fireEvent.click(button("Réessayer"));
      await shown("Vert");
      expect(sent[1]).toEqual(sent[0]);
      expect(screen.queryByRole("alert")).toBeNull();
    });

  it("reads the list again when another member answered meanwhile, and shows their answer", async () => {
    refusals = [{ status: 409, message: "Un autre membre a répondu entre-temps." }];
    show();
    await asked("Magenta tireté");
    fireEvent.click(button("EU — Eaux usées"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Un autre membre a répondu entre-temps.");
    expect(screen.queryByRole("button", { name: "Réessayer" })).toBeNull();
    state = answered(LIST, { answer: "EV", seen: null, targets: on(MAGENTA, 1, 2, 3) });
    fireEvent.click(button("Recharger"));
    expect(await shown("EV — Eaux vannes Magenta tireté")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(tab("Répondues 2")).toHaveAttribute("aria-selected", "true");
  });

  it("says when the questions cannot be read, and reads them again", async () => {
    unreadable = true;
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de lire les questions.");
    unreadable = false;
    fireEvent.click(button("Réessayer"));
    await shown("Magenta tireté");
  });
});

describe("« Réseaux à nommer » : what is set aside, read only, nothing left", () => {
  it("keeps what the sorting set aside with its reason, found by a tap on the plan and answered", async () => {
    show();
    await waitFor(() => expect(lit()).toBe("Traits : Magenta tireté"));
    expect(screen.getByText("Un tuyau manque ? Touchez-le sur le plan.")).toBeVisible();
    tap(0.5, 0.6);
    await shown("Tracé écarté Gris");
    expect(screen.getAllByText("Gris ou noir, sans étiquette sûre")[0]).toBeVisible();
    expect(tab("Écartés 2")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("2 autres tracés non listés.")).toBeVisible();
    // Labels already name these strokes one by one: an answer would not count.
    tap(0.5, 0.95);
    await shown("Noir");
    expect(screen.queryByRole("button", { name: "EF — Eau froide" })).toBeNull();
    // The question the taps left is one touch away.
    expect(button("Revenir à Magenta tireté")).toBeVisible();
    tap(0.5, 0.6);
    await shown("Gris");
    await waitFor(() => expect(button("EF — Eau froide")).toBeEnabled());
    fireEvent.click(button("EF — Eau froide"));
    await waitFor(() => expect(sent).toEqual([{ answer: "EF", seen: null, targets: on(GREY, 1) }]));
    // The strokes the member caught stay shown, now answered.
    expect(await shown("EF — Eau froide Gris")).toBeVisible();
    fireEvent.click(button("Revenir à Magenta tireté"));
    expect(await shown("Magenta tireté")).toBeVisible();
    expect(tab("À nommer 2")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: /^Revenir à/ })).toBeNull();
  });

  it("tells apart what the plan says is there already, first and each with its short reason, and counts it in one touch", async () => {
    const drain = { id: `${sheetId(1)}|oc:L1`, pen: pen("#a05000", null, "EU HORS PROJET"), targets: on("oc:L1", 1), answerable: true, existing: true, named: "EU", choices: ["EU", "EUV", "EF"], reason: "dit par le calque" };
    const cold = { id: `${sheetId(1)}|${GREEN}`, pen: pen("#00a000"), targets: on(GREEN, 1), answerable: true, existing: true, choices: ["EF", "ECS", "EU"], reason: "dit par la légende" };
    state = reviewQuestionsSchema.parse({ ...LIST, questions: LIST.questions.slice(0, 1), aside: [...LIST.aside, drain, cold] });
    show();
    await asked("Magenta tireté");
    fireEvent.click(tab("Écartés 4"));
    expect(screen.getAllByRole("heading", { level: 4 }).map((title) => title.textContent)).toEqual(["Existant ou hors lot", "Gris ou noir, sans étiquette sûre", "Ses étiquettes nomment plusieurs réseaux"]);
    const rows = within(screen.getByRole("region", { name: "Existant ou hors lot" })).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Marron, Dit par le calque", "Vert, Dit par la légende"]);
    fireEvent.click(rows[0]);
    await shown("Existant ou hors lot Marron calque EU HORS PROJET");
    await waitFor(() => expect(button("Compter en EU")).toBeEnabled());
    // Not counted already: nothing to refuse, and no list of networks where the plan names one.
    for (const name of ["Ne pas compter", "EU — Eaux usées", "EF — Eau froide"]) expect(screen.queryByRole("button", { name })).toBeNull();
    fireEvent.click(button("Compter en EU"));
    await waitFor(() => expect(sent).toEqual([{ answer: "EU", seen: null, targets: on("oc:L1", 1) }]));
  });

  it("keeps the height of one question to the next, whether it asks for a network or only if it counts", async () => {
    const unclear = { id: `${sheetId(1)}|oc:L1`, pen: pen("#a05000", null, "EU BATIMENT EXISTANT"), targets: on("oc:L1", 1), named: "EU", choices: ["EU", "EUV", "EF"], shared: false, evidence: [] };
    state = reviewQuestionsSchema.parse({ ...LIST, questions: [unclear, ...LIST.questions] });
    show();
    const heights = () => [document.querySelector("[data-review-questions]")!, screen.getByRole("heading", { level: 3 }).closest("section")!].map(({ className }) => className.split(" ").filter((name) => name.includes("min-h-")));
    await asked("Ce réseau est-il à compter \\? Marron calque EU BATIMENT EXISTANT");
    const counted = heights();
    fireEvent.click(button("Ne pas compter"));
    await asked("Magenta tireté");
    expect(counted).toEqual(heights());
  });

  it("asks whether a layer whose words are unclear counts, and quotes it", async () => {
    const unclear = { id: `${sheetId(1)}|oc:L1`, pen: pen("#a05000", null, "EU BATIMENT EXISTANT"), targets: on("oc:L1", 1), named: "EU", choices: ["EU", "EUV", "EF"], shared: false,
      evidence: [{ text: "Le nom du calque ne dit pas clairement si ce réseau est à poser", pages: [sheetId(1)] }] };
    state = reviewQuestionsSchema.parse({ ...LIST, questions: [unclear, ...LIST.questions] });
    show();
    await asked("Ce réseau est-il à compter \\? Marron calque EU BATIMENT EXISTANT");
    expect(screen.getByText("Le nom du calque ne dit pas clairement si ce réseau est à poser")).toBeVisible();
    expect(within(screen.getByRole("group", { name: "Réponse pour 1 feuille" })).getAllByRole("button").map((element) => element.textContent)).toEqual(["Compter en EU", "Ne pas compter", "Autre réseau"]);
    fireEvent.click(button("Ne pas compter"));
    await waitFor(() => expect(sent).toEqual([{ answer: "autre", seen: null, targets: on("oc:L1", 1) }]));
  });

  it("shows a reader everything and no answer", async () => {
    state = { ...LIST, can_answer: false };
    show();
    await shown("Magenta tireté");
    expect(await screen.findByText("3 étiquettes EU le long de ces traits")).toBeVisible();
    expect(lit()).toBe("Traits : Magenta tireté");
    expect(button("Feuille suivante")).toBeEnabled();
    expect(tab("Écartés 2")).toBeEnabled();
    for (const name of [/^EU/, "Autre réseau", "Ne pas compter", "Exclure cette feuille"]) expect(screen.queryByRole("button", { name })).toBeNull();
  });

  it("tells the sheets whose strokes were not sorted", async () => {
    state = { ...LIST, sheets: LIST.sheets.map((sheet) => ({ ...sheet, sorted: sheet.page === 1 })) };
    show();
    await shown("Magenta tireté");
    expect(screen.getByText("2 feuilles n’ont pas été triées.")).toBeVisible();
  });

  it("has no panel, and holds nothing open, when there is nothing to show", async () => {
    state = { ...LIST, questions: [], answered: [], aside: [], left_out: 0, waiting: 0 };
    show();
    await screen.findByText("Les lignes");
    await waitFor(() => expect(listRead).toBeGreaterThan(0));
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByRole("button", { name: /à nommer$/ })).toBeNull();
    expect(screen.getByText("Les lignes")).toBeVisible();
  });

  it("ends on what is left to do: read the plan again while answers wait, else nothing", async () => {
    state = { ...LIST, questions: [] };
    const first = show();
    expect(await shown("C’est répondu. Une nouvelle analyse du plan en tiendra compte.")).toBeVisible();
    // Said once.
    fireEvent.click(tab("Répondues 1"));
    expect(screen.getAllByRole("link", { name: "Relire le plan" })).toHaveLength(1);
    expect(screen.queryByText(/attend une nouvelle analyse/)).toBeNull();
    expect(tab("Écartés 2")).toBeEnabled();
    first.unmount();
    state = answered(LIST, { answer: "EU", seen: null, targets: on(MAGENTA, 1, 2, 3) });
    state = { ...state, questions: [] };
    const second = show(true, POSTS);
    expect(await shown("C’est répondu. Prenez ces longueurs dans les postes.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Ouvrir les postes" })).toHaveAttribute("href", POSTS);
    second.unmount();
    state = { ...LIST, questions: [], waiting: 0 };
    show();
    expect(await shown("Plus rien à nommer.")).toBeVisible();
    expect(screen.queryByRole("link", { name: "Relire le plan" })).toBeNull();
    fireEvent.click(button("Revenir aux lignes"));
    expect(await entrance(0)).toBeVisible();
    expect(screen.getByText("Les lignes")).toBeVisible();
  });

  it("folds on Escape, the focus back on the way in", async () => {
    show();
    (await shown("Magenta tireté")).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(await entrance(2)).toHaveFocus();
    expect(open()).toBe(false);
  });
});

describe("the way to the questions from another screen", () => {
  const REVIEW = `/dashboard/affaires/${PROJECT}/takeoff/${JOB}/review/targeted`;
  const toName = (n: number) => `${REVIEW}?questions=1&feuille=${sheetId(n)}`, setAside = (n: number) => `${REVIEW}?questions=ecartes&feuille=${sheetId(n)}`;
  const viewer = () => render(<SWRConfig value={{ provider: () => new Map() }}><TakeoffVectorViewer jobId={JOB} planSetId={null} questionsAt={{ projectId: PROJECT, jobId: JOB }} /></SWRConfig>);
  const way = (name: string) => screen.findByRole("link", { name });

  it("counts what the sheet shown leaves to ask and what it sets aside, each leading to its own list", async () => {
    viewer();
    expect(await way("1 réseau à nommer")).toHaveAttribute("href", toName(1));
    expect(await way("2 tracés écartés")).toHaveAttribute("href", setAside(1));
    expect(screen.queryByText(/à revoir/)).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Page lue" }), { target: { value: sheetId(2) } });
    expect(await way("2 réseaux à nommer")).toHaveAttribute("href", toName(2));
    expect(await way("1 tracé écarté")).toHaveAttribute("href", setAside(2));
    fireEvent.change(screen.getByRole("combobox", { name: "Page lue" }), { target: { value: sheetId(3) } });
    expect(await way("1 réseau à nommer")).toBeVisible();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it.each([4, 0])("leads to what the sheet sets aside once it has none left to name, %i of its groups to review", async (groups) => {
    toReview = groups;
    state = { ...LIST, questions: [] };
    viewer();
    expect(await way("2 tracés écartés")).toHaveAttribute("href", setAside(1));
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("says nothing once the sheet has neither, and keeps the count of a sheet whose strokes were never sorted", async () => {
    state = { ...LIST, questions: [], aside: [], sheets: LIST.sheets.map((sheet) => ({ ...sheet, sorted: sheet.page !== 2 })) };
    viewer();
    await waitFor(() => expect(listRead).toBe(1));
    await waitFor(() => expect(screen.queryByText(/à revoir/)).toBeNull());
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Page lue" }), { target: { value: sheetId(2) } });
    expect(await screen.findByText("4 groupes de tracés à revoir")).toBeVisible();
  });

  it("opens on the strokes set aside when they are what was asked for, and keeps the answer given to them in sight", async () => {
    show(true, null, { aside: true, sheet: null });
    expect(await shown("Tracé écarté Gris")).toBeVisible();
    expect(tab("Écartés 2")).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(button("EF — Eau froide")).toBeEnabled());
    expect(lit()).toBe("Traits : Gris");
    fireEvent.click(button("EF — Eau froide"));
    expect(await shown("EF — Eau froide Gris")).toBeVisible();
    expect(tab("À nommer 2")).toBeEnabled();
  });

  it("opens on what the plan says is there already, the first of the list, when the sheet has some", async () => {
    const drain = (n: number) => ({ id: `${sheetId(n)}|oc:L1`, pen: pen("#a05000", null, `EU EXISTANT ${n}`), targets: on("oc:L1", n), answerable: true, existing: true, named: "EU", choices: ["EU", "EUV", "EF"], reason: "dit par le calque" });
    state = reviewQuestionsSchema.parse({ ...LIST, aside: [...LIST.aside, drain(3), drain(1)] });
    const first = show(true, null, { aside: true, sheet: sheetId(1) });
    expect(await shown("Existant ou hors lot Marron 1 calque EU EXISTANT 1")).toBeVisible();
    await waitFor(() => expect(button("Compter en EU")).toBeEnabled());
    first.unmount();
    // None on that sheet: what it does set aside, not another sheet's.
    show(true, null, { aside: true, sheet: sheetId(2) });
    expect(await shown("Tracé écarté Noir")).toBeVisible();
    await waitFor(() => expect(page()).toBe(sheetId(2)));
  });

  it("opens on what the sheet counted, on that very sheet, wherever the proof is read", async () => {
    const [magenta, green] = LIST.questions, evidence = [{ text: "3 étiquettes EU le long de ces traits", pages: [sheetId(3)] }];
    state = { ...LIST, questions: [{ ...magenta, evidence }, green] };
    const first = show(true, null, { aside: true, sheet: sheetId(2) });
    expect(await shown("Tracé écarté Noir")).toBeVisible();
    await waitFor(() => expect(page()).toBe(sheetId(2)));
    await waitFor(() => expect(lit()).toBe("Traits : Noir"));
    first.unmount();
    const second = show(true, null, { aside: false, sheet: sheetId(2) });
    expect(await asked("Magenta tireté")).toBeVisible();
    expect(page()).toBe(sheetId(2));
    second.unmount();
    // Answered since on that sheet, the first one left shows.
    state = { ...LIST, questions: [green] };
    show(true, null, { aside: false, sheet: sheetId(1) });
    expect(await asked("Vert")).toBeVisible();
    expect(page()).toBe(sheetId(2));
  });

  it("turns to that sheet when the sheets are read after the questions", async () => {
    let read = () => {};
    sheetsWait = new Promise((resolve) => { read = resolve; });
    const cache = new Map<string, { data?: unknown }>();
    show(true, null, { aside: true, sheet: sheetId(2) }, cache);
    await waitFor(() => expect([...cache.values()].map(({ data }) => data)).toContainEqual(LIST));
    await act(async () => read());
    expect(await shown("Tracé écarté Noir")).toBeVisible();
    await waitFor(() => expect(page()).toBe(sheetId(2)));
  });

  it("stays on that sheet when the line to review comes after, and goes to its line once folded", async () => {
    const cache = new Map(), review = (lines: string[]) => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Review open postsHref={null} asked={{ aside: true, sheet: sheetId(2) }} lines={lines} /></SWRConfig>;
    const { rerender } = render(review([]));
    await shown("Tracé écarté Noir");
    await waitFor(() => expect(page()).toBe(sheetId(2)));
    rerender(review([LAST_LINE]));
    expect(page()).toBe(sheetId(2));
    fireEvent.click(button("Revenir aux lignes"));
    await entrance(2);
    expect(page()).toBe(sheetId(3));
  });

  it("opens again on what is to name once folded, unless the member chose a stroke set aside", async () => {
    const first = show(true, null, { aside: true, sheet: sheetId(2) });
    await shown("Tracé écarté Noir");
    fireEvent.click(button("Revenir aux lignes"));
    fireEvent.click(await entrance(2));
    expect(await shown("Magenta tireté")).toBeVisible();
    first.unmount();
    show(true, null, { aside: true, sheet: sheetId(2) });
    await shown("Tracé écarté Noir");
    fireEvent.click(button("Gris"));
    await shown("Tracé écarté Gris");
    fireEvent.click(button("Revenir aux lignes"));
    fireEvent.click(await entrance(2));
    expect(await shown("Tracé écarté Gris")).toBeVisible();
  });
});

describe("the names of the pens", () => {
  const named = (...pens: ReviewQuestionsView["questions"][number]["pen"][]) => {
    const entries = questionEntries({ ...LIST, answered: [], aside: [], questions: pens.map((drawn, index) => ({ ...LIST.questions[0], id: `${index}`, pen: drawn })) });
    const nameOf = penNames(entries);
    return pens.map(nameOf);
  };
  it.each([
    ["Magenta tireté", ["#c000c0"], "6,3@0"], ["Marron", ["#806000"], null], ["Orange", ["#e07000"], null], ["Turquoise", ["#50b0a0"], null], ["Bleu clair", ["#00a0c8"], null],
    ["Noir", ["#202020"], null], ["Gris", ["#808080"], null], ["Rouge et bleu", ["#ff0000", "#0000ff"], null], ["Plusieurs couleurs", ["#ff0000", "#0000ff", "#00ff00"], null],
    ["Trait", [], null], ["À motif", ["pattern:P1"], null],
  ])("says « %s », as the sample shows it, whatever its layer", (name, colors, dash) => {
    expect(named({ colors, width: 0.5, dash, layer: null })).toEqual([name]);
    expect(named({ colors, width: 0.5, dash, layer: "PLB_DIVERS" })).toEqual([name]);
  });

  it("tells apart the pens that would read alike, one name for one pen", () => {
    const thin = pen("#808080"), thick = { ...pen("#909090"), width: 1.2 };
    expect(named(thick, thin, pen("#c000c0"), thin)).toEqual(["Gris épais", "Gris fin", "Magenta", "Gris fin"]);
    const layers = [pen("#808080", null, "MURS"), pen("#808080", null, "LOT_7"), pen("#808080", null, "COTES")];
    expect(new Set(named(...layers))).toEqual(new Set(["Gris 1", "Gris 2", "Gris 3"]));
    // The answers move the entries, never the names.
    expect(named(...[...layers].reverse())).toEqual(named(...layers).reverse());
  });
});

describe("a tap on the plan", () => {
  const strokes = { [MAGENTA]: { cut: false, at: [0, 50_000, 100_000, 50_000] }, [GREY]: { cut: false, at: [0, 52_000, 100_000, 52_000] } };
  const at = (y: number) => entryAt(questionEntries(LIST), sheetId(1), strokes, { x: 500, y }, { width: 1000, height: 500 }, 12)?.kind ?? null;
  it("is for the question in reach rather than for what was set aside along it, unless it is right on it", () => {
    // The question lies at 250, the wall at 260.
    expect(at(252)).toBe("question");
    expect(at(256)).toBe("question");
    expect(at(260)).toBe("aside");
    expect(at(275)).toBeNull();
  });
});

describe("the networks offered beside the first three", () => {
  it("are every pipe network, once", () => {
    expect(NETWORK_GROUPS.flatMap(({ codes }) => codes).sort()).toEqual([...PIPE_NETWORK_CODES].sort());
  });
});

describe("useReviewQuestions beside another task on the plan", () => {
  it("neither turns the sheet nor moves the view while a trace is in progress", async () => {
    const turn = vi.fn(), aim = vi.fn();
    const control = { choice: true, frameFolded: false, usedAt: () => 0, use: () => undefined, set: () => undefined, frame: () => undefined };
    const pages = [1, 2, 3].map((n) => ({ id: sheetId(n), reading: { size_pt: SIZE } }));
    state = { ...LIST, questions: [LIST.questions[1]] };
    const { result, rerender } = renderHook(({ blocked }: { blocked: "trace" | null }) => useReviewQuestions({ jobId: JOB, rereadHref: null, host: { open: true, control, postsHref: null }, pages,
      pageId: sheetId(1), setPageId: turn, views: VIEWS, setViews: () => undefined, setAimed: aim, focusKey: "", blocked, movedSince: () => false }),
    { initialProps: { blocked: "trace" as "trace" | null }, wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
    await waitFor(() => expect(result.current.panel).not.toBeNull());
    expect(result.current.active).toBe(false);
    expect(result.current.layer({ width: 10, height: 10 })).toBeNull();
    expect(turn).not.toHaveBeenCalled();
    rerender({ blocked: null });
    await waitFor(() => expect(turn).toHaveBeenCalledWith(sheetId(2)));
    expect(aim).not.toHaveBeenCalled();
  });
});
const VIEWS = new Map();
