import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { SHEET_LOOK_FAILURES, SHEET_LOOK_REFUSALS, type SheetCardPreview, type SheetLookView } from "@/lib/takeoff/sheet-look/contracts";

// The card of a sheet, on invented plans, the server and the browser's layout replaced. Ways it could mislead or cost: a card paid
// before its price is read, or twice after a lost answer, or once more beside another card than the last one, another price than the one
// confirmed, a failure or a card under way kept quiet.

const api = vi.hoisted(() => ({ fetchSheetLooks: vi.fn(), previewSheetCards: vi.fn(), launchSheetCard: vi.fn() }));
vi.mock("@/lib/takeoff/sheet-look/client", () => api);
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));

import { SheetCardOffer } from "./SheetCardOffer";

const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const PROJECT = id(90), KEY = id(91);
const plan = (n: number) => takeoffPreparationSourceSchema.parse({ document_id: id(n), document_name: `Niveau ${n}.pdf`, kind: "plan", revision: "A", source_version: "v", pages: [], active: true, confirmed: true, page_count: 1 });
const look = (n: number, more: Partial<SheetLookView> = {}): SheetLookView => ({ id: id(50 + n), planFileId: id(n), page: 1, state: "sent", failure: null, named: null, held: null, costEuroCents: null, finishedAt: null, ...more });
const done = (more: Partial<SheetLookView> = {}) => ({ state: "done" as const, named: 3, held: 0, costEuroCents: 31, finishedAt: "2026-01-05T08:00:00.000Z", ...more });
const failed = (failure: SheetLookView["failure"], costEuroCents: number | null = 0) => ({ state: "failed" as const, failure, costEuroCents, finishedAt: "2026-01-05T08:00:00.000Z" });
type Ready = Extract<SheetCardPreview["sheets"][number], { status: "ready" }>;
const price = (n: number, more: Partial<Ready> = {}): Ready => ({ planFileId: id(n), page: 1, status: "ready", pens: 9, leftOut: 0, estimateEuroCents: 34, ceilingEuroCents: 90, lastCardId: null, ...more });
const priced = (sheets: SheetCardPreview["sheets"], connectionId: string | null = KEY) => api.previewSheetCards.mockResolvedValueOnce({ connectionId, sheets } satisfies SheetCardPreview);
const refused = (code: keyof typeof SHEET_LOOK_REFUSALS, status = 409) => new TakeoffApiError(SHEET_LOOK_REFUSALS[code], status, null, code);
const LOST = new TakeoffApiError("La réponse n’est pas arrivée. Réessayez : rien ne sera payé deux fois.", 0, null, null);
const euros = (text: string) => text.replaceAll(" €", "\u00a0€");

const cache = { provider: () => new Map(), dedupingInterval: 0 };
const show = (count: number, takeoffRunning = false) => {
  const shown = render(<SWRConfig value={cache}>
    <SheetCardOffer projectId={PROJECT} preparation={createEmptyTakeoffPreparation()} sources={Array.from({ length: count }, (_, index) => plan(index + 1))} takeoffRunning={takeoffRunning} /></SWRConfig>);
  /** Another screen takes the place of the panel, as after a launch. */
  return { ...shown, leave: () => shown.rerender(<SWRConfig value={cache}><p>Analyse transmise</p></SWRConfig>) };
};
const line = () => screen.findByRole("button", { name: /^Fiche de l’IA/ });
const press = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));
/** The amount is read, then the button pressed. */
const ask = async (name = "Demander la fiche") => {
  await screen.findByRole("button", { name });
  await pass(1_000);
  await press(name);
};
/** Some time goes by, faked timers or not. */
const pass = async (ms: number) => { if (vi.isFakeTimers()) await act(() => vi.advanceTimersByTimeAsync(ms)); else ahead += ms; };
const box = (n: number) => screen.getByRole("checkbox", { name: `Niveau ${n}` });
const sheet = (n: number) => within(screen.getByRole("list", { name: "Feuilles" })).getAllByRole("listitem")[n - 1];
/** The line opened, some sheets ticked, their price asked. */
async function priceOf(count: number, ...ticked: number[]) {
  const shown = show(count);
  await userEvent.click(await line());
  for (const n of ticked) await userEvent.click(box(n));
  await press("Voir le prix");
  return shown;
}
/** What the server says from now on, the card asked here and what became of it. */
const becomes = (look: SheetLookView) => api.fetchSheetLooks.mockResolvedValue([look]);
const poll = () => act(() => vi.advanceTimersByTimeAsync(5_000));
const intents = () => api.launchSheetCard.mock.calls.map(([, asked]) => asked.intentKey);

/** What the browser says of the amount: on screen as soon as it is there, unless a case scrolls. */
let onScreen: (shown: boolean) => void, visible = true, ahead = 0;
/** How long the busy page took to handle a press. */
let late = 0;
class Observer {
  tell: (entries: Array<{ intersectionRatio: number }>) => void;
  constructor(tell: Observer["tell"]) { this.tell = tell; }
  observe() { onScreen = (shown) => this.tell([{ intersectionRatio: shown ? 1 : 0.2 }]); onScreen(visible); }
  disconnect() { onScreen = () => undefined; }
}

beforeEach(() => {
  for (const mock of [...Object.values(api), toast.error]) mock.mockReset();
  api.fetchSheetLooks.mockResolvedValue([]);
  vi.stubGlobal("IntersectionObserver", Observer);
  [visible, ahead, late] = [true, 0, 0];
  const now = performance.now.bind(performance);
  vi.spyOn(performance, "now").mockImplementation(() => now() + ahead);
  vi.spyOn(Event.prototype, "timeStamp", "get").mockImplementation(() => performance.now() - late);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("SheetCardOffer", () => {
  it("is one closed line that asks for no price", async () => {
    show(2);
    expect(await line()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "Feuilles" })).toBeNull();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(api.previewSheetCards).not.toHaveBeenCalled();
  });

  it("is not there without a sheet to offer, nor once the server says it is closed", async () => {
    const { container, unmount } = show(0);
    expect(container).toBeEmptyDOMElement();
    unmount();
    api.fetchSheetLooks.mockRejectedValue(new TakeoffApiError("Introuvable.", 404, null, null));
    const closed = show(1);
    await waitFor(() => expect(closed.container).toBeEmptyDOMElement());
  });

  it("stays usable when the earlier cards cannot be read", async () => {
    api.fetchSheetLooks.mockRejectedValue(LOST);
    priced([price(1)]);
    await priceOf(2, 1);
    expect(await screen.findByRole("button", { name: "Demander la fiche" })).toBeEnabled();
  });

  it("says who pays and what leaves before any price, then the price, and asks for one card at that price", async () => {
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1, { state: "preparing" }));
    show(2);
    await userEvent.click(await line());
    expect(screen.getByText(/La fiche est payée avec votre clé Claude\.$/)).toBeVisible();
    expect(screen.queryByText(/Anthropic/)).toBeNull();
    expect(screen.getByRole("button", { name: "Voir le prix" })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(box(1));
    expect(screen.getByText(/Anthropic/)).toHaveTextContent("La demande envoie à Anthropic, qui édite Claude, l’image de la feuille entière, cartouche compris, et tous ses textes, même recouverts ou invisibles. Anthropic les conserve 30 jours aux États-Unis, plus longtemps en cas de signalement.");
    await press("Voir le prix");
    expect(api.previewSheetCards).toHaveBeenCalledExactlyOnceWith(PROJECT, [{ planFileId: id(1), page: 1 }]);
    expect(await screen.findByText("Environ 0,34 €, 0,90 € au plus.")).toBeVisible();
    // Beside the button, not twice.
    expect(box(1)).not.toHaveAccessibleDescription();
    expect(screen.getByText(/Anthropic/)).toBeVisible();
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledExactlyOnceWith(PROJECT, { planFileId: id(1), page: 1, intentKey: expect.any(String), expectedConnectionId: KEY, ceilingEuroCents: 90, lastCardId: null });
    expect(sheet(1)).toHaveTextContent("Claude regarde la feuille…");
    expect(within(sheet(1)).queryByRole("checkbox")).toBeNull();
    // Read out where the keyboard is, beside the launch.
    expect(screen.getByRole("status")).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("Comptez quelques minutes : vous pouvez quitter cette page, mais laissez MergeOne ouvert. Un métré lancé avant la fin peut partir sans la fiche.");
  });

  it("asks for no card when « Voir le prix » is pressed again as the price comes", async () => {
    const server = Promise.withResolvers<SheetCardPreview>(), user = userEvent.setup();
    api.previewSheetCards.mockReturnValueOnce(server.promise);
    show(2);
    await user.click(await line());
    await user.click(box(1));
    screen.getByRole("button", { name: "Voir le prix" }).focus();
    await user.keyboard("{Enter>3}");
    expect(await screen.findByRole("button", { name: "Calcul du prix…" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Parfois quelques minutes.")).toBeVisible();
    expect(box(2)).toBeDisabled();
    await act(async () => server.resolve({ connectionId: KEY, sheets: [price(1)] }));
    // Still held, then pressed again.
    await user.keyboard("{Enter>3/}{Enter}");
    const amount = screen.getByText("Environ 0,34 €, 0,90 € au plus.");
    expect(amount).toHaveFocus();
    // And a finger finds it where the button was, on the same line.
    const button = screen.getByRole("button", { name: "Demander la fiche" });
    expect(amount.compareDocumentPosition(button)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(amount.parentElement).toBe(button.parentElement);
    expect(api.previewSheetCards).toHaveBeenCalledOnce();
    expect(api.launchSheetCard).not.toHaveBeenCalled();
  });

  it("counts a press only once the amount was on screen long enough to be read, however many came before", async () => {
    visible = false;
    const reveal = vi.spyOn(Element.prototype, "scrollIntoView");
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1));
    await priceOf(2, 1);
    const amount = await screen.findByText("Environ 0,34 €, 0,90 € au plus.");
    // Out of sight, however long: the press shows it.
    await ask();
    expect(reveal.mock.contexts).toEqual([amount]);
    expect(amount).toHaveFocus();
    act(() => onScreen(true));
    for (const wait of [0, 200, 200]) {
      await pass(wait);
      await press("Demander la fiche");
    }
    expect(api.launchSheetCard).not.toHaveBeenCalled();
    // The presses before do not hold back a member who insists.
    await pass(500);
    await press("Demander la fiche");
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  it("starts the wait at a press made too soon, though the amount was said to be off the screen", async () => {
    // Its room was measured while the assistant covered the bottom of the screen.
    visible = false;
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1));
    await priceOf(2, 1);
    await ask();
    expect(api.launchSheetCard).not.toHaveBeenCalled();
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  it("counts to the press, not to when a busy page handles it", async () => {
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1));
    await priceOf(2, 1);
    late = 900;
    await ask();
    expect(api.launchSheetCard).not.toHaveBeenCalled();
    late = 0;
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  // The places themselves are measured in a browser: here, that what gives them their room is there before the price, and stays.
  it("moves nothing when the price comes: the page, the order of the sheets, nor what is under them", async () => {
    const server = Promise.withResolvers<SheetCardPreview>(), reveal = vi.spyOn(Element.prototype, "scrollIntoView");
    api.previewSheetCards.mockReturnValueOnce(server.promise);
    api.fetchSheetLooks.mockResolvedValue([look(1, done())]);
    show(9);
    await userEvent.click(await line());
    for (const n of [7, 9]) await userEvent.click(box(n));
    const list = screen.getByRole("list", { name: "Feuilles" }), names = () => within(list).getAllByRole("checkbox").map((sheet) => sheet.getAttribute("aria-label"));
    const roomOf = (n: number) => box(n).nextElementSibling!.classList.contains("takeoff-sheet-card-room");
    list.scrollTop = 200;
    expect([7, 9, 8].map(roomOf)).toEqual([true, true, false]);
    await press("Voir le prix");
    expect(list.scrollTop).toBe(0);
    const during = names();
    expect(during.slice(0, 4)).toEqual(["Niveau 7", "Niveau 9", "Niveau 1", "Niveau 2"]);
    // Neither has a price: both are unticked.
    await act(async () => server.resolve({ connectionId: KEY, sheets: [{ planFileId: id(7), page: 1, status: "scanned" }, { planFileId: id(9), page: 1, status: "nothing" }] }));
    expect(names()).toEqual(during);
    expect(box(7)).toHaveAccessibleDescription(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_SCANNED);
    expect([7, 9].map(roomOf)).toEqual([false, false]);
    // The sentence that comes takes the room of the one that goes.
    const gone = screen.getByText(/Anthropic/).parentElement!;
    expect(gone).toHaveClass("invisible");
    expect(screen.getByText(/^Lancez le métré/).parentElement).toBe(gone.parentElement);
    expect(reveal).not.toHaveBeenCalled();
    // The reason read here is not lost in the list when another price is asked.
    await userEvent.click(box(3));
    priced([price(3)]);
    await press("Voir le prix");
    expect(names().slice(0, 4)).toEqual(["Niveau 3", "Niveau 7", "Niveau 9", "Niveau 1"]);
  });

  it("does not hold back a person who read the amount, then scrolled", async () => {
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1));
    await priceOf(2, 1);
    await screen.findByRole("button", { name: "Demander la fiche" });
    await pass(900);
    act(() => onScreen(false));
    await press("Demander la fiche");
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  it("has the new amount read when it changes", async () => {
    priced([price(1), price(2)]);
    api.launchSheetCard.mockResolvedValue(look(2));
    await priceOf(3, 1, 2);
    await screen.findByRole("button", { name: "Demander les 2 fiches" });
    await pass(900);
    await userEvent.click(box(1));
    await press("Demander la fiche");
    expect(api.launchSheetCard).not.toHaveBeenCalled();
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ planFileId: id(2) }));
  });

  it("leaves the keyboard to a person who went on to the launch", async () => {
    const prices = Promise.withResolvers<SheetCardPreview>(), card = Promise.withResolvers<SheetLookView>();
    api.previewSheetCards.mockReturnValueOnce(prices.promise);
    api.launchSheetCard.mockReturnValueOnce(card.promise);
    render(<button type="button">Lancer le métré</button>);
    const launch = screen.getByRole("button", { name: "Lancer le métré" });
    await priceOf(2, 1);
    launch.focus();
    await act(async () => prices.resolve({ connectionId: KEY, sheets: [price(1)] }));
    expect(launch).toHaveFocus();
    await ask();
    // Under way, it leaves once.
    await userEvent.click(screen.getByRole("button", { name: "Demande en cours…" }), { pointerEventsCheck: 0 });
    launch.focus();
    await act(async () => card.resolve(look(1)));
    expect(sheet(1)).toHaveTextContent("Claude regarde la feuille…");
    expect(launch).toHaveFocus();
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  it("ticks the only sheet, unless it already has its card", async () => {
    const read = Promise.withResolvers<SheetLookView[]>();
    api.fetchSheetLooks.mockReturnValueOnce(read.promise);
    show(1);
    await userEvent.click(await line());
    expect(box(1)).not.toBeChecked();
    await act(async () => read.resolve([]));
    await waitFor(() => expect(box(1)).toBeChecked());
    cleanup();
    api.fetchSheetLooks.mockResolvedValue([look(1, done())]);
    show(1);
    await userEvent.click(await screen.findByRole("button", { name: /^Fiche de l’IA.*prête$/ }));
    expect(box(1)).not.toBeChecked();
  });

  it("asks for three sheets at most, one request each, and says the total", async () => {
    priced([price(1), price(2, { pens: 40, leftOut: 12, estimateEuroCents: 61, ceilingEuroCents: 160 }), price(3)]);
    api.launchSheetCard.mockImplementation(async (_project, { planFileId }) => look([1, 2, 3].find((n) => id(n) === planFileId)!));
    show(4);
    await userEvent.click(await line());
    expect(screen.getByText(/3 feuilles au plus à la fois\.$/)).toBeVisible();
    for (const n of [1, 2, 3]) await userEvent.click(box(n));
    expect(box(4)).toBeDisabled();
    await press("Voir le prix");
    expect(await screen.findByText(/^En tout/)).toHaveTextContent(/^En tout, environ 1,29 €, 3,40 € au plus\.$/);
    expect(box(2)).toHaveAccessibleDescription(euros("Environ 0,61 €, 1,60 € au plus. 40 types de traits sur 52, les plus présents."));
    await ask("Demander les 3 fiches");
    await waitFor(() => expect(screen.getAllByText("Claude regarde la feuille…")).toHaveLength(3));
    expect(api.launchSheetCard.mock.calls.map(([, asked]) => [asked.planFileId, asked.ceilingEuroCents])).toEqual([[id(1), 90], [id(2), 160], [id(3), 90]]);
    expect(new Set(api.launchSheetCard.mock.calls.map(([, asked]) => asked.intentKey)).size).toBe(3);
    expect(box(4)).toBeEnabled();
  });

  it("asks to stay on the page while one of the sheets is not asked yet", async () => {
    const second = Promise.withResolvers<SheetLookView>();
    priced([price(1), price(2)]);
    api.launchSheetCard.mockResolvedValueOnce(look(1)).mockReturnValueOnce(second.promise);
    await priceOf(3, 1, 2);
    await ask("Demander les 2 fiches");
    expect(await screen.findByText("Claude regarde la feuille…")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Gardez cette page ouverte : la demande n’est pas finie. Un métré lancé avant la fin peut partir sans la fiche.");
    await act(async () => second.resolve(look(2)));
    expect(screen.getByRole("status")).toHaveTextContent(/^Comptez quelques minutes : vous pouvez quitter cette page/);
  });

  it("brings back to the top of a long list the sheets the server answered about", async () => {
    priced([{ planFileId: id(7), page: 1, status: "scanned" }, price(9)]);
    show(9);
    await userEvent.click(await line());
    for (const n of [7, 9]) await userEvent.click(box(n));
    const list = screen.getByRole("list", { name: "Feuilles" });
    list.scrollTop = 200;
    await press("Voir le prix");
    await waitFor(() => expect(sheet(1)).toHaveTextContent(`Niveau 7${SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_SCANNED}`));
    expect([2, 3].map((n) => sheet(n).textContent)).toEqual(["Niveau 9", "Niveau 1"]);
    expect(list.scrollTop).toBe(0);
  });

  it.each([["nothing", "NOTHING"], ["scanned", "SCANNED"], ["left_out", "LEFT_OUT"], ["over_company_maximum", "OVER_COMPANY_MAXIMUM"]] as const)("says why a sheet has no card to ask for: %s", async (status, code) => {
    priced([{ planFileId: id(1), page: 1, status }]);
    await priceOf(2, 1);
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(SHEET_LOOK_REFUSALS[`TAKEOFF_LOOKS_${code}`]));
    expect(box(1)).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Voir le prix" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText(/Anthropic/).parentElement).not.toHaveClass("invisible");
    // What refused it was being saved, for one: ticked again, its price is asked again.
    priced([price(1)]);
    await userEvent.click(box(1));
    expect(box(1)).not.toHaveAccessibleDescription();
    await press("Voir le prix");
    expect(await screen.findByRole("button", { name: "Demander la fiche" })).toBeEnabled();
    expect(api.previewSheetCards).toHaveBeenCalledTimes(2);
  });

  it("gives no price in an affaire with masked zones, and says it once", async () => {
    priced([{ planFileId: id(1), page: 1, status: "masked" }, { planFileId: id(2), page: 1, status: "masked" }]);
    await priceOf(3, 1, 2);
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_MASKED);
    expect(box(1)).not.toHaveAccessibleDescription();
    expect(screen.queryByRole("button", { name: /^Demander/ })).toBeNull();
  });

  it("unticks a sheet whose file already has its card, which may be asked again", async () => {
    priced([price(1, { lastCardId: id(60), leftOut: 3 })]);
    await priceOf(2, 1);
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(euros("Cette feuille a déjà sa fiche. Environ 0,34 €, 0,90 € au plus.")));
    expect(box(1)).not.toBeChecked();
    await userEvent.click(box(1));
    api.launchSheetCard.mockResolvedValueOnce(look(1));
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ planFileId: id(1), lastCardId: id(60) }));
  });

  it.each<[knew: string, before: SheetLookView]>([["an earlier one", look(1, done())], ["the same one, as lost", look(1, { id: id(60), ...failed("LOST", null) })]])(
    "reads the cards again when a sheet has one this screen does not show, and pays for no other one meanwhile: it knew %s", async (_, before) => {
      api.fetchSheetLooks.mockResolvedValueOnce([before]).mockResolvedValue([look(1, done({ id: id(60), costEuroCents: 28 }))]);
      priced([price(1, { lastCardId: id(60) }), price(2)]);
      await priceOf(3, 1, 2);
      await waitFor(() => expect(box(1)).toHaveAccessibleDescription(new RegExp(`^${euros("Fiche prête \\(0,28 €\\)\\.")}`)));
      expect([box(1), box(2)].map((one) => (one as HTMLInputElement).checked)).toEqual([false, true]);
      expect(sheet(1)).not.toHaveTextContent("a déjà sa fiche");
      api.launchSheetCard.mockResolvedValueOnce(look(2));
      await ask();
      expect(api.launchSheetCard).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ planFileId: id(2), lastCardId: null }));
    });

  it("gives no price beside an earlier card when the one that came since cannot be read, and shows it once it can", async () => {
    api.fetchSheetLooks.mockResolvedValueOnce([look(1, done())]).mockRejectedValueOnce(LOST).mockResolvedValue([look(1, done({ id: id(60), costEuroCents: 28 }))]);
    priced([price(1, { lastCardId: id(60) })]);
    await priceOf(2, 1);
    expect(await screen.findByRole("alert")).toHaveTextContent(LOST.message);
    expect(box(1)).toHaveAccessibleDescription(euros("Fiche prête (0,31 €)."));
    expect(screen.queryByText(/Environ/)).toBeNull();
    priced([price(1, { lastCardId: id(60) })]);
    await press("Voir le prix");
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(euros("Fiche prête (0,28 €).")));
    expect(screen.queryByText(/Environ/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that a sheet has its card when the last one asked failed", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, failed("BUSY"))]);
    priced([price(1, { lastCardId: id(60) })]);
    await priceOf(2, 1);
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(`${SHEET_LOOK_FAILURES.BUSY} ${euros("Cette feuille a déjà sa fiche. Environ 0,34 €, 0,90 € au plus.")}`));
    expect(box(1)).not.toBeChecked();
  });

  it.each([["failed", failed("BUSY"), SHEET_LOOK_FAILURES.BUSY], ["done", done(), euros("Fiche prête (0,31 €).")]] as const)("asks for another card of a sheet whose last one is %s", async (_state, end, said) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    priced([price(1)]);
    api.launchSheetCard.mockResolvedValue(look(1));
    await priceOf(2, 1);
    await ask();
    becomes(look(1, end));
    await poll();
    // Its price went with the request, and so did its tick.
    expect(box(1)).toHaveAccessibleDescription(said);
    expect(box(1)).not.toBeChecked();
    await userEvent.click(box(1));
    priced([price(1, { lastCardId: end.state === "done" ? id(51) : null })]);
    await press("Voir le prix");
    expect(await screen.findByText("Environ 0,34 €, 0,90 € au plus.")).toBeVisible();
    // Shown here already, it stays ticked, and what the last one became stays said.
    expect(box(1)).toBeChecked();
    expect(box(1)).toHaveAccessibleDescription(said);
    await ask();
    await waitFor(() => expect(new Set(intents()).size).toBe(2));
    expect(api.launchSheetCard).toHaveBeenLastCalledWith(PROJECT, expect.objectContaining({ lastCardId: end.state === "done" ? id(51) : null }));
  });

  it("says a card that came from elsewhere, and drops the price and the tick made before it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.fetchSheetLooks.mockResolvedValue([look(2)]);
    priced([price(1), price(3)]);
    await priceOf(3, 1, 3);
    expect(await screen.findByRole("button", { name: "Demander les 2 fiches" })).toBeEnabled();
    api.fetchSheetLooks.mockResolvedValue([look(1), look(2)]);
    await poll();
    // Under way, it is not asked again.
    expect(screen.getByRole("button", { name: "Demander la fiche" })).toBeEnabled();
    api.fetchSheetLooks.mockResolvedValue([look(1, done()), look(2)]);
    await poll();
    expect(box(1)).toHaveAccessibleDescription(euros("Fiche prête (0,31 €)."));
    expect(box(1)).not.toBeChecked();
    api.launchSheetCard.mockResolvedValueOnce(look(3));
    await ask();
    expect(api.launchSheetCard).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ planFileId: id(3) }));
  });

  it("never asks the price of a fourth sheet, one ticked before its card came from elsewhere", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.fetchSheetLooks.mockResolvedValue([look(5)]);
    show(5);
    await userEvent.click(await line());
    for (const n of [1, 2, 3]) await userEvent.click(box(n));
    api.fetchSheetLooks.mockResolvedValue([look(1), look(5)]);
    await poll();
    await userEvent.click(box(4));
    api.fetchSheetLooks.mockResolvedValue([look(1, done()), look(5)]);
    await poll();
    priced([price(2), price(3), price(4)]);
    await press("Voir le prix");
    expect(api.previewSheetCards).toHaveBeenCalledExactlyOnceWith(PROJECT, [2, 3, 4].map((n) => ({ planFileId: id(n), page: 1 })));
  });

  it("does not ask again, once the prices are gone, a sheet that has none", async () => {
    priced([{ planFileId: id(1), page: 1, status: "scanned" }, price(2)]);
    api.launchSheetCard.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PRICE_CHANGED"));
    await priceOf(3, 1, 2);
    await ask();
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(box(1)).not.toBeChecked();
    expect(box(2)).toBeChecked();
  });

  it("sends to the profile a member without a key, then reads it again", async () => {
    priced([price(1)], null);
    await priceOf(2, 1);
    expect(await screen.findByText("Pour demander la fiche, ajoutez ou vérifiez votre clé Claude.")).toHaveFocus();
    expect(screen.getByRole("link", { name: /^Ouvrir Mon profil/ })).toHaveAttribute("href", "/dashboard/profile#section-cle-api-claude");
    expect(box(1)).toHaveAccessibleDescription(euros("Environ 0,34 €, 0,90 € au plus."));
    expect(screen.queryByRole("button", { name: "Demander la fiche" })).toBeNull();
    priced([price(1)]);
    await press("Actualiser");
    expect(await screen.findByRole("button", { name: "Demander la fiche" })).toBeEnabled();
  });

  it("sends the same request again after a lost answer", async () => {
    priced([price(1)]);
    api.launchSheetCard.mockRejectedValueOnce(LOST).mockRejectedValueOnce(new TakeoffApiError("Impossible de lire les fiches de cette affaire.", 500, null, "INTERNAL_ERROR")).mockResolvedValueOnce(look(1));
    await priceOf(2, 1);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent(LOST.message);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de lire les fiches de cette affaire.");
    await ask();
    expect(await screen.findByText("Claude regarde la feuille…")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    const [first, ...again] = api.launchSheetCard.mock.calls;
    expect(again).toEqual([first, first]);
  });

  it.each([
    ["under way, when only the answer was lost", LOST, {}, "Claude regarde la feuille…"],
    ["failed, when only the answer was lost", LOST, failed("BUSY"), SHEET_LOOK_FAILURES.BUSY],
    ["ready, when a colleague asked first", refused("TAKEOFF_LOOKS_CARD_ARRIVED"), done(), euros("Fiche prête (0,31 €).")],
  ])("shows instead of an error the card that came: %s", async (_state, error, came, said) => {
    priced([price(1)]);
    api.launchSheetCard.mockImplementationOnce(async () => { becomes(look(1, came)); throw error; });
    await priceOf(2, 1);
    await ask();
    await waitFor(() => expect(sheet(1)).toHaveTextContent(said.replaceAll("\u00a0", " ")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Niveau 1", checked: true })).toBeNull();
  });

  it.each([["one more", [look(1, done())], id(51)], ["the first", [], null]])("still says that a card came when a failure since hides it: asked for %s", async (_, before, lastCardId) => {
    api.fetchSheetLooks.mockResolvedValueOnce(before).mockResolvedValue([look(1, { id: id(61), ...failed("BUSY") })]);
    priced([price(1, { lastCardId })]);
    api.launchSheetCard.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_CARD_ARRIVED"));
    await priceOf(2, 1);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_CARD_ARRIVED);
    expect(box(1)).toHaveAccessibleDescription(SHEET_LOOK_FAILURES.BUSY);
    expect(box(1)).not.toBeChecked();
    await userEvent.click(box(1));
    priced([price(1, { lastCardId: id(60) })]);
    await press("Voir le prix");
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(`${SHEET_LOOK_FAILURES.BUSY} ${euros("Cette feuille a déjà sa fiche. Environ 0,34 €, 0,90 € au plus.")}`));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks for another card once the one whose answer was lost has failed, and no longer says that nothing came", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.fetchSheetLooks.mockResolvedValue([look(2)]);
    priced([price(1)]);
    api.launchSheetCard.mockRejectedValueOnce(LOST).mockResolvedValueOnce(look(1));
    await priceOf(2, 1);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent(LOST.message);
    api.fetchSheetLooks.mockResolvedValue([look(1, failed("BUSY")), look(2)]);
    await poll();
    expect(box(1)).toHaveAccessibleDescription(SHEET_LOOK_FAILURES.BUSY);
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(box(1));
    priced([price(1)]);
    await press("Voir le prix");
    await ask();
    expect(new Set(intents()).size).toBe(2);
  });

  it("asks for another card, not for the one refused, when the card that came was never shown here", async () => {
    // The cards cannot be read: only the refusal, then the new price, say that one is there.
    api.fetchSheetLooks.mockRejectedValue(LOST);
    priced([price(1)]);
    api.launchSheetCard.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_CARD_ARRIVED")).mockResolvedValueOnce(look(1));
    await priceOf(2, 1);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_CARD_ARRIVED);
    priced([price(1, { lastCardId: id(60) })]);
    await press("Voir le prix");
    await waitFor(() => expect(box(1)).toHaveAccessibleDescription(/^Cette feuille a déjà sa fiche/));
    await userEvent.click(box(1));
    await ask();
    expect(api.launchSheetCard).toHaveBeenLastCalledWith(PROJECT, expect.objectContaining({ lastCardId: id(60) }));
    expect(new Set(intents()).size).toBe(2);
  });

  it("says which sheets of a press were never asked, and not that the page can be left, until they are", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    priced([price(1), price(2), price(3)]);
    api.launchSheetCard.mockResolvedValueOnce(look(1)).mockRejectedValueOnce(LOST).mockResolvedValueOnce(look(3));
    api.fetchSheetLooks.mockResolvedValueOnce([]).mockResolvedValue([look(1)]);
    await priceOf(4, 1, 2, 3);
    await ask("Demander les 3 fiches");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(`Niveau 2 : ${LOST.message} Niveau 3 : fiche pas encore demandée.`));
    expect(screen.getByRole("status")).toHaveTextContent(/^Un métré lancé avant la fin peut partir sans la fiche\.$/);
    // On the closed line too, the card of the second sheet comes: nobody asked for the third.
    await userEvent.click(await line());
    api.fetchSheetLooks.mockResolvedValue([look(1), look(2)]);
    await poll();
    expect(screen.getByRole("alert")).toHaveTextContent(/^Niveau 3 : fiche pas encore demandée\.$/);
    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByRole("status")).not.toHaveTextContent(/quitter/);
    await userEvent.click(await line());
    await ask();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByRole("status")).toHaveTextContent(/^Comptez quelques minutes : vous pouvez quitter cette page/);
    expect(api.launchSheetCard.mock.calls.map(([, asked]) => asked.planFileId)).toEqual([id(1), id(2), id(3)]);
  });

  it("says in a notice what stopped and what was never asked, when a launch took the panel away meanwhile", async () => {
    const first = Promise.withResolvers<SheetLookView>();
    priced([price(1), price(2), price(3)]);
    api.launchSheetCard.mockReturnValueOnce(first.promise);
    const { leave } = await priceOf(3, 1, 2, 3);
    await ask("Demander les 3 fiches");
    leave();
    await act(async () => first.reject(refused("TAKEOFF_LOOKS_PRICE_CHANGED")));
    await waitFor(() => expect(toast.error).toHaveBeenCalledOnce());
    expect(toast.error.mock.calls[0][0].description).toBe(`Niveau 1 : ${SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PRICE_CHANGED} Niveau 2, Niveau 3 : fiches pas encore demandées.`);
    expect(api.launchSheetCard).toHaveBeenCalledOnce();
  });

  it("goes on with the sheets of a press once the panel is gone, when only the answer was lost", async () => {
    const first = Promise.withResolvers<SheetLookView>();
    priced([price(1), price(2)]);
    api.launchSheetCard.mockReturnValueOnce(first.promise).mockResolvedValueOnce(look(2));
    const { leave } = await priceOf(3, 1, 2);
    await ask("Demander les 2 fiches");
    leave();
    becomes(look(1));
    await act(async () => first.reject(LOST));
    await waitFor(() => expect(api.launchSheetCard.mock.calls.map(([, asked]) => asked.planFileId)).toEqual([id(1), id(2)]));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("no longer says that a sheet was not asked once it is unticked", async () => {
    priced([price(1), price(2), price(3)]);
    api.launchSheetCard.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PRICE_CHANGED"));
    await priceOf(3, 1, 2, 3);
    await ask("Demander les 3 fiches");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Niveau 2, Niveau 3 : fiches pas encore demandées\.$/);
    // Read on its line, it needs no notice.
    expect(toast.error).not.toHaveBeenCalled();
    await userEvent.click(box(3));
    expect(screen.getByRole("alert")).toHaveTextContent(/Niveau 2 : fiche pas encore demandée\.$/);
  });

  it("says a refusal on the closed line too", async () => {
    const second = Promise.withResolvers<SheetLookView>();
    priced([price(1), price(2), price(3)]);
    api.launchSheetCard.mockResolvedValueOnce(look(1)).mockReturnValueOnce(second.promise);
    api.fetchSheetLooks.mockResolvedValueOnce([]).mockResolvedValue([look(1)]);
    await priceOf(3, 1, 2, 3);
    await ask("Demander les 3 fiches");
    await userEvent.click(await line());
    await act(async () => second.reject(refused("TAKEOFF_LOOKS_PRICE_CHANGED")));
    expect(await line()).toHaveAttribute("aria-expanded", "false");
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(`Niveau 2 : ${SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PRICE_CHANGED}`);
  });

  it("still says a refusal when the earlier cards could not be read and one is there", async () => {
    api.fetchSheetLooks.mockRejectedValueOnce(LOST).mockResolvedValue([look(1, done())]);
    priced([price(1)]);
    api.launchSheetCard.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_CARD_ARRIVED"));
    await priceOf(2, 1);
    await ask();
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_CARD_ARRIVED);
  });

  it("says on the closed line that the price is being computed, then ready", async () => {
    const server = Promise.withResolvers<SheetCardPreview>();
    api.previewSheetCards.mockReturnValueOnce(server.promise);
    await priceOf(2, 1);
    await userEvent.click(await line());
    expect(screen.getByRole("button", { name: /^Fiche de l’IA.*calcul du prix$/ })).toBeVisible();
    await act(async () => server.resolve({ connectionId: KEY, sheets: [price(1)] }));
    expect(screen.getByRole("button", { name: /^Fiche de l’IA.*prix prêt$/ })).toBeVisible();
  });

  it("stops at a refusal, says of which sheet, and asks for the price again", async () => {
    priced([price(1), price(2), price(3)]);
    api.launchSheetCard.mockResolvedValueOnce(look(1)).mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PRICE_CHANGED"));
    api.fetchSheetLooks.mockResolvedValueOnce([]).mockResolvedValue([look(1)]);
    await priceOf(3, 1, 2, 3);
    await ask("Demander les 3 fiches");
    expect(await screen.findByRole("alert")).toHaveTextContent(`Niveau 2 : ${SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PRICE_CHANGED}`);
    expect(api.launchSheetCard).toHaveBeenCalledTimes(2);
    for (const n of [2, 3]) {
      expect(box(n)).not.toHaveAccessibleDescription();
      expect(box(n)).toBeChecked();
    }
    expect(screen.getByRole("button", { name: "Voir le prix" })).toHaveFocus();
  });

  it("says that the price could not be computed", async () => {
    api.previewSheetCards.mockRejectedValueOnce(new TakeoffApiError("Le prix n’a pas pu être calculé : réessayez.", 0, null, null));
    await priceOf(2, 1);
    expect(await screen.findByRole("alert")).toHaveTextContent("Le prix n’a pas pu être calculé : réessayez.");
    const button = screen.getByRole("button", { name: "Voir le prix" });
    expect(button).toBeEnabled();
    // On the button's line: what is below does not move. Under the line once it is closed.
    expect(screen.getByRole("alert").parentElement).toBe(button.parentElement);
    await userEvent.click(await line());
    expect(screen.getByRole("alert")).toBeVisible();
  });

  it("no longer says that a price is missing once the sheet without one is unticked", async () => {
    priced([price(1)]);
    await priceOf(2, 1);
    await userEvent.click(box(2));
    api.previewSheetCards.mockRejectedValueOnce(LOST);
    await press("Voir le prix");
    expect(await screen.findByRole("alert")).toHaveTextContent(LOST.message);
    await userEvent.click(box(2));
    expect(screen.getByRole("button", { name: "Demander la fiche" })).toBeEnabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows no price any more once another is refused", async () => {
    priced([price(1)]);
    await priceOf(2, 1);
    await userEvent.click(box(2));
    api.previewSheetCards.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_FORBIDDEN", 403));
    await press("Voir le prix");
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_FORBIDDEN);
    await userEvent.click(box(2));
    expect(screen.queryByRole("button", { name: "Demander la fiche" })).toBeNull();
  });

  it("goes for good when the company was closed since, not when a plan is unknown", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.previewSheetCards.mockRejectedValueOnce(refused("TAKEOFF_LOOKS_PLAN_UNKNOWN", 404)).mockRejectedValueOnce(refused("TAKEOFF_LOOKS_DISABLED", 404));
    const { container } = await priceOf(2, 1);
    expect(await screen.findByRole("alert")).toHaveTextContent(SHEET_LOOK_REFUSALS.TAKEOFF_LOOKS_PLAN_UNKNOWN);
    api.fetchSheetLooks.mockRejectedValue(refused("TAKEOFF_LOOKS_DISABLED", 404));
    await press("Voir le prix");
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    const asked = api.fetchSheetLooks.mock.calls.length;
    await act(() => vi.advanceTimersByTimeAsync(600_000));
    expect(api.fetchSheetLooks).toHaveBeenCalledTimes(asked);
  });

  it("asks what became of a card while it is under way, and no more once it is done", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.fetchSheetLooks.mockResolvedValueOnce([look(1)]).mockResolvedValue([look(1, done())]);
    show(2);
    expect(await screen.findByRole("button", { name: /en cours$/ })).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(await screen.findByRole("button", { name: /prête$/ })).toBeVisible();
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(api.fetchSheetLooks).toHaveBeenCalledTimes(2);
  });

  it("says what each card brought, without a number of networks", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, done()), look(2, done({ held: 2 })), look(3, done({ named: 0, held: 1, costEuroCents: 28 }))]);
    show(3);
    await userEvent.click(await screen.findByRole("button", { name: /2 prêtes$/ }));
    expect([1, 2, 3].map((n) => sheet(n).textContent)).toEqual([
      euros("Niveau 1Fiche prête (0,31 €)."),
      euros("Niveau 2Fiche prête (0,31 €). 2 types de traits semblent existants ou d’un autre lot : ils restent en question."),
      euros("Niveau 3Rien de sûr à proposer (0,28 €). 1 type de trait semble existant ou d’un autre lot : il reste en question."),
    ]);
    expect(screen.getByText("Lancez le métré : ce que la fiche propose y sera à part, à vérifier.")).toBeVisible();
    // One more is being asked for: the button's own sentences are enough.
    await userEvent.click(box(1));
    expect(screen.queryByText(/^Lancez le métré/)).toBeNull();
  });

  it("says why a card brought nothing and what it cost, closed and opened", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, failed("LOST", null)), look(2, failed("CUT", 71))]);
    show(2);
    await userEvent.click(await screen.findByRole("button", { name: /sans résultat$/ }));
    expect(box(1)).toHaveAccessibleDescription(SHEET_LOOK_FAILURES.LOST);
    expect(box(2)).toHaveAccessibleDescription(euros("Réponse inutilisable pour cette feuille. Elle a été facturée (0,71 €)."));
    expect(screen.queryByText(/^Lancez le métré/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("leads to the key that could not be used", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, failed("KEY"))]);
    show(2);
    await userEvent.click(await line());
    expect(await screen.findByRole("link")).toHaveAttribute("href", "/dashboard/profile#section-cle-api-claude");
    expect(within(sheet(1)).getByRole("link", { name: /^Mon profil/ })).toBeVisible();
  });

  it("says on the closed line that a paid card is sure of nothing", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, done({ named: 0, held: 1 }))]);
    show(2);
    expect(await screen.findByRole("button", { name: /rien de sûr$/ })).toBeVisible();
  });

  it("sends to the launch only when nothing is under way any more", async () => {
    api.fetchSheetLooks.mockResolvedValue([look(1, done()), look(2)]);
    show(3);
    await userEvent.click(await screen.findByRole("button", { name: /en cours, prête$/ }));
    expect(screen.queryByText(/^Lancez le métré/)).toBeNull();
  });

  // Ready before, it may have served the one that runs.
  it.each([["one is under way", look(1)], ["one is ready", look(1, done())], ["none was asked", null]])("says that a card is for the next takeoff when one already runs: %s", async (_state, first) => {
    api.fetchSheetLooks.mockResolvedValue(first ? [first] : []);
    show(3, true);
    await userEvent.click(await screen.findByRole("button", { name: first ? /(en cours|prête)$/ : /^Fiche de l’IA/ }));
    if (first?.state !== "sent") expect(screen.queryByText(/prochain métré/)).toBeNull();
    await userEvent.click(box(2));
    expect(await screen.findByText(/La fiche servira au prochain métré : celui en cours a pu partir sans elle\.$/)).toBeVisible();
    expect(screen.queryByText(/Lancez le métré|Un métré lancé avant/)).toBeNull();
    // Without a price, it is not about this sheet any more: its room stays.
    if (first?.state === "sent") return;
    expect(screen.getByText(/prochain métré/)).not.toHaveClass("invisible");
    priced([{ planFileId: id(2), page: 1, status: "scanned" }]);
    await press("Voir le prix");
    await waitFor(() => expect(box(2)).not.toBeChecked());
    expect(screen.getByText(/prochain métré/)).toHaveClass("invisible");
  });
});
