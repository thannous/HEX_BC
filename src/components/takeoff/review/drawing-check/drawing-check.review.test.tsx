import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Contrôle du dessin » in the targeted review, on invented plans, the server replaced. Ways it fails: a company that does not have it
// pays for its code or a request; a doubt opens another line than its own, lights other strokes, or saves something by itself; a line that
// was decided since gives its place to another one, which the next key decides; a wrong doubt cannot be answered; the plan stays pale with
// no way back; once the line is decided, the member is taken to another sheet while doubts of this one wait.

const { getDocument, toast } = vi.hoisted(() => ({ getDocument: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" }, tenantId: "tenant" }) }));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false, value: null }) }));
vi.mock("@/components/takeoff/useTakeoffRequestActivity", () => ({ useTakeoffRequestActivity: () => ({ data: undefined }) }));
const client = vi.hoisted(() => ({ fetchTakeoffReview: vi.fn(), fetchTakeoffDpgfSummary: vi.fn(), patchTakeoffItems: vi.fn(), applyTakeoffJob: vi.fn(), isTakeoffApiError: () => false, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS: 1000 }));
vi.mock("@/lib/takeoff/client", () => client);

import { TakeoffTargetedReview } from "@/components/takeoff/review/TakeoffTargetedReview";
import type { DrawingCheckView } from "@/lib/takeoff/sheet-look/check-contracts";
import type { TakeoffJobItem } from "@/lib/takeoff/types";
import { across, check, doubt, found, invented, lineId } from "./drawing-check.test-utils";

const JOB = "11111111-1111-4111-8111-111111111111", PROJECT = "44444444-4444-4444-8444-444444444444", AT = "2026-12-01T10:00:00.000Z";
/** Lines 1 and 2 are only proposed, on the first sheet; 4, there too, and 3, on the second one, are to review, in that order. */
const item = (n: number, sheet: number, more: Partial<TakeoffJobItem> = {}) => ({ id: lineId(n), designation: `Réseau fictif ${n}`, quantity: 5, unit: "ml", confidence: 0.6, evidence: "Tracé lu sur le plan.",
  source_file_name: "Plan fictif.pdf", source_page: sheet, metadata: { vector: { kind: "network" } }, is_excluded: false, exclusion_reason: null, is_verified: false, verified_at: null, verified_by: null,
  created_at: AT, updated_at: AT, rule_results: [], rules_stale: false, rules_evaluated_at: AT, ...more }) as TakeoffJobItem;
const proposed = { is_excluded: true, exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." };
const sheet = [invented(1, [1, 2, 4].map((n) => ({ id: lineId(n), network: "EU", segments: [across(50 * n), across(50 * n + 20)] }))), invented(2, [{ id: lineId(3), network: "EF", segments: [across(100)] }])];
const [frame, twice] = [doubt("not_pipe", { seen: ["cadre"], lines: [{ id: lineId(1), metres: 12.4, strokes: [1] }] }), doubt("repeated", { lines: [{ id: lineId(4), metres: null, strokes: [0, 1] }] })];

let items: TakeoffJobItem[], checks: DrawingCheckView[], width: number, closed: boolean;
const fetched = vi.fn();
beforeEach(() => {
  [items, checks, width, closed] = [[item(1, 1, proposed), item(2, 1, proposed), item(4, 1), item(3, 2)], [check(1, { found: found([frame, twice]) })], 1400, false];
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const slot = this.closest("[data-workspace-slot]"), size = { width: slot ? 0 : width, height: slot ? 0 : 700 };
    return { left: 0, top: 0, x: 0, y: 0, right: size.width, bottom: size.height, ...size } as DOMRect;
  });
  Element.prototype.scrollIntoView ??= () => undefined;
  getDocument.mockImplementation(() => ({ promise: new Promise(() => undefined), destroy: () => Promise.resolve() }));
  client.fetchTakeoffDpgfSummary.mockResolvedValue({ summary: { total_lines: 0, to_confirm: 0, significant_gaps: 0, lines_without_proof: 0, forced_manual: 0, unused_takeoff_items: 0 } });
  client.patchTakeoffItems.mockImplementation(async (_: string, { items: asked }: { items: Array<{ item_id: string; fields: Partial<TakeoffJobItem> }> }) => ({ succeeded: asked.length, failed: 0,
    results: asked.map(({ item_id, fields }) => ({ item_id, success: true, item: { ...items.find(({ id }) => id === item_id)!, ...fields } })) }));
  vi.stubGlobal("fetch", fetched.mockImplementation(async (url: string) => {
    const data = url.endsWith("/drawing-checks") ? !closed && checks : url.endsWith("/vector-pages") ? { job_id: JOB, source_download_url: null, pages: sheet }
      : url.endsWith("/review-context") ? { version_id: null, unlinked_item_ids: [], posts: [], item_pricing: [] } : null;
    return new Response(JSON.stringify(data ? { ok: true, data } : { ok: false, error: { code: "NOT_FOUND", message: "Introuvable." } }), { status: data ? 200 : 404 });
  }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const show = (Review: typeof TakeoffTargetedReview, { offered = true, canEdit = true, status = "completed" } = {}) => {
  client.fetchTakeoffReview.mockResolvedValue({ job: { id: JOB, status, level: "C", source_file_name: "Plan fictif.pdf", plan_set_id: null, version_number: null }, items: { data: items, pagination: { total: items.length, offset: 0, limit: 200 } } });
  return render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, focusThrottleInterval: 0 }}><Review jobId={JOB} versionId={null} projectId={PROJECT} canEdit={canEdit} drawingCheck={offered} /></SWRConfig>);
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const heading = () => screen.findByRole("button", { name: "Contrôle du dessin" });
const asked = () => fetched.mock.calls.filter(([url]) => String(url).endsWith("/drawing-checks")).length;
const lit = () => screen.queryByRole("img", { name: "Traits en doute" });
/** The strokes lit, in thousandths of the sheet. */
const strokes = () => lit()!.querySelector("path")!.getAttribute("d")!.match(/[\d.]+/g)!.map((value) => Math.round(Number(value) / 100));
const decision = () => within(document.querySelector<HTMLElement>('[data-workspace-panel="poste"]')!);
const plan = () => (screen.getByRole("combobox", { name: "Page lue" }) as HTMLSelectElement).selectedIndex + 1;
const chosen = () => screen.getAllByRole("option", { hidden: true, selected: true }).find((option) => option.closest("[role=listbox]"));
/** `from`: what leads to its sheet when the review starts on another one. */
async function open(nth: number, from?: string) {
  show(TakeoffTargetedReview);
  fireEvent.click(await heading());
  if (from) fireEvent.click(await screen.findByRole("button", { name: from }));
  const doubts = await screen.findByRole("list", { name: "Doutes" });
  fireEvent.click(within(doubts).getAllByRole("button", { name: "Ouvrir la ligne" })[nth]);
  await waitFor(() => expect(lit()).not.toBeNull());
}

describe("where the check is not offered", () => {
  it("draws nothing, asks nothing, and does not load its code", async () => {
    vi.resetModules();
    const code = vi.fn(() => ({ DrawingCheckPanel: () => <p>Contrôle chargé</p> }));
    vi.doMock("./DrawingCheckPanel", code);
    try {
      const { TakeoffTargetedReview: Review } = await import("@/components/takeoff/review/TakeoffTargetedReview");
      for (const away of [{ offered: false }, { canEdit: false }, { status: "applied" }]) {
        show(Review, away);
        await screen.findByLabelText("Géométrie mesurée");
        expect(screen.queryByText("Contrôle du dessin")).toBeNull();
        expect(asked()).toBe(0);
        expect(code).not.toHaveBeenCalled();
        cleanup();
      }
      show(Review);
      expect(await screen.findByText("Contrôle chargé")).toBeInTheDocument();
    } finally {
      vi.doUnmock("./DrawingCheckPanel");
      vi.resetModules();
    }
  });
});

it("leaves the review as it was once the company is closed", async () => {
  show(TakeoffTargetedReview);
  fireEvent.click(await heading());
  await screen.findByRole("list", { name: "Doutes" });
  expect(button("Lignes à revoir")).toHaveAttribute("aria-expanded", "false");
  closed = true;
  fireEvent.focus(window);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Contrôle du dessin" })).toBeNull());
  expect(button("Lignes à revoir")).toHaveAttribute("aria-expanded", "true");
});

describe("a doubt of the drawing", () => {
  it("waits folded, with its count, and folds the lines to be read once it is open", async () => {
    show(TakeoffTargetedReview);
    await waitFor(async () => expect(await heading()).toHaveAccessibleDescription("2 à voir"));
    expect(await heading()).toHaveAttribute("aria-expanded", "false");
    expect(button("Lignes à revoir")).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(await heading());
    expect(button("Lignes à revoir")).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(await heading());
    expect(button("Lignes à revoir")).toHaveAttribute("aria-expanded", "true");
  });

  it("opens its line, though only proposed, lights its strokes alone, and saves nothing", async () => {
    await open(0);
    expect(chosen()).toHaveTextContent("Réseau fictif 1");
    expect(chosen()).toHaveTextContent("Contrôle du dessin");
    expect(decision().getByText("Contrôle du dessin")).toBeVisible();
    expect(button("Décision")).toHaveAttribute("aria-expanded", "true");
    expect(button(/^Inclure/)).toBeEnabled();
    expect(strokes()).toEqual([100, 140, 900, 140]);
    expect(screen.getByLabelText("Géométrie mesurée")).toHaveClass("invisible");
    expect(screen.getByText("Seuls les traits en doute sont montrés.")).toBeVisible();
    expect(client.patchTakeoffItems).not.toHaveBeenCalled();
    fireEvent.click(button("Revoir tous les tracés"));
    expect(lit()).toBeNull();
    expect(screen.getByLabelText("Géométrie mesurée")).not.toHaveClass("invisible");
    // The line stays the one to decide.
    expect(chosen()).toHaveTextContent("Réseau fictif 1");
  });

  it("on a tablet, stands beside the headings and gives the plan back, with the way back over it", async () => {
    width = 800;
    await open(0);
    expect((await heading()).closest("[data-workspace-slot]")).toBe(button("Décision").closest("[data-workspace-slot]"));
    for (const name of ["Contrôle du dessin", "Lignes à revoir", "Décision"]) expect(button(name)).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText(/^12,4\sm sur les 20\sm mesurés de la ligne EU ressemblent à des cadres d’étiquettes\.$/, { selector: "span" })).toBeVisible();
    fireEvent.click(button("Revoir tous les tracés"));
    expect(lit()).toBeNull();
    // Beside an open « Décision », its heading would take the height of the buttons.
    fireEvent.click(button("Décision"));
    expect(screen.queryByRole("button", { name: "Contrôle du dessin" })).toBeNull();
    fireEvent.click(button("Décision"));
    expect(await heading()).toBeVisible();
  });

  it("keeps its line when another one is saved meanwhile", async () => {
    await open(1);
    const saved = Promise.withResolvers<void>(), save = client.patchTakeoffItems.getMockImplementation()!;
    client.patchTakeoffItems.mockImplementationOnce(async (...asked) => { await saved.promise; return save(...asked); });
    fireEvent.click(button(/^Accepter/));
    fireEvent.click(within(screen.getByRole("list", { name: "Doutes" })).getAllByRole("button", { name: "Ouvrir la ligne" })[0]);
    expect(chosen()).toHaveTextContent("Réseau fictif 1");
    await act(async () => saved.resolve());
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(chosen()).toHaveTextContent("Réseau fictif 1");
    expect(lit()).not.toBeNull();
  });

  it("whose line was decided since says so, and opens no other", async () => {
    items = items.map((one) => (one.id === lineId(1) ? { ...one, exclusion_reason: "Hors lot." } : one));
    show(TakeoffTargetedReview);
    fireEvent.click(await heading());
    const before = chosen()!.textContent;
    fireEvent.click(within(await screen.findByRole("list", { name: "Doutes" })).getAllByRole("button", { name: "Ouvrir la ligne" })[0]);
    expect(toast.info).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Cette ligne a été décidée depuis." }));
    expect(chosen()!.textContent).toBe(before);
    expect(lit()).toBeNull();
  });

  it("is answered on a line accepted before the check, by accepting it again", async () => {
    items = items.map((one) => (one.id === lineId(4) ? { ...one, is_verified: true, verified_at: AT } : one));
    await open(1, "Page 1 : 2 doutes");
    expect(plan()).toBe(1);
    expect(decision().getByText("Incertaine")).toBeVisible();
    fireEvent.click(button(/^Accepter/));
    await waitFor(() => expect(client.patchTakeoffItems).toHaveBeenCalledOnce());
    expect(client.patchTakeoffItems.mock.calls[0][1].items).toEqual([expect.objectContaining({ item_id: lineId(4), fields: { is_verified: true } })]);
    await waitFor(() => expect(lit()).toBeNull());
    expect(chosen()).not.toHaveTextContent("Réseau fictif 4");
  });

  it("gives the plan back to « Réseaux à nommer », and its panel folds on Escape", async () => {
    await open(0);
    fireEvent.keyDown(screen.getByRole("list", { name: "Doutes" }), { key: "Escape" });
    expect(await heading()).toHaveAttribute("aria-expanded", "false");
    expect(lit()).not.toBeNull();
    await act(async () => { fireEvent.click(button("Réseaux à nommer")); });
    expect(lit()).toBeNull();
  });

  it("goes with the decision of its line, and the next line is one of its sheet", async () => {
    await open(0);
    checks = [check(1, { found: found([twice], { changed: 1 }) })];
    const before = asked();
    fireEvent.click(button(/^Exclure/));
    const reason = within(await screen.findByRole("dialog"));
    fireEvent.change(reason.getByRole("textbox"), { target: { value: "Cadres d’étiquettes" } });
    fireEvent.click(reason.getByRole("button", { name: /^Exclure/ }));
    await waitFor(() => expect(client.patchTakeoffItems).toHaveBeenCalledOnce());
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Doutes" })).getAllByRole("listitem")).toHaveLength(1));
    expect(asked()).toBe(before + 1);
    expect(lit()).toBeNull();
    expect(chosen()).toHaveTextContent("Réseau fictif 4");
    expect(plan()).toBe(1);
  });

  it("goes out when the sheet turns", async () => {
    await open(1);
    expect(strokes()).toEqual([100, 400, 900, 400, 100, 440, 900, 440]);
    await act(async () => { fireEvent.click(button("Page suivante")); });
    expect(plan()).toBe(2);
    expect(lit()).toBeNull();
    // Never checked, this sheet says so.
    expect(await screen.findByRole("button", { name: "Voir le prix" })).toBeVisible();
    await act(async () => { fireEvent.click(button("Page précédente")); });
    expect(lit()).toBeNull();
  });
});
