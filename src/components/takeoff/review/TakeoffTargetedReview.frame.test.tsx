import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The targeted review's frame, round 2 of its review, as the member meets it. Ways it fails, written before the code:
// - F1: what « Couverture » holds is hidden in its folded panel, the amounts' error with it; a point that arrives after
//   the page is not announced;
// - F3: the line an address names, on a cold load of a vector reading, is not scrolled into view;
// - F4: the decision's column cannot be widened as main's could (« Largeur du détail »), nor keep its width;
// - F7: the rules' recompute offered twice, once in the loading frame and once in the reading's;
// - F8: Escape on « Enregistrer » folds the decision over a quantity being typed;
// - a key meant for « Réseaux à nommer » (« E », « V ») decides the line it hides, or the screen's keys stay dead once it is gone.

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" }, tenantId: "tenant" }) }));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false, value: null }) }));
vi.mock("@/lib/takeoff/client", () => ({
  fetchTakeoffReview: vi.fn(),
  fetchTakeoffDpgfSummary: vi.fn(),
  patchTakeoffItems: vi.fn(),
  applyTakeoffJob: vi.fn(),
  isTakeoffApiError: () => false,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS: 1000,
}));
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: vi.fn(),
  fetchLaunchPageContributions: vi.fn(),
}));
vi.mock("@/components/takeoff/useTakeoffRequestActivity", () => ({ useTakeoffRequestActivity: () => ({ data: undefined }) }));

import { TakeoffTargetedReview } from "@/components/takeoff/review/TakeoffTargetedReview";
import { fetchTakeoffDpgfSummary, fetchTakeoffReview, patchTakeoffItems } from "@/lib/takeoff/client";
import { fetchTakeoffJobPageContributions } from "@/lib/takeoff/page-contributions-client";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import type { TakeoffJobItem } from "@/lib/takeoff/types";
import { applyWorkspaceRules } from "@/components/workspace/workspace-css.test-utils";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const ids = ["33333333-3333-4333-8333-333333333331", "33333333-3333-4333-8333-333333333332", "33333333-3333-4333-8333-333333333333"];
const failing: TakeoffRuleResult = { rule: "non_observable", status: "fail", code: "NON_OBSERVABLE_TO_ENTER", version: 1, acceptable: true,
  reason: "Quantité à vérifier." };

function item(id: string, designation: string, extra: Partial<TakeoffJobItem> = {}): TakeoffJobItem {
  return { id, designation, quantity: 4, unit: "ml", confidence: 0.4, evidence: "Plan", source_file_name: "plan-fictif.pdf", source_page: 1,
    metadata: {}, is_excluded: false, exclusion_reason: null, is_verified: false, verified_at: null, verified_by: null,
    created_at: "2026-11-04T10:00:00.000Z", updated_at: "2026-11-04T10:00:00.000Z", rule_results: [failing], rules_stale: false,
    rules_evaluated_at: "2026-11-04T10:00:01.000Z", ...extra };
}
const ITEMS = [item(ids[0], "Réseau fictif A"), item(ids[1], "Réseau fictif B"), item(ids[2], "Réseau fictif C")];

function job(level: "B" | "C", items = ITEMS) {
  vi.mocked(fetchTakeoffReview).mockResolvedValue({
    job: { id: JOB_ID, status: "completed", level, source_file_name: "plan-fictif.pdf", plan_set_id: null, version_number: 1 },
    items: { data: items, pagination: { total: items.length, offset: 0, limit: 200 } },
  } as never);
}

const CONTEXT = { version_id: VERSION_ID, item_pricing: [], unlinked_item_ids: [ids[2]],
  posts: [{ line_id: "55555555-5555-4555-8555-555555555551", title: "Poste fictif", lot_id: null, amount_cents: 150000,
    lot_amount_cents: null, impact_cents: null, recommend_review: true, item_ids: [ids[1]] }] };

/** The review context (null: it fails), the reading (refused), and `onRequest` for any other request. */
function stubFetch(context: unknown, onRequest?: (url: string, init?: RequestInit) => Promise<Response>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/review-context")) {
      return context === null ? new Response(JSON.stringify({ ok: false }), { status: 500 })
        : new Response(JSON.stringify({ ok: true, data: context }), { status: 200 });
    }
    if (onRequest) return onRequest(url, init);
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  job("B");
  vi.mocked(fetchTakeoffDpgfSummary).mockResolvedValue({ summary: { total_lines: 0, to_confirm: 0, significant_gaps: 0,
    lines_without_proof: 0, forced_manual: 0, unused_takeoff_items: 0 } } as never);
  vi.mocked(fetchTakeoffJobPageContributions).mockResolvedValue({ version_id: VERSION_ID, pages: [], jobs: [],
    unidentified_item_ids: [], other_takeoff_line_count: 0 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

/** The plan's reading under way: no failure takes the first place of the note. */
const stillReading = () => new Promise<Response>(() => undefined);
const review = (canEdit = true) => render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId={PROJECT_ID} canEdit={canEdit} />);
/** The send's note: what the send button is described by. */
const sendNote = () => document.getElementById(
  screen.getByRole("button", { name: "Envoyer au tableau de chiffrage" }).getAttribute("aria-describedby") ?? "");
/** The status that says `sentence` (its note's words), or null. */
const noteSaying = (sentence: string) => [...document.querySelectorAll<HTMLElement>("[role='status']")]
  .find((note) => note.textContent?.includes(sentence)) ?? null;

describe("TakeoffTargetedReview, « Couverture » and its note (F1, F2)", () => {
  it("counts the points to see in one warning, opens « Couverture » on the first, and says the amounts' error whole", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/review-context")
      ? new Promise<Response>((resolve) => { answer = resolve; }) : Promise.resolve(new Response(null, { status: 404 }))));
    review();
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    // The note listens before it has anything to say: the status that says the points was there, silent, before.
    const listening = new Set(document.querySelectorAll("[role='status']"));
    expect(noteSaying("à voir")).toBeNull();
    await act(async () => answer(new Response(JSON.stringify({ ok: true, data: CONTEXT }), { status: 200 })));
    await waitFor(() => expect(noteSaying("2 points de couverture à voir.")).not.toBeNull());
    const note = noteSaying("2 points de couverture à voir.");
    expect(listening.has(note!)).toBe(true);
    expect(screen.getByRole("button", { name: "Couverture" })).toHaveAccessibleDescription("2 à voir");

    fireEvent.click(within(note!).getByRole("button", { name: "Voir la couverture" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Couverture" })).toHaveFocus());
    expect(screen.getByText("1 ligne sans rattachement chiffré : enjeu financier inconnu.")).toBeVisible();
    expect(screen.getByRole("list", { name: "Postes à contrôler" })).toHaveAttribute("data-coverage-point", "posts");
    const coverage = screen.getByRole("button", { name: "Couverture" });
    fireEvent.keyDown(screen.getByRole("list", { name: "Postes à contrôler" }), { key: "Escape" });
    await waitFor(() => expect(coverage).toHaveAttribute("aria-expanded", "false"));
    expect(coverage).toHaveFocus();
  });

  it("says one point in its own sentence", async () => {
    stubFetch({ ...CONTEXT, posts: [] });
    review();
    await waitFor(() => expect(noteSaying("1 ligne sans rattachement chiffré : contrôle recommandé.")).not.toBeNull());
    expect(noteSaying("points de couverture")).toBeNull();
  });

  it("says the amounts' error over the plan, never only inside the folded panel", async () => {
    stubFetch(null);
    review();
    const sentence = "Montants de contrôle indisponibles : le risque financier reste à apprécier.";
    // Said once, by a note of its own over the plan, which the folded « Couverture » does not hide.
    await waitFor(() => expect(screen.getByText(sentence)).toBeVisible());
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Couverture" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("alert")).toHaveTextContent(sentence);
  });
});

describe("TakeoffTargetedReview, the decision's column (F4, F8)", () => {
  it("keeps the width the member gave the decision from line to line, between main's bounds", async () => {
    stubFetch(CONTEXT);
    review();
    const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
    const separator = screen.getByRole("separator", { name: "Largeur du détail" });
    expect(separator).toHaveAttribute("aria-valuenow", "420");
    expect(separator).toHaveAttribute("aria-valuemin", "340");
    expect(separator).toHaveAttribute("aria-valuemax", "720");
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    fireEvent.click(within(list).getByText("Réseau fictif B"));
    expect(screen.getByRole("separator", { name: "Largeur du détail" })).toHaveAttribute("aria-valuenow", "460");
    fireEvent.keyDown(screen.getByRole("separator", { name: "Largeur du détail" }), { key: "End" });
    expect(screen.getByRole("separator", { name: "Largeur du détail" })).toHaveAttribute("aria-valuenow", "720");
  });
});

// Round 3 of the review. Ways it fails, written before the code:
// - under 64rem the entry opens « Décision », which folds « Lignes à revoir »; after Enter or Escape the focus was sent to
//   the folded list, stayed on the quantity field (a field refuses bare keys) and ↑ ↓ E V I F2 did nothing;
// - in « Plan seul » the reason of a disabled send left with the neutral notes, the button staying, disabled, unexplained.
describe("TakeoffTargetedReview under 64rem, one sheet at a time", () => {
  /** jsdom lays nothing out: every element measures 800 px wide, a tablet in portrait. */
  function narrow() {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() =>
      ({ left: 0, top: 0, right: 800, bottom: 1000, x: 0, y: 0, width: 800, height: 1000, toJSON: () => ({}) }) as DOMRect);
  }
  const selected = () => screen.getAllByRole("option", { hidden: true }).find((option) => option.getAttribute("aria-selected") === "true");

  // Lines whose quantity the plan shows: Enter saves the line's own quantity without a step of its own.
  const printed: TakeoffRuleResult = { rule: "area_printed", status: "fail", code: "AREA_PRINTED_MISMATCH", version: 3, acceptable: true,
    reason: "Surface écrite différente.", details: { printed_m2: 20, measured_m2: 4, expected_basis: "net_floor" } };

  // Round 2 of the lot's review: the fallback was the screen's unnamed root, outside the frame: F6 did nothing from it,
  // and a line changed by ↑ ↓ was told to nobody (the list, which says its active line, no longer held the focus).
  it.each(["Enter", "Escape"])("leaves the keys in « Décision » after %s ends an entry, the lines folded", async (key) => {
    narrow();
    job("B", ITEMS.map((line) => ({ ...line, rule_results: [printed] })));
    stubFetch(CONTEXT);
    review();
    const list = await screen.findByRole("listbox", { name: "Lignes à trancher", hidden: true });
    await within(list).findByText("Réseau fictif A");
    expect(screen.getByRole("button", { name: "Lignes à revoir" })).toHaveAttribute("aria-expanded", "false");
    expect(selected()).toHaveTextContent("Réseau fictif A");

    // The line's own quantity typed: Enter saves nothing (it is unchanged), Escape cancels.
    fireEvent.keyDown(document.body, { key: "4" });
    const field = await screen.findByRole("textbox", { name: /Quantité/ });
    await waitFor(() => expect(field).toHaveFocus());
    expect(screen.getByRole("button", { name: "Lignes à revoir" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(field, { key });

    const decision = screen.getByRole("complementary", { name: "Décision" });
    expect(decision).toHaveFocus();
    fireEvent.keyDown(decision, { key: "ArrowDown" });
    expect(selected()).toHaveTextContent("Réseau fictif B");
    // Told once, by the screen's own status, which no sheet folds.
    const told = screen.getAllByRole("status").filter((status) => status.textContent === "Ligne 2 sur 3 : Réseau fictif B");
    expect(told).toHaveLength(1);
    expect(decision).not.toContainElement(told[0]);

    // E acts on the line « Décision » shows (the write mocked).
    fireEvent.keyDown(decision, { key: "e" });
    const dialog = await screen.findByRole("dialog", { name: "Exclure 1 ligne" });
    fireEvent.change(within(dialog).getByLabelText(/Motif d.exclusion/), { target: { value: "Doublon fictif" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Exclure" }));
    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [expect.objectContaining({
      item_id: ids[1], fields: { is_excluded: true, exclusion_reason: "Doublon fictif" } })] }));
  });

  it("goes on with F6 from « Décision » to the frame's next pane", async () => {
    narrow();
    job("B", ITEMS.map((line) => ({ ...line, rule_results: [printed] })));
    stubFetch(CONTEXT);
    review();
    await within(await screen.findByRole("listbox", { name: "Lignes à trancher", hidden: true })).findByText("Réseau fictif A");
    fireEvent.keyDown(document.body, { key: "4" });
    const field = await screen.findByRole("textbox", { name: /Quantité/ });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.keyDown(field, { key: "Escape" });
    const decision = screen.getByRole("complementary", { name: "Décision" });
    expect(decision).toHaveFocus();
    fireEvent.keyDown(decision, { key: "F6" });
    expect(document.activeElement).not.toBe(decision);
    expect(document.activeElement?.closest("[data-workspace]")).not.toBeNull();
  });

  it("gives the list the focus back where it is shown, and the list says the line itself", async () => {
    job("B", ITEMS.map((line) => ({ ...line, rule_results: [printed] })));
    stubFetch(CONTEXT);
    review();
    const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
    await within(list).findByText("Réseau fictif A");
    fireEvent.keyDown(list, { key: "4" });
    const field = await screen.findByRole("textbox", { name: /Quantité/ });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.keyDown(field, { key: "Escape" });
    expect(list).toHaveFocus();
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(selected()).toHaveTextContent("Réseau fictif B");
    // The list says its line itself: nothing else tells it.
    expect(screen.queryAllByRole("status").filter((status) => status.textContent?.startsWith("Ligne 2 sur 3"))).toEqual([]);
  });

  // The frame's review, round 2: the frame folded « Décision » without its screen knowing, so choosing another line, or
  // typing a quantity, « opened » a panel the screen believed open and nothing changed; the field stayed in a hidden body.
  it("opens « Décision » again from a line or a typed digit after the member opened the lines over it", async () => {
    narrow();
    stubFetch(CONTEXT);
    review();
    const list = await screen.findByRole("listbox", { name: "Lignes à trancher", hidden: true });
    await within(list).findByText("Réseau fictif A");
    const lines = () => screen.getByRole("button", { name: "Lignes à revoir" });
    const decision = () => screen.getByRole("button", { name: "Décision" });

    fireEvent.click(lines());
    await waitFor(() => expect(lines()).toHaveAttribute("aria-expanded", "true"));
    fireEvent.click(within(list).getByText("Réseau fictif A"));
    await waitFor(() => expect(decision()).toHaveAttribute("aria-expanded", "true"));
    expect(lines()).toHaveAttribute("aria-expanded", "false");

    // The member opens the lines from their heading: the frame folds « Décision », and its screen knows.
    fireEvent.click(lines());
    await waitFor(() => expect(decision()).toHaveAttribute("aria-expanded", "false"));
    fireEvent.click(within(list).getByText("Réseau fictif B"));
    await waitFor(() => expect(decision()).toHaveAttribute("aria-expanded", "true"));
    expect(lines()).toHaveAttribute("aria-expanded", "false");

    // Again, then a digit typed starts an entry: its field shows, in the open « Décision ».
    fireEvent.click(lines());
    await waitFor(() => expect(decision()).toHaveAttribute("aria-expanded", "false"));
    fireEvent.keyDown(document.body, { key: "4" });
    const field = await screen.findByRole("textbox", { name: /Quantité/ });
    await waitFor(() => expect(decision()).toHaveAttribute("aria-expanded", "true"));
    expect(field).toBeVisible();
  });
});

// Round 3 of the lot's review: with nothing to decide, « Décision » opened and covered a third of the plan for one
// sentence (« Choisissez une ligne à revoir. »).
describe("TakeoffTargetedReview, « Décision » with or without a line", () => {
  it("folds « Décision » to its named heading while there is no line to decide", async () => {
    job("B", ITEMS.map((line) => ({ ...line, rule_results: [], confidence: 0.99 })));
    stubFetch({ ...CONTEXT, unlinked_item_ids: [], posts: [] });
    review();
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    await waitFor(() => expect(screen.queryAllByRole("option")).toHaveLength(0));
    const decision = screen.getByRole("button", { name: "Décision" });
    expect(decision).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "Lignes à revoir" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Couverture" })).toHaveAttribute("aria-expanded", "false");
    // The sentence is reachable by opening it.
    fireEvent.click(decision);
    expect(screen.getByText("Choisissez une ligne à revoir.")).toBeVisible();
  });

  it("opens « Décision » with the line chosen, and keeps the member's fold as the line changes", async () => {
    stubFetch(CONTEXT);
    review();
    const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
    await within(list).findByText("Réseau fictif A");
    const decision = screen.getByRole("button", { name: "Décision" });
    await waitFor(() => expect(decision).toHaveAttribute("aria-expanded", "true"));
    fireEvent.click(decision);
    expect(decision).toHaveAttribute("aria-expanded", "false");
    act(() => list.focus());
    fireEvent.keyDown(list, { key: "ArrowDown" });
    expect(within(list).getByRole("option", { selected: true })).toHaveTextContent("Réseau fictif B");
    expect(decision).toHaveAttribute("aria-expanded", "false");
  });
});

describe("TakeoffTargetedReview, why the send waits", () => {
  // What hides a neutral note in « Plan seul » is the frame's stylesheet: its notice rules are in the page.
  let removeRules: () => void = () => undefined;
  beforeEach(() => { removeRules = applyWorkspaceRules(["root", "notice", "note"]); });
  afterEach(() => removeRules());

  it("keeps the reason of a disabled send in « Plan seul », as a warning", async () => {
    job("C");
    stubFetch(CONTEXT, stillReading);
    review(false);
    await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    const send = screen.getByRole("button", { name: "Envoyer au tableau de chiffrage" });
    expect(send).toBeDisabled();
    expect(sendNote()).toHaveTextContent("Ce métré est accessible en lecture seule.");
    fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
    expect(screen.getByRole("button", { name: "Afficher l’interface" })).toBeInTheDocument();
    // It warns: « Plan seul » keeps it beside the disabled send.
    expect(send).toBeVisible();
    expect(sendNote()).toBeVisible();
  });

  it("drops a failed DPGF check when the same review is reused without a destination", async () => {
    job("C", ITEMS.map(line => ({ ...line, rule_results: [], confidence: 0.99 })));
    vi.mocked(fetchTakeoffDpgfSummary).mockRejectedValueOnce(new Error("indisponible"));
    stubFetch(CONTEXT);
    const { rerender } = review();
    await screen.findByText(/Rapprochement DPGF indisponible/);
    expect(sendNote()).toHaveTextContent("Rapprochement DPGF indisponible");
    const send = () => screen.getByRole("button", { name: "Envoyer au tableau de chiffrage" });
    expect(send()).toBeDisabled();
    rerender(<TakeoffTargetedReview jobId={JOB_ID} projectId={PROJECT_ID} versionId={null} canEdit />);
    expect(screen.queryByText(/Rapprochement DPGF indisponible/)).toBeNull();
    expect(send()).toBeEnabled();
    expect(send()).not.toHaveAttribute("aria-describedby");
    expect(fetchTakeoffDpgfSummary).toHaveBeenCalledOnce();
  });

  it("does not unlock sending when a cancelled summary finishes after a version change", async () => {
    job("C", ITEMS.map(line => ({ ...line, rule_results: [], confidence: 0.99 })));
    stubFetch(CONTEXT);
    let release = () => {};
    vi.mocked(fetchTakeoffDpgfSummary).mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({
        projection: "summary", job_id: JOB_ID, version_id: VERSION_ID, view: "all",
        summary: { reliable_matches: 1, total_lines: 1, to_confirm: 0, significant_gaps: 0,
          forced_manual: 0, lines_without_proof: 0, unused_takeoff_items: 0 },
      });
    })).mockImplementationOnce(() => new Promise(() => undefined));
    const { rerender } = review();
    await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    rerender(<TakeoffTargetedReview jobId={JOB_ID} projectId={PROJECT_ID}
      versionId="55555555-5555-4555-8555-555555555555" canEdit />);
    await waitFor(() => expect(fetchTakeoffDpgfSummary).toHaveBeenCalledTimes(2));
    await act(async () => release());
    expect(sendNote()).toHaveTextContent("Chargement du rapprochement DPGF…");
    expect(screen.getByRole("button", { name: "Envoyer au tableau de chiffrage" })).toBeDisabled();
  });

  // Round 2 of the lot's review: passing states (loading, saving) flashed as warnings in « Plan seul ».
  it("says a passing state as a neutral note, which leaves in « Plan seul », the same note warning once it blocks", async () => {
    job("C", ITEMS.map((line) => ({ ...line, rule_results: [], confidence: 0.99 })));
    let fail: (error: unknown) => void = () => undefined;
    vi.mocked(fetchTakeoffDpgfSummary).mockImplementation(() => new Promise((_resolve, reject) => { fail = reject; }) as never);
    // No point of coverage: a warning beside it would keep the note.
    stubFetch({ ...CONTEXT, unlinked_item_ids: [], posts: [] }, stillReading);
    review();
    await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    await waitFor(() => expect(sendNote()).toHaveTextContent("Chargement du rapprochement DPGF…"));
    const note = sendNote();
    expect(note).toBeVisible();
    // A passing state does not warn: « Plan seul » takes it away with the interface.
    fireEvent.click(screen.getByRole("button", { name: "Plan seul" }));
    expect(note).not.toBeVisible();

    // The reconciliation unreadable: the member reloads before sending, a blocker of theirs.
    await act(async () => fail(new Error("indisponible")));
    await waitFor(() => expect(note).toHaveTextContent("Rapprochement DPGF indisponible : rechargez la revue avant l’application."));
    expect(sendNote()).toBe(note);
    // Now it warns: « Plan seul » still on, it shows.
    expect(note).toBeVisible();
  });
});

describe("TakeoffTargetedReview in the vector reading's frame (level C)", () => {
  it("keeps a quantity being typed, and its panel, when Escape is pressed on « Enregistrer »", async () => {
    job("C");
    stubFetch(CONTEXT);
    review();
    const frame = await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    const list = within(frame).getByRole("listbox", { name: "Lignes à trancher" });
    await within(list).findByText("Réseau fictif A");
    fireEvent.keyDown(list, { key: "7" });
    const field = await screen.findByRole("textbox", { name: /Quantité/ });
    await waitFor(() => expect(field).toHaveValue("7"));
    const save = screen.getByRole("button", { name: /^Enregistrer/ });
    fireEvent.keyDown(save, { key: "Escape" });
    expect(field).toHaveValue("7");
    expect(screen.getByRole("button", { name: "Décision" })).toHaveAttribute("aria-expanded", "true");
  });

  it("scrolls the line the address names into view once the reading's frame shows the list", async () => {
    job("C");
    stubFetch(CONTEXT);
    window.history.replaceState(null, "", `/?line=${ids[2]}`);
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this); };
    review();
    const frame = await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    await within(within(frame).getByRole("listbox", { name: "Lignes à trancher" })).findByText("Réseau fictif C");
    await waitFor(() => expect(scrolled.map((element) => element.id)).toContain(`targeted-line-${ids[2]}`));
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("offers the rules' recompute once, the same through the loading frame and the reading's", async () => {
    job("C", ITEMS.map((line) => ({ ...line, rules_stale: true })));
    const recompute = vi.fn(() => new Promise<Response>(() => undefined));
    stubFetch(CONTEXT, async (url) => (url.endsWith("/rules/recompute") ? recompute() : stillReading()));
    review();
    fireEvent.click(await screen.findByRole("button", { name: "Recalculer les règles" }));
    await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    expect(screen.getAllByRole("button", { name: "Recalculer les règles" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Recalculer les règles" })).toBeDisabled();
    expect(screen.getByText("Recalcul en cours…")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Recalculer les règles" }));
    expect(recompute).toHaveBeenCalledTimes(1);
  });

  it("decides no line while the questions hide them, and answers the keys again once they are folded or gone", async () => {
    const sheet = "77777771-7777-4777-8777-777777777777", pen = "c:#c000c0|w:0.5|d:";
    const asked = { can_answer: true, sheets: [{ id: sheet, file: "plan-fictif.pdf", page: 1, sorted: true }], answered: [], aside: [], left_out: 0, waiting: 0,
      questions: [{ id: `${sheet}|${pen}`, pen: { colors: ["#c000c0"], width: 0.5, dash: null, layer: null }, targets: [{ page: sheet, groups: [pen] }],
        evidence: [], choices: ["EF", "ECS", "EU"], shared: false }] };
    let questions = asked, listed: Promise<void> | null = null;
    job("C");
    stubFetch(CONTEXT, async (url) => {
      if (!url.endsWith("/questions")) return new Response(null, { status: 404 });
      await listed;
      return new Response(JSON.stringify({ ok: true, data: questions }), { status: 200 });
    });
    window.history.replaceState(null, "", "/?questions=1");
    const arrive = () => render(<SWRConfig value={{ provider: () => new Map() }}>
      <TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId={PROJECT_ID} />
    </SWRConfig>);
    const first = arrive();
    await screen.findByRole("button", { name: "EU — Eaux usées" });
    for (const key of ["e", "v", "q", "7", "ArrowDown", "Enter"]) fireEvent.keyDown(document.body, { key });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Revenir aux lignes" }));
    // Folded, they are counted in the strip, beside the lines.
    expect(screen.getByRole("button", { name: "1 réseau à nommer" })).toHaveTextContent("1 réseau à nommer");
    fireEvent.keyDown(document.body, { key: "e" });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    // The address asks for questions that are gone: the lines show, with their keys, before the list has said so.
    first.unmount();
    questions = { ...asked, questions: [] };
    let list = () => undefined as void;
    listed = new Promise((resolve) => { list = resolve; });
    arrive();
    const frame = await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    await within(within(frame).getByRole("listbox", { name: "Lignes à trancher" })).findByText("Réseau fictif A");
    expect(screen.queryByRole("button", { name: /à nommer$/ })).toBeNull();
    fireEvent.keyDown(document.body, { key: "e" });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    await act(async () => list());
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
