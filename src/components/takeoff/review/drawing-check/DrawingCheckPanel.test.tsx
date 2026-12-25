import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useWorkspacePanels } from "@/components/workspace";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { DrawingCheckPreview, DrawingCheckView } from "@/lib/takeoff/sheet-look/check-contracts";
import { SHEET_LOOK_FAILURES, SHEET_LOOK_REFUSALS } from "@/lib/takeoff/sheet-look/contracts";
import { across, check, doubt, found, invented, lineId, sheetId } from "./drawing-check.test-utils";

// The check of a drawing, on invented sheets, the server and the browser's layout replaced. Ways it could mislead or cost: a check paid
// before its price is read, or twice after a lost answer, or again when a colleague has just paid for one; a price beside another check
// than the last one, or kept for another sheet; a doubt left on screen once its line was decided, or when nothing can say so any more; a failure, a part of the sheet that was
// not looked at, or what was found on another sheet kept quiet.

const api = vi.hoisted(() => ({ fetchDrawingChecks: vi.fn(), previewDrawingCheck: vi.fn(), launchDrawingCheck: vi.fn() }));
vi.mock("@/lib/takeoff/sheet-look/check-client", () => api);

import { DrawingCheckPanel } from "./DrawingCheckPanel";

const JOB = "11111111-1111-4111-8111-111111111111", KEY = "99999999-1111-4111-8111-111111111111";
const lines = [1, 2].map((n) => ({ id: lineId(n), network: n === 1 ? "EU" : "EF", segments: [across(100 * n), across(100 * n + 50)] }));
const pages = [invented(1, lines), invented(2, []), { ...invented(3, []), plan_file_id: lineId(7), source_file_name: "Étage fictif.pdf" }];
const price = (more: Partial<DrawingCheckPreview> = {}): DrawingCheckPreview => ({ connectionId: KEY, estimateEuroCents: 45, ceilingEuroCents: 100, lastCheckId: null, ...more });
const refused = (code: keyof typeof SHEET_LOOK_REFUSALS, status = 409) => new TakeoffApiError(SHEET_LOOK_REFUSALS[code], status, null, code);
const LOST = new TakeoffApiError("La réponse n’est pas arrivée. Réessayez : rien ne sera payé deux fois.", 0, null, null);
const UNREAD = new TakeoffApiError("Impossible de suivre le contrôle : vérifiez votre connexion.", 0, null, null);
const listed = (...checks: DrawingCheckView[]) => api.fetchDrawingChecks.mockResolvedValue(checks);

type Props = { sheet: number; items: unknown; itemList: boolean; opened: string | null };
const onOpen = vi.fn(), onDropped = vi.fn(), onTurn = vi.fn();
function Host({ sheet, items, itemList, opened }: Props) {
  const panels = useWorkspacePanels(["check"], { check: true });
  return <DrawingCheckPanel jobId={JOB} page={pages[sheet - 1]} pages={pages} onTurn={onTurn} items={items} title="Contrôle du dessin" control={panels.control("check")}
    itemList={itemList} isPlanHeld={false} opened={opened} onOpen={onOpen} onDropped={onDropped} />;
}
/** What the review says from now on. */
let put: (next: Partial<Props>) => void;
const show = (first: Partial<Props> = {}) => {
  const swr = { provider: () => new Map(), dedupingInterval: 0, focusThrottleInterval: 0 };
  let props: Props = { sheet: 1, items: 1, itemList: false, opened: null, ...first };
  const drawn = () => <SWRConfig value={swr}><Host {...props} /></SWRConfig>, shown = render(drawn());
  put = (next) => { props = { ...props, ...next }; shown.rerender(drawn()); };
  return shown;
};
const button = (name: string) => screen.findByRole("button", { name });
const press = async (name: string) => userEvent.click(await button(name));
/** The amount is read, then the button pressed. */
const pay = async () => { await button("Contrôler cette feuille"); ahead += 1_000; await press("Contrôler cette feuille"); };
const priced = async (more: Partial<DrawingCheckPreview> = {}, ask = "Voir le prix") => { api.previewDrawingCheck.mockResolvedValueOnce(price(more)); const shown = show(); await press(ask); return shown; };
const panel = () => document.querySelector<HTMLElement>('[data-workspace-panel="check"]')!;
const heading = () => screen.getByRole("button", { name: "Contrôle du dessin" });

/** Time gone by since the page opened, beside the clock's own. */
let ahead = 0;
beforeEach(() => {
  for (const mock of [...Object.values(api), onOpen, onDropped, onTurn]) mock.mockReset();
  listed();
  ahead = 0;
  vi.stubGlobal("IntersectionObserver", class { constructor(readonly tell: (entries: Array<{ intersectionRatio: number }>) => void) {} observe() { this.tell([{ intersectionRatio: 1 }]); } disconnect() { /* nothing to undo */ } });
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + ahead);
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now());
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("the price", () => {
  it("is asked by the member, after who pays is said, with what leaves for Anthropic, and pays for one check at that price", async () => {
    api.launchDrawingCheck.mockResolvedValue({ id: lineId(9) });
    show();
    expect(await screen.findByText("Payant, avec votre clé Claude.")).toBeVisible();
    expect(screen.getByText(/^Claude signale les tracés sans diamètre qui semblent faux/)).toHaveTextContent("Il ne change aucune quantité.");
    expect(api.previewDrawingCheck).not.toHaveBeenCalled();
    const server = Promise.withResolvers<DrawingCheckPreview>();
    api.previewDrawingCheck.mockReturnValueOnce(server.promise);
    await press("Voir le prix");
    // There before the amount, which then moves nothing.
    expect(screen.getByText(/^Le contrôle se paie avec/)).toHaveTextContent("Le contrôle se paie avec votre clé Claude. La demande envoie à Anthropic, qui édite Claude, l’image de la feuille entière, cartouche compris, avec le réseau et la longueur des tracés. Anthropic les conserve 30 jours aux États-Unis, plus longtemps en cas de signalement.");
    expect(screen.queryByText("Payant, avec votre clé Claude.")).toBeNull();
    expect(await button("Calcul du prix…")).toHaveAttribute("aria-disabled", "true");
    await act(async () => server.resolve(price()));
    expect(screen.getByText("Environ 0,45 €, 1,00 € au plus.")).toHaveFocus();
    expect(api.previewDrawingCheck).toHaveBeenCalledExactlyOnceWith(JOB, sheetId(1));
    await pay();
    expect(api.launchDrawingCheck).toHaveBeenCalledExactlyOnceWith(JOB, { vectorPageId: sheetId(1), intentKey: expect.any(String), expectedConnectionId: KEY, ceilingEuroCents: 100, lastCheckId: null });
    expect(await screen.findByText(/^Claude regarde la feuille…/)).toHaveFocus();
    expect(within(panel()).queryByRole("button", { name: /prix|Contrôler/ })).toBeNull();
    expect(heading()).toHaveAccessibleDescription("en cours");
  });

  it("pays nothing when it is pressed before it could be read, and counts from there", async () => {
    await priced();
    const launch = await button("Contrôler cette feuille");
    for (const wait of [0, 300, 300]) { ahead += wait; await userEvent.click(launch); }
    expect(api.launchDrawingCheck).not.toHaveBeenCalled();
    api.launchDrawingCheck.mockResolvedValue({ id: lineId(9) });
    ahead += 300;
    await userEvent.click(launch);
    expect(api.launchDrawingCheck).toHaveBeenCalledOnce();
  });

  it("starts being read again once the panel was folded", async () => {
    await priced();
    await button("Contrôler cette feuille");
    ahead += 1_000;
    await userEvent.dblClick(heading());
    await press("Contrôler cette feuille");
    expect(api.launchDrawingCheck).not.toHaveBeenCalled();
  });

  it.each([
    ["is read again once the list changed, as what pays may have come under a finger aimed at another button", 0, 0],
    ["stays read when the list comes back the same", 1, 1],
  ])("%s", async (_, doubts, launches) => {
    const now = (length: number) => listed(check(1, { found: found(Array.from({ length }, () => doubt("repeated"))) }), check(2));
    now(1);
    api.launchDrawingCheck.mockResolvedValue({ id: lineId(9) });
    await priced({ lastCheckId: check(1).id }, "Contrôler de nouveau");
    await button("Contrôler cette feuille");
    ahead += 1_000;
    now(doubts);
    put({ items: 2 });
    await waitFor(() => expect(api.fetchDrawingChecks).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryAllByRole("listitem")).toHaveLength(doubts));
    await press("Contrôler cette feuille");
    expect(api.launchDrawingCheck).toHaveBeenCalledTimes(launches);
  });

  it("ends when the sheet turns, even if it comes after", async () => {
    await priced();
    await button("Contrôler cette feuille");
    put({ sheet: 2 });
    expect(await button("Voir le prix")).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    put({ sheet: 1 });
    const server = Promise.withResolvers<DrawingCheckPreview>();
    api.previewDrawingCheck.mockReturnValueOnce(server.promise);
    await press("Voir le prix");
    put({ sheet: 2 });
    await act(async () => server.resolve(price()));
    for (const sheet of [2, 1]) { put({ sheet }); expect(await button("Voir le prix")).toBeEnabled(); expect(screen.queryByText(/au plus/)).toBeNull(); }
  });

  it("sends to the key without one, and asks again after", async () => {
    await priced({ connectionId: null });
    expect(await screen.findByRole("link", { name: /^Mon profil/ })).toHaveAttribute("href", "/dashboard/profile#section-cle-api-claude");
    expect(screen.queryByText(/au plus/)).toBeNull();
    api.previewDrawingCheck.mockResolvedValueOnce(price());
    await press("Actualiser");
    expect(await button("Contrôler cette feuille")).toBeVisible();
  });

  it("says a refusal once, in the server's words, and brings it into view", async () => {
    api.previewDrawingCheck.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PLAN_UNKNOWN", 404));
    show();
    const brought: Array<string | null> = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) { brought.push(this.textContent); });
    await press("Voir le prix");
    // Beside doubts, it comes at the end of what scrolls.
    await waitFor(() => expect(brought.at(-1)).toContain(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PLAN_UNKNOWN));
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PLAN_UNKNOWN);
    expect(screen.getAllByText(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PLAN_UNKNOWN)).toHaveLength(1);
    // A sheet that has no price does not close the panel.
    expect(await button("Voir le prix")).toBeEnabled();
  });

  it.each<[knew: string, before: DrawingCheckView[], ask: string]>([
    ["none", [], "Voir le prix"],
    ["one before it", [check(1, { id: lineId(8) })], "Contrôler de nouveau"],
    ["one before it, and one that failed", [check(1, { id: lineId(7), state: "failed", failure: "BUSY", lastCheckId: lineId(8) })], "Contrôler de nouveau"],
    ["the same one, as lost", [check(1, { state: "failed", failure: "LOST", found: null })], "Voir le prix"],
  ])("is not given for a check this screen does not show: it is read instead, when it knew %s", async (_, before, ask) => {
    listed(...before);
    show();
    await button(ask);
    listed(check(1, { found: found([doubt("repeated")]) }));
    api.previewDrawingCheck.mockResolvedValue(price({ lastCheckId: check(1).id }));
    await press(ask);
    expect(await screen.findByRole("heading", { name: "En double ?" })).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    // Shown, it may be paid for once more.
    await press("Contrôler de nouveau");
    expect(await button("Contrôler cette feuille")).toBeVisible();
  });

  it("ends when the answer given up for lost comes after all", async () => {
    listed(check(1, { state: "failed", failure: "LOST", found: null }));
    await priced();
    await button("Contrôler cette feuille");
    listed(check(1, { found: found([doubt("repeated")]) }));
    put({ items: 2 });
    expect(await screen.findByRole("heading", { name: "En double ?" })).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    expect(await button("Contrôler de nouveau")).toBeVisible();
  });

  it("warns that ten doubts already wait, unless this check would replace some of them", async () => {
    const many = (length: number) => found(Array.from({ length }, () => doubt("repeated")));
    listed(check(2, { found: many(10) }));
    await priced();
    expect(await screen.findByText(/^Ce métré montre déjà 10 doutes : ceux de cette feuille attendront s’ils sont plus courts\./)).toBeVisible();
    cleanup();
    listed(check(1, { found: many(3) }), check(2, { found: many(7) }));
    await priced({ lastCheckId: check(1).id }, "Contrôler de nouveau");
    expect(await screen.findByText(/^Le contrôle se paie avec/)).toBeVisible();
    expect(screen.queryByText(/montre déjà/)).toBeNull();
  });
});

describe("a launch", () => {
  it("whose answer is lost is sent again with the same intention, another price with another", async () => {
    api.launchDrawingCheck.mockRejectedValueOnce(LOST).mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PRICE_CHANGED")).mockResolvedValueOnce({ id: lineId(9) });
    await priced();
    await pay();
    expect(await screen.findByRole("alert")).toHaveTextContent("rien ne sera payé deux fois");
    expect(screen.getByText(/au plus/)).toBeVisible();
    await pay();
    // Refused, the price no longer holds.
    expect(await screen.findByText(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PRICE_CHANGED)).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    api.previewDrawingCheck.mockResolvedValueOnce(price({ ceilingEuroCents: 120 }));
    await press("Voir le prix");
    await pay();
    const [first, again, other] = api.launchDrawingCheck.mock.calls.map(([, { intentKey }]) => intentKey);
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it("keeps the intention of a lost answer when the panel is laid out anew", async () => {
    api.launchDrawingCheck.mockRejectedValue(LOST);
    for (let turn = 0; turn < 2; turn++) { await priced({ ceilingEuroCents: 170 }); await pay(); await screen.findByRole("alert"); cleanup(); }
    const [first, again] = api.launchDrawingCheck.mock.calls.map(([, { intentKey }]) => intentKey);
    expect(again).toBe(first);
  });

  it.each<[which: string, before: DrawingCheckView, ask: string]>([
    ["another one came since", check(1), "Contrôler de nouveau"],
    ["the one given up for lost came after all", check(1, { id: lineId(8), state: "failed", failure: "LOST", found: null }), "Voir le prix"],
  ])("names the check that was shown, and once refused because %s, shows that one and no price", async (_, before, ask) => {
    listed(before);
    await priced({ lastCheckId: before.lastCheckId }, ask);
    await button("Contrôler cette feuille");
    const reads = api.fetchDrawingChecks.mock.calls.length, newer = check(1, { id: lineId(8), found: found([doubt("repeated")]) });
    api.launchDrawingCheck.mockImplementationOnce(async () => {
      // The server decides: nothing is read before it.
      expect(api.fetchDrawingChecks).toHaveBeenCalledTimes(reads);
      listed(newer);
      throw refused("TAKEOFF_LOOKS_CARD_ARRIVED");
    }).mockResolvedValueOnce({ id: lineId(9) });
    await pay();
    expect(api.launchDrawingCheck).toHaveBeenCalledExactlyOnceWith(JOB, expect.objectContaining({ lastCheckId: before.lastCheckId }));
    expect(await screen.findByRole("heading", { name: "En double ?" })).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // Shown that one, the member may pay for another.
    api.previewDrawingCheck.mockResolvedValueOnce(price({ lastCheckId: newer.id }));
    await press("Contrôler de nouveau");
    await pay();
    expect(api.launchDrawingCheck).toHaveBeenLastCalledWith(JOB, expect.objectContaining({ lastCheckId: newer.id }));
  });

  it("refused because a check came meanwhile is dropped, even when the list cannot say which: asked again, it is another one", async () => {
    api.launchDrawingCheck.mockImplementationOnce(async () => { api.fetchDrawingChecks.mockRejectedValue(UNREAD); throw refused("TAKEOFF_LOOKS_CARD_ARRIVED"); }).mockResolvedValueOnce({ id: lineId(9) });
    await priced();
    await pay();
    expect(await screen.findByText(UNREAD.message)).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
    listed();
    await press("Réessayer");
    api.previewDrawingCheck.mockResolvedValueOnce(price());
    await press("Voir le prix");
    await pay();
    const [first, second] = api.launchDrawingCheck.mock.calls.map(([, { intentKey }]) => intentKey);
    expect(second).not.toBe(first);
  });

  it("whose answer alone was lost shows the check it started", async () => {
    await priced();
    api.launchDrawingCheck.mockImplementationOnce(async () => { listed(check(1, { state: "preparing", costEuroCents: null, found: null })); throw LOST; });
    await pay();
    expect(await screen.findByText(/^Claude regarde la feuille…/)).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refused because a check came meanwhile shows that check", async () => {
    await priced();
    api.launchDrawingCheck.mockImplementationOnce(async () => { listed(check(1, { found: found([doubt("repeated")]) })); throw refused("TAKEOFF_LOOKS_CARD_ARRIVED"); });
    await pay();
    expect(await screen.findByRole("heading", { name: "En double ?" })).toBeVisible();
    expect(await button("Contrôler de nouveau")).toBeVisible();
    expect(screen.queryByText(/au plus/)).toBeNull();
  });

  it("is followed every fifteen seconds until it ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listed(check(1, { state: "sent", costEuroCents: null, found: found([doubt("other_network", { network: "ECS" })]) }));
    show();
    // What the check before says stays meanwhile.
    expect(await screen.findByRole("heading", { name: "Est-ce le bon réseau ?" })).toBeVisible();
    const before = api.fetchDrawingChecks.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(14_000));
    expect(api.fetchDrawingChecks).toHaveBeenCalledTimes(before);
    listed(check(1, { state: "failed", failure: "INVALID", costEuroCents: 38, found: found([doubt("other_network", { network: "ECS" })]) }));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByText(/facturée \(0,38 €\)\.$/)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Est-ce le bon réseau ?" })).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(api.fetchDrawingChecks).toHaveBeenCalledTimes(before + 1);
  });

  it("that fails is not waited for any more, and leaves the check before it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listed(check(1, { found: found([doubt("repeated")]) }));
    await priced({ lastCheckId: check(1).id }, "Contrôler de nouveau");
    const after = (more: Partial<DrawingCheckView>) => check(1, { id: lineId(9), lastCheckId: check(1).id, found: found([doubt("repeated")]), ...more });
    api.launchDrawingCheck.mockImplementationOnce(async () => { listed(after({ state: "preparing", costEuroCents: null })); return { id: lineId(9) }; });
    await button("Contrôler cette feuille");
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    await press("Contrôler cette feuille");
    expect(await screen.findByText(/^Claude regarde la feuille…/)).toBeVisible();
    listed(after({ state: "failed", failure: "BUSY", costEuroCents: 0 }));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(screen.getByText(SHEET_LOOK_FAILURES.BUSY)).toBeVisible();
    expect(screen.queryByText(/^Claude regarde la feuille…/)).toBeNull();
    expect(screen.getByRole("heading", { name: "En double ?" })).toBeVisible();
    expect(await button("Contrôler de nouveau")).toBeVisible();
  });

  it("is followed from another sheet, which says where it stands, then what it found, and leads there", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    listed(check(1, { state: "sent", costEuroCents: null, found: null }));
    show({ sheet: 2 });
    expect(await button("Page 1 : en cours")).toBeVisible();
    expect(heading()).toHaveAccessibleDescription("en cours");
    listed(check(1, { found: found([doubt("repeated"), doubt("not_pipe")]) }), check(2), check(3, { found: found([doubt("repeated")]) }));
    await act(() => vi.advanceTimersByTimeAsync(16_000));
    expect(heading()).toHaveAccessibleDescription("3 à voir");
    expect(within(screen.getByRole("group", { name: "Autres feuilles" })).getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Page 1 : 2 doutes", "Étage fictif.pdf · Page 3 : 1 doute"]);
    fireEvent.click(await button("Page 1 : 2 doutes"));
    expect(onTurn).toHaveBeenCalledExactlyOnceWith(sheetId(1));
    expect(panel()).toHaveFocus();
  });
});

describe("a finished check", () => {
  const three = check(1, { found: found([doubt("not_pipe", { seen: ["légende"], lines: [1, 2].map((n) => ({ id: lineId(n), metres: 1.2, strokes: [n - 1] })) }), doubt("repeated")], { changed: 1, lengths: { shown: 80, asked: 30, unsure: 1 } }) });

  it("lists its doubts, what it left out and what was seen, and opens a line on its strokes alone", async () => {
    listed(three);
    show();
    const doubts = within(await screen.findByRole("list", { name: "Doutes" })).getAllByRole("listitem");
    expect(doubts.map((one) => within(one).getByRole("heading").textContent)).toEqual(["Est-ce du tuyau ?", "En double ?"]);
    expect(heading()).toHaveAccessibleDescription("2 à voir");
    expect(panel()).toHaveTextContent("1 doute n’est plus affiché : des lignes ont changé ou ont été acceptées depuis.");
    expect(panel()).toHaveTextContent("Claude a contrôlé 30 m sans diamètre, sur les 80 m d’eau et de gaz qu’il a vus. Le reste n’est pas contrôlé. Sans avis sûr : 1 m. Payé 0,42 €.");
    expect(screen.getByText(/^Doute juste/)).toHaveTextContent("Doute faux : incluez puis acceptez chacune de ses lignes, il disparaît.");
    // What pays again comes after what was paid for, in the part that scrolls.
    expect(screen.getByText(/^Claude a contrôlé/).compareDocumentPosition(await button("Contrôler de nouveau"))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect((await button("Contrôler de nouveau")).closest("[class*=panelFooter]")).toBeNull();
    expect(panel().textContent).not.toMatch(/poste retenu|rien à signaler|compté/i);
    await userEvent.click(within(doubts[0]).getByRole("button", { name: /^Ouvrir la ligne EF, 1,2\sm$/ }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith({ key: expect.any(String), line: lineId(2), said: "1,2\u00a0m sur les 20\u00a0m mesurés de la ligne EF semble faire partie de la légende.", at: expect.any(Array) });
    expect(onOpen.mock.calls[0][0].at.map(Math.round)).toEqual([10_000, 20_000, 90_000, 20_000, 10_000, 50_000, 90_000, 50_000]);
  });

  it("says that a line changes no price where the affaire is priced by its list", async () => {
    listed(three);
    show({ itemList: true });
    expect(await screen.findByText("Corriger cette ligne ne change pas le prix du poste retenu.")).toBeVisible();
  });

  it("counts nothing when there are too many, and says once folded that it was done", async () => {
    listed(check(1, { found: found([], { tooMany: true, others: { count: 7, metres: 52.3 } }) }));
    show();
    expect(await screen.findByText(/^Trop de doutes pour les lister/)).toBeVisible();
    expect(heading()).toHaveAccessibleDescription("à voir");
    cleanup();
    listed(check(1));
    show();
    await waitFor(() => expect(heading()).toHaveAccessibleDescription("fait"));
    expect(screen.queryByText(/^Doute juste/)).toBeNull();
  });

  it("is read again once a line was saved, and puts out the doubt it settled", async () => {
    listed(three);
    show();
    await userEvent.click((await screen.findAllByRole("button", { name: "Ouvrir la ligne" }))[0]);
    put({ opened: onOpen.mock.calls[0][0].key });
    expect(screen.getAllByRole("listitem")[1]).toHaveAttribute("aria-current", "true");
    expect(onDropped).not.toHaveBeenCalled();
    listed(check(1, { found: found([], { changed: 2 }) }));
    put({ items: 2 });
    await waitFor(() => expect(onDropped).toHaveBeenCalled());
    expect(screen.queryByRole("list", { name: "Doutes" })).toBeNull();
  });

  it("does not leave the old list when it cannot be read again", async () => {
    listed(three);
    show();
    await screen.findByRole("list", { name: "Doutes" });
    api.fetchDrawingChecks.mockRejectedValue(UNREAD);
    put({ items: 2 });
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de suivre le contrôle : vérifiez votre connexion.");
    expect(screen.queryByRole("list", { name: "Doutes" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Contrôler de nouveau" })).toBeNull();
    listed(three);
    await press("Réessayer");
    expect(await screen.findByRole("list", { name: "Doutes" })).toBeVisible();
  });
});

it("is gone once the server says the company has it no more, and asks no further", async () => {
  api.fetchDrawingChecks.mockRejectedValue(refused("TAKEOFF_LOOKS_DISABLED", 404));
  const { container } = show();
  await waitFor(() => expect(container).toBeEmptyDOMElement());
  put({ items: 2 });
  fireEvent.focus(window);
  await act(async () => undefined);
  expect(api.fetchDrawingChecks).toHaveBeenCalledOnce();
});
