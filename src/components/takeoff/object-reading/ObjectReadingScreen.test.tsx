import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { OBJECT_READING_REFUSALS, type ObjectBook, type ObjectReadingPreview, type ObjectReadingRefusal, type ObjectReadingStatus } from "@/lib/takeoff/object-reading/contracts";
import type { ObjectSheet } from "@/lib/takeoff/object-reading/sheet";

// The journey of « Compter les objets » on a fictional sheet, the plan's drawing and the server replaced. Ways it could
// mislead or cost: a launch paid twice after a lost answer, another price than the one confirmed, a change of the book lost
// or written over a colleague's, a reading shown as whole while zones were not read, a gesture offered to who may not make it.

const api = vi.hoisted(() => ({
  fetchObjectBook: vi.fn(), saveObjectBook: vi.fn(), fetchObjectBookPictures: vi.fn(), fetchSheetReading: vi.fn(),
  previewObjectReading: vi.fn(), launchObjectReading: vi.fn(), commandObjectReading: vi.fn(),
}));
const traces = vi.hoisted(() => ({ read: vi.fn(), edit: vi.fn() }));
const plan = vi.hoisted(() => ({ bring: vi.fn(), overlay: null as HTMLElement | null, turn: null as ((page: number) => void) | null }));
const postes = vi.hoisted(() => ({ create: vi.fn(), items: [] as Array<{ id: string; label: string; expectedUnit: string }> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/lib/takeoff/object-reading/client", () => api);
vi.mock("@/lib/takeoff/plan-traces/client", () => ({ createPlanTracesClient: () => traces }));
vi.mock("@/components/takeoff/AddManualPosteDialog", () => ({ fetchItemListSnapshot: async () => ({ canWrite: true, current: { revision: 1, items: postes.items } }) }));
vi.mock("@/components/takeoff/trace-pick/createTracePickPoste", () => ({ createTracePickPoste: postes.create }));
vi.mock("@/lib/takeoff/manual-poste-client", () => ({ readManualPosteAllowed: async () => ({ allowed: true }), refreshPosteLists: vi.fn() }));
vi.mock("@/components/takeoff/item-detail/ItemDetailPlanPane", () => ({
  useItemDetailPlan: ({ onPage }: { onPage: (page: number) => void }) => ({ ...(plan.turn = onPage, {}), frame: { current: null }, pageCount: 1, message: null, rendering: false, zoomIn: vi.fn(), zoomOut: vi.fn(), fit: vi.fn(), pageFrame: frame() }),
  ItemDetailPlanFrame: ({ layer }: { layer: (shown: unknown) => React.ReactNode }) => <div>{layer(frame())}</div>,
  ItemDetailPlanMessage: () => null, ItemDetailPlanPages: () => null,
}));

import { PLAN_BRING } from "@/lib/takeoff/plan-bring";
import { ObjectReadingScreen } from "./ObjectReadingScreen";

const frame = () => ({ page: 1, size: { width: 600, height: 400 }, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 600, height: 400 }, free: { x: 0, y: 0, width: 600, height: 400 },
  geometry: { viewBox: [0, 0, 600, 400], rotation: 0, userUnit: 1 }, centre: vi.fn(), bring: plan.bring, overlay: plan.overlay });

const id = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
const PROJECT = id(1), FILE = id(2), JOB = id(3), KEY = id(4), READING = id(5), WC_POSTE = id(6), SHA = "a".repeat(64);
const SHEET: ObjectSheet = { planFileId: FILE, name: "Plan fictif.pdf", pageCount: 1, projectName: "École fictive", canWrite: true, plan: { jobId: JOB, key: KEY, sha256: SHA } };
const kind = (key: string, label: string, more: Partial<ObjectBook["kinds"][number]> = {}) => ({ key, label, counts: label, excludes: "", itemId: null, enabled: true, examples: [], ...more });
const BOOK: ObjectBook = { revision: 4, masks: [], kinds: [kind("wc", "WC", { itemId: WC_POSTE }), kind("lavabo", "Lavabo"), kind("douche", "Douche", { enabled: false })] };
const PREVIEW: ObjectReadingPreview = { planFileId: FILE, page: 1, bookRevision: 4, connectionId: id(7), examples: 1, estimateEuroCents: 412, ceilingEuroCents: 620, maxCeilingEuroCents: 2000,
  tiles: [{ tile: 0, frame: [0, 0, 0.5, 1], denominator: 50, state: "waiting" }, { tile: 1, frame: [0.5, 0, 1, 1], denominator: 50, state: "waiting" }] };
const zone = (tile: number, state: ObjectReadingStatus["tiles"][number]["state"], mayReread = state === "unread") =>
  ({ tile, frame: [tile / 2, 0, (tile + 1) / 2, 1] as [number, number, number, number], denominator: 50, state, unreadReason: state === "unread" ? "lost" as const : null, mayReread });
const found = (key: string, label: string, more: Partial<ObjectReadingStatus["kinds"][number]> = {}) => ({ key, label, objects: 0, questions: 0, itemId: null, poste: null, toPropose: 0, held: null, toCheck: 0, checked: false, ...more });
const reading = (more: Partial<ObjectReadingStatus> = {}): ObjectReadingStatus => ({ id: READING, planFileId: FILE, page: 1, state: "done", stopReason: null, mine: true, nothing: false,
  tiles: [zone(0, "read"), zone(1, "read")], objects: [], kinds: [found("wc", "WC", { objects: 2, itemId: WC_POSTE, poste: "WC suspendus", toCheck: 2 }), found("lavabo", "Lavabo", { objects: 3, questions: 1, toPropose: 3, held: "no_poste" }), found("evier", "Évier")],
  costNanoUsd: 2_000_000_000, heldNanoUsd: 0, ceilingNanoUsd: 7_000_000_000, createdAt: "2026-01-05T08:00:00.000Z", finishedAt: "2026-01-05T08:05:00.000Z", ...more });
const refusal = (code: ObjectReadingRefusal) => new TakeoffApiError(OBJECT_READING_REFUSALS[code], 409, null, code);

const show = (sheet: ObjectSheet = SHEET, { retry = false, cache = new Map() as Map<string, never> } = {}) => render(
  <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: retry }}><ObjectReadingScreen projectId={PROJECT} sheet={sheet} page={1} /></SWRConfig>);
/** An answer given when the test says so. */
function later<T>() {
  let give!: (value: T) => void, refuse!: (error: unknown) => void;
  const answer = new Promise<T>((resolve, reject) => { give = resolve; refuse = reject; });
  return { answer, give, refuse };
}
const LOST = new TakeoffApiError("Le carnet n’est pas enregistré : vérifiez votre connexion.", 0, null, null);
const REPLACED = new TakeoffApiError("La clé API OpenAI du payeur a été remplacée ou retirée.", 409, null, "AI_PROVIDER");
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole("button", { name }));
/** Two corners laid from the keyboard: the target starts in the middle of the sheet. */
async function frameFromKeyboard(name: string) {
  const surface = await screen.findByRole("group", { name });
  fireEvent.keyDown(surface, { key: "Enter" });
  for (let i = 0; i < 6; i += 1) { fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true }); fireEvent.keyDown(surface, { key: "ArrowDown", shiftKey: true }); }
  fireEvent.keyDown(surface, { key: "Enter" });
}
/** The box those gestures give, from the middle of the 600 × 400 sheet. */
const FRAMED = [0.5, 0.5, 0.6, 0.65].map((value) => expect.closeTo(value, 6));

beforeEach(() => {
  vi.clearAllMocks();
  plan.overlay = document.body.appendChild(document.createElement("div"));
  postes.items = [{ id: WC_POSTE, label: "WC suspendus", expectedUnit: "u" }, { id: id(8), label: "Tube cuivre", expectedUnit: "m" }];
  api.fetchObjectBook.mockResolvedValue(BOOK);
  api.saveObjectBook.mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: book.revision + 1 }));
  api.fetchObjectBookPictures.mockResolvedValue({});
  api.fetchSheetReading.mockResolvedValue(null);
  api.previewObjectReading.mockResolvedValue(PREVIEW);
  api.launchObjectReading.mockResolvedValue(reading({ state: "reading", tiles: [zone(0, "waiting"), zone(1, "waiting")], kinds: [] }));
});
afterEach(async () => { cleanup(); plan.overlay?.remove(); await act(async () => undefined); });

describe("le lancement", () => {
  it("montre le prix, fait confirmer un plafond et part avec ce qui a été montré, puis suit la lecture", async () => {
    show();
    await press("Lire la feuille");
    expect(await screen.findByText("4 €")).toBeVisible();
    expect(screen.getByText("2 zones et 1 exemple partent chez OpenAI, payés avec votre clé.")).toBeVisible();
    expect(screen.getByRole("button", { name: "2 sortes sans exemple" })).toBeVisible();
    const ceiling = screen.getByLabelText("Plafond");
    expect(ceiling).toHaveValue("6,20");
    await userEvent.clear(ceiling);
    await userEvent.type(ceiling, "25");
    expect(screen.getByRole("button", { name: "Lancer" })).toBeDisabled();
    expect(ceiling).toHaveAccessibleDescription("Au plus 20,00 €.");
    await userEvent.clear(ceiling);
    await userEvent.type(ceiling, "5");
    await press("Lancer, 5,00 € au plus");
    expect(api.launchObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, { planFileId: FILE, page: 1, bookRevision: 4, estimateEuroCents: 412, expectedConnectionId: id(7),
      ceilingEuroCents: 500, intentKey: expect.any(String) });
    expect(await screen.findByRole("progressbar", { name: "Zones lues" })).toHaveAttribute("aria-valuemax", "2");
    expect(screen.getByRole("button", { name: "Arrêter" })).toBeEnabled();
  });

  it("renvoie la même intention après une réponse perdue, une autre si le plafond change", async () => {
    api.launchObjectReading.mockRejectedValue(new Error("coupure"));
    show();
    await press("Lire la feuille");
    await press(/^Lancer/);
    await press("Réessayer");
    await waitFor(() => expect(api.launchObjectReading).toHaveBeenCalledTimes(2));
    await userEvent.type(await screen.findByLabelText("Plafond"), "{Backspace}5");
    await press("Lancer, 6,25 € au plus");
    await waitFor(() => expect(api.launchObjectReading).toHaveBeenCalledTimes(3));
    const [first, again, other] = api.launchObjectReading.mock.calls.map(([, { intentKey }]) => intentKey);
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it("enregistre ce qui est montré du carnet avant le premier prix", async () => {
    api.fetchObjectBook.mockResolvedValue({ ...BOOK, revision: 0 });
    api.previewObjectReading.mockResolvedValue({ ...PREVIEW, bookRevision: 1 });
    show();
    await press("Lire la feuille");
    await screen.findByText("4 €");
    expect(api.saveObjectBook).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ revision: 0 }));
    expect(api.saveObjectBook.mock.invocationCallOrder[0]).toBeLessThan(api.previewObjectReading.mock.invocationCallOrder[0]);
  });
});

describe("le carnet", () => {
  it("encadre un exemple au clavier et reste sur la liste ; ses mots s’ajoutent en ouvrant la sorte", async () => {
    show();
    await press("Encadrer un exemple de Lavabo");
    await frameFromKeyboard("Exemple de Lavabo");
    expect(await screen.findByRole("list", { name: "Sortes d’objets" })).toBeVisible();
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].kinds[1].examples).toEqual([{ planFileId: FILE, sha256: SHA, page: 1, box: FRAMED, sentence: "Lavabo" }]));
    expect(screen.queryByRole("button", { name: "Encadrer un exemple de Lavabo" })).toBeNull();
    await press("Lavabo");
    const words = screen.getByLabelText("Précision (facultatif)");
    expect(words).toHaveValue("");
    await userEvent.type(words, "vasque ronde");
    await press("Terminé");
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].kinds[1].examples).toMatchObject([{ sentence: "vasque ronde" }]));
  });

  it("dit d’abord de montrer un objet, et n’invite à lire qu’après", async () => {
    show();
    // One kind at a time: the next one is invited in its turn.
    expect((await screen.findByText("Montrez-en un")).closest("li")).toHaveAttribute("data-kind", "wc");
    expect(screen.queryByText("Sans poste")).toBeNull();
    const read = () => screen.getByRole("button", { name: "Lire la feuille" }), before = read().className;
    await press("Encadrer un exemple de WC");
    await frameFromKeyboard("Exemple de WC");
    expect(read().className).not.toBe(before);
    expect(screen.getByText("Montrez-en un").closest("li")).toHaveAttribute("data-kind", "lavabo");
  });

  it("ne fait pas revenir un exemple retiré pendant qu’on écrit ses mots", async () => {
    const example = (at: number) => ({ planFileId: FILE, sha256: SHA, page: 1, box: [at, 0, at + 0.1, 0.1] as [number, number, number, number], sentence: "Lavabo" });
    api.fetchObjectBook.mockResolvedValue({ ...BOOK, kinds: [kind("lavabo", "Lavabo", { examples: [example(0), example(0.5)] })] });
    show();
    await press(/^Lavabo/);
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "vasque ronde" } });
    // A tablet leaves the focus in the field when the bin is tapped: its words are kept as it goes.
    fireEvent.click(screen.getByRole("button", { name: "Retirer l’exemple 1" }));
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalled());
    await act(async () => undefined);
    expect(api.saveObjectBook.mock.lastCall![1].kinds[0].examples).toEqual([example(0.5)]);
  });

  it("masque des zones l’une après l’autre et sait en retirer une", async () => {
    show();
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].masks).toEqual([{ sha256: SHA, page: 1, box: FRAMED }]));
    expect(screen.getByRole("group", { name: "Zone à masquer" })).toBeInTheDocument();
    await press("Ne plus masquer la zone 1");
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].masks).toEqual([]));
  });

  it("envoie une version à la fois, sur la révision que la précédente a donnée", async () => {
    let answer!: (book: ObjectBook) => void;
    api.saveObjectBook.mockImplementationOnce((_project: string, book: ObjectBook) => new Promise((resolve) => { answer = () => resolve({ ...book, revision: 5 }); }));
    show();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Compter Douche" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Compter WC" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Compter Lavabo" }));
    expect(api.saveObjectBook).toHaveBeenCalledTimes(1);
    await act(async () => answer(BOOK));
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalledTimes(2));
    expect(api.saveObjectBook.mock.lastCall![1]).toMatchObject({ revision: 5, kinds: [{ enabled: false }, { enabled: false }, { enabled: true }] });
  });

  it("ne passe pas par-dessus le carnet d’un collègue : il se recharge, ce qui a été ajouté ici compris", async () => {
    api.saveObjectBook.mockRejectedValue(refusal("TAKEOFF_OBJECTS_BOOK_STALE"));
    show();
    api.fetchObjectBook.mockResolvedValue({ ...BOOK, revision: 9, kinds: [kind("urinoir", "Urinoir")] });
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    // Nothing more is drawn once it cannot be kept: the panel says why.
    expect(await screen.findByText("Le carnet a été modifié ailleurs : rechargez-le.")).toBeVisible();
    expect(screen.queryByRole("group", { name: "Zone à masquer" })).toBeNull();
    api.saveObjectBook.mockClear().mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: book.revision + 1 }));
    await press("Recharger le carnet");
    expect(await screen.findByRole("checkbox", { name: "Compter Urinoir" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Compter Douche" })).toBeNull();
    expect(api.saveObjectBook).toHaveBeenCalledExactlyOnceWith(PROJECT, { revision: 9, kinds: [kind("urinoir", "Urinoir")], masks: [{ sha256: SHA, page: 1, box: FRAMED }] });
  });

  it("reprend sa propre version quand sa réponse s’est perdue, sans parler d’un autre", async () => {
    let stored = BOOK;
    api.fetchObjectBook.mockImplementation(async () => stored);
    api.saveObjectBook.mockImplementation(async (_project: string, book: ObjectBook) => {
      if (book.revision !== stored.revision) throw refusal("TAKEOFF_OBJECTS_BOOK_STALE");
      stored = { ...book, revision: stored.revision + 1 };
      if (stored.revision === 5) throw LOST;
      return stored;
    });
    show();
    await userEvent.click(await screen.findByRole("checkbox", { name: "Compter Douche" }));
    expect(await screen.findByText(/^Le carnet n’est pas enregistré/)).toBeVisible();
    await userEvent.click(screen.getByRole("checkbox", { name: "Compter WC" }));
    await waitFor(() => expect(stored).toMatchObject({ revision: 6, kinds: [{ enabled: false }, { enabled: true }, { enabled: true }] }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("revient au dernier carnet enregistré, et garde ce qui n’a pas pu partir", async () => {
    const cache = new Map<string, never>(), { unmount } = show(SHEET, { cache });
    await userEvent.click(await screen.findByRole("checkbox", { name: "Compter Douche" }));
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalledTimes(1));
    const leave = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
    await waitFor(() => expect(leave()).toBe(false));
    unmount();
    // The book is asked for again: until it comes, the one shown is the last one saved.
    const asked = later<ObjectBook>();
    api.fetchObjectBook.mockReturnValue(asked.answer);
    const again = show(SHEET, { cache });
    expect(await screen.findByRole("checkbox", { name: "Compter Douche" })).toBeChecked();
    await act(async () => asked.give({ ...BOOK, revision: 5, kinds: BOOK.kinds.map((entry) => ({ ...entry, enabled: true })) }));
    api.saveObjectBook.mockRejectedValue(LOST);
    await press(/^WC/);
    await press("Régler cette sorte");
    await userEvent.type(screen.getByLabelText("On compte"), " suspendu");
    // Typed and not left yet: it is kept, and the page asks before it goes.
    expect(leave()).toBe(true);
    await screen.findByText(/^Le carnet n’est pas enregistré/);
    again.unmount();
    api.saveObjectBook.mockClear().mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: book.revision + 1 }));
    show(SHEET, { cache });
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ kinds: expect.arrayContaining([expect.objectContaining({ key: "wc", counts: "WC suspendu" })]) })));
    await waitFor(() => expect(leave()).toBe(false));
  });

  it("rend le clavier au panneau quand Échap arrête le dessin", async () => {
    show();
    await press("Encadrer un exemple de Lavabo");
    fireEvent.keyDown(await screen.findByRole("group", { name: "Exemple de Lavabo" }), { key: "Escape" });
    await waitFor(() => expect(screen.getByRole("region", { name: "Carnet" })).toContainElement(document.activeElement as HTMLElement));
  });
});

describe("un refus", () => {
  it("mène à la clé quand il en manque une", async () => {
    api.previewObjectReading.mockRejectedValue(refusal("TAKEOFF_OBJECTS_KEY_REQUIRED"));
    show();
    await press("Lire la feuille");
    expect(await screen.findByRole("link", { name: "Ajouter ma clé" })).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    expect(screen.queryByRole("button", { name: /^Lancer/ })).toBeNull();
  });

  it("se dit une fois, même quand c’est le carnet qui retient le prix", async () => {
    api.saveObjectBook.mockRejectedValue(LOST);
    api.fetchObjectBook.mockResolvedValue({ ...BOOK, revision: 0 });
    api.previewObjectReading.mockResolvedValue({ ...PREVIEW, bookRevision: 1 });
    show();
    await press("Lire la feuille");
    expect(await screen.findAllByRole("alert")).toHaveLength(1);
    api.saveObjectBook.mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: 1 }));
    await press("Réessayer");
    expect(await screen.findByText("4 €")).toBeVisible();
  });

  it("fait poser l’échelle sur la feuille, puis redonne le prix", async () => {
    api.previewObjectReading.mockRejectedValueOnce(refusal("TAKEOFF_OBJECTS_SCALE_REQUIRED"));
    traces.read.mockResolvedValue({ pages: [] });
    traces.edit.mockResolvedValue({ outcome: "applied", revision: 1 });
    show();
    await press("Lire la feuille");
    await press("Indiquer l’échelle");
    await frameFromKeyboard("Cote du plan");
    const length = await screen.findByLabelText("Longueur réelle de la cote");
    await press("Valider l’échelle");
    expect(length).toHaveAccessibleDescription("Saisissez une longueur réelle positive.");
    await userEvent.type(length, "1,50");
    await press("Valider l’échelle");
    expect(await screen.findByText("4 €")).toBeVisible();
    expect(traces.edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seen_revision: 0, page: expect.objectContaining({ plan_logical_id: KEY, plan_file_id: FILE, plan_content_sha256: SHA, page: 1 }),
      gestures: [expect.objectContaining({ type: "set_scale", length: 1.5, unit: "m", from: { x: 0.5, y: 0.5 } })] }));
  });
});

describe("ce qui change ailleurs, ou plus tard", () => {
  const RUNNING = reading({ state: "reading", tiles: [zone(0, "waiting"), zone(1, "waiting")], kinds: [], finishedAt: null });
  const TWO: ObjectSheet = { ...SHEET, pageCount: 2 };

  it("n’écrit pas sur une page la réponse d’une autre", async () => {
    const launched = later<ObjectReadingStatus>(), stopped = later<ObjectReadingStatus>();
    api.launchObjectReading.mockReturnValue(launched.answer);
    api.commandObjectReading.mockReturnValue(stopped.answer);
    show(TWO);
    await press("Lire la feuille");
    await press(/^Lancer/);
    await waitFor(() => expect(api.launchObjectReading).toHaveBeenCalled());
    act(() => plan.turn!(2));
    expect(await screen.findByRole("list", { name: "Sortes d’objets" })).toBeVisible();
    await act(async () => launched.give(RUNNING));
    expect(screen.getByRole("list", { name: "Sortes d’objets" })).toBeVisible();
    expect(screen.queryByRole("progressbar")).toBeNull();
    // The first page has it, and what is asked of it there stays there too.
    api.fetchSheetReading.mockImplementation(async (_project: string, at: { page: number }) => (at.page === 1 ? RUNNING : null));
    act(() => plan.turn!(1));
    await press("Arrêter");
    act(() => plan.turn!(2));
    await screen.findByRole("button", { name: "Lire la feuille" });
    await act(async () => stopped.give(reading({ state: "stopped", stopReason: "PERSON" })));
    expect(screen.getByRole("button", { name: "Lire la feuille" })).toBeEnabled();
    expect(screen.queryByText("La lecture a été arrêtée.")).toBeNull();
  });

  it("ne lance pas une feuille qu’un autre écran vient de faire lire : il montre sa lecture", async () => {
    show();
    await press("Lire la feuille");
    await screen.findByText("4 €");
    api.fetchSheetReading.mockResolvedValue(reading());
    await press(/^Lancer/);
    expect(await screen.findByRole("list", { name: "Objets trouvés" })).toBeVisible();
    expect(api.launchObjectReading).not.toHaveBeenCalled();
  });

  it("montre la lecture partie quand la réponse de son lancement s’est perdue", async () => {
    api.launchObjectReading.mockImplementation(async () => { api.fetchSheetReading.mockResolvedValue(RUNNING); throw LOST; });
    show();
    await press("Lire la feuille");
    await press(/^Lancer/);
    expect(await screen.findByRole("progressbar", { name: "Zones lues" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("oublie le plafond tapé avec le prix pour lequel il l’a été", async () => {
    show();
    await press("Lire la feuille");
    await userEvent.type(await screen.findByLabelText("Plafond"), "{Backspace}{Backspace}{Backspace}{Backspace}19");
    await press("Retour");
    await press("Lire la feuille");
    expect(await screen.findByLabelText("Plafond")).toHaveValue("6,20");
  });

  it("redonne le prix quand on masque une zone depuis le prix", async () => {
    show();
    await press("Lire la feuille");
    await screen.findByText("4 €");
    api.previewObjectReading.mockResolvedValue({ ...PREVIEW, bookRevision: 5, estimateEuroCents: 206 });
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    expect(await screen.findByText("Le prix sera recalculé.")).toBeVisible();
    expect(screen.queryByText("4 €")).toBeNull();
    await press("Terminé");
    expect(await screen.findByText("2,06 €")).toBeVisible();
    expect(api.saveObjectBook.mock.invocationCallOrder[0]).toBeLessThan(api.previewObjectReading.mock.invocationCallOrder[1]);
  });

  it("ne montre ni prix ni « Lancer » tant que ce qu’on vient de masquer n’est pas enregistré", async () => {
    show();
    await press("Lire la feuille");
    await screen.findByText("4 €");
    api.saveObjectBook.mockRejectedValue(LOST);
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    expect(await screen.findByRole("button", { name: "Réessayer" })).toBeVisible();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Lancer/ })).toBeNull();
    expect(screen.queryByText("4 €")).toBeNull();
    expect(screen.getByRole("button", { name: "Retour" })).toHaveTextContent("Retour");
    // Kept at last: the price is asked again by itself, for the book as it is now.
    api.saveObjectBook.mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: 5 }));
    api.previewObjectReading.mockClear().mockResolvedValue({ ...PREVIEW, bookRevision: 5, estimateEuroCents: 206 });
    await press("Réessayer");
    expect(await screen.findByText("2,06 €")).toBeVisible();
    expect(api.previewObjectReading).toHaveBeenCalledTimes(1);
    expect(api.launchObjectReading).not.toHaveBeenCalled();
    await press(/^Lancer/);
    expect(api.launchObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ bookRevision: 5, estimateEuroCents: 206 }));
  });

  it("redonne le prix d’une zone masquée pendant son calcul, sans parler d’un autre", async () => {
    const asked = later<ObjectReadingPreview>();
    api.previewObjectReading.mockReturnValueOnce(asked.answer).mockResolvedValue({ ...PREVIEW, bookRevision: 6, estimateEuroCents: 206 });
    show();
    await press("Lire la feuille");
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalledTimes(1));
    await frameFromKeyboard("Zone à masquer");
    await waitFor(() => expect(api.saveObjectBook).toHaveBeenCalledTimes(2));
    await press("Terminé");
    // Priced by the server between the two masks.
    await act(async () => asked.give({ ...PREVIEW, bookRevision: 5 }));
    expect(await screen.findByText("2,06 €")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ne donne pas le prix d’un carnet que l’écran ne montre pas : un collègue l’a changé", async () => {
    api.previewObjectReading.mockResolvedValue({ ...PREVIEW, bookRevision: 5 });
    show();
    await press("Lire la feuille");
    await press("Recharger le carnet");
    expect(await screen.findByRole("list", { name: "Sortes d’objets" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Lancer/ })).toBeNull();
  });

  it("n’offre pas de masquer pendant la lecture : on l’arrête, on masque, et elle ne reprend qu’une fois le masque enregistré", async () => {
    api.fetchSheetReading.mockResolvedValue(RUNNING);
    const stopped = reading({ state: "stopped", stopReason: "PERSON", tiles: [zone(0, "read"), zone(1, "waiting")] });
    api.commandObjectReading.mockImplementation(async () => { api.fetchSheetReading.mockResolvedValue(stopped); return stopped; });
    show();
    await screen.findByRole("progressbar");
    await press("Carnet");
    await screen.findByRole("list", { name: "Sortes d’objets" });
    expect(screen.queryByRole("button", { name: "Masquer une zone" })).toBeNull();
    await press("Résultat");
    await press("Arrêter");
    await screen.findByRole("button", { name: "Reprendre" });
    await press("Carnet");
    api.saveObjectBook.mockRejectedValue(LOST);
    await press("Masquer une zone");
    await frameFromKeyboard("Zone à masquer");
    await screen.findByRole("button", { name: "Réessayer" });
    await press("Résultat");
    api.commandObjectReading.mockClear().mockResolvedValue(RUNNING);
    await press("Reprendre");
    await screen.findByRole("button", { name: "Réessayer" });
    expect(screen.getAllByText(/^Le carnet n’est pas enregistré/)).toHaveLength(1);
    expect(api.commandObjectReading).not.toHaveBeenCalled();
    api.saveObjectBook.mockClear().mockImplementation(async (_project: string, book: ObjectBook) => ({ ...book, revision: 5 }));
    await press("Réessayer");
    await waitFor(() => expect(api.commandObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, READING, { action: "resume", payment: null }));
    expect(api.saveObjectBook.mock.invocationCallOrder[0]).toBeLessThan(api.commandObjectReading.mock.invocationCallOrder[0]);
  });

  describe("avec le temps", () => {
    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] }); });
    afterEach(() => { vi.useRealTimers(); });

    it("dit que le réseau est coupé et continue de suivre, au même rythme", async () => {
      api.fetchSheetReading.mockResolvedValue(RUNNING);
      show(SHEET, { retry: true });
      await screen.findByRole("progressbar");
      api.fetchSheetReading.mockRejectedValue(new TakeoffApiError("Impossible de suivre la lecture : vérifiez votre connexion.", 0, null, null));
      await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
      expect(await screen.findByText("Impossible de suivre la lecture : vérifiez votre connexion.")).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
      const cut = api.fetchSheetReading.mock.calls.length;
      expect(cut).toBeGreaterThan(10);
      api.fetchSheetReading.mockResolvedValue(reading());
      await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
      expect(await screen.findByRole("list", { name: "Objets trouvés" })).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("n’attend les dernières zones d’une lecture arrêtée que quelques minutes", async () => {
      const stopped = (minutes: number) => reading({ state: "stopped", stopReason: "PERSON", heldNanoUsd: 5, finishedAt: new Date(Date.now() - minutes * 60_000).toISOString() });
      api.fetchSheetReading.mockResolvedValue(stopped(1));
      const { unmount } = show();
      await screen.findByText("La lecture a été arrêtée.");
      await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
      expect(api.fetchSheetReading.mock.calls.length).toBeGreaterThan(2);
      unmount();
      api.fetchSheetReading.mockClear().mockResolvedValue(stopped(10));
      show();
      await screen.findByText("La lecture a été arrêtée.");
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(api.fetchSheetReading).toHaveBeenCalledTimes(1);
    });

    it("suit une lecture finie jusqu’à ce que ses repères soient sur les postes", async () => {
      const finishedAt = new Date().toISOString();
      api.fetchSheetReading.mockResolvedValue(reading({ finishedAt, kinds: [found("wc", "WC", { objects: 2, itemId: WC_POSTE, poste: "WC suspendus", toPropose: 2 })] }));
      show();
      await screen.findByRole("button", { name: "Proposer les repères" });
      api.fetchSheetReading.mockClear().mockResolvedValue(reading({ finishedAt }));
      await act(async () => { await vi.advanceTimersByTimeAsync(2_600); });
      expect(await screen.findByRole("link", { name: "Vérifier" })).toBeVisible();
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
      expect(api.fetchSheetReading).toHaveBeenCalledTimes(1);
    });
  });
});

describe("le résultat", () => {
  it("donne à chaque sorte la seule chose à faire : vérifier ses repères, ou lui trouver un poste", async () => {
    api.fetchSheetReading.mockResolvedValue(reading());
    postes.create.mockResolvedValue({ ok: true, itemId: id(9), answered: true });
    show();
    const rows = await screen.findByRole("list", { name: "Objets trouvés" });
    expect(screen.getByText("Rien vu : Évier.")).toBeVisible();
    // The first one with something left to do is open.
    expect(within(rows).getByRole("button", { name: /^WC.*2 à vérifier/ })).toHaveAttribute("aria-expanded", "true");
    const link = new URL(within(rows).getByRole("link", { name: "Vérifier" }).getAttribute("href")!, "http://local");
    expect(Object.fromEntries(link.searchParams)).toEqual({ poste: WC_POSTE, plan: KEY, lecture: JOB, page: "1" });
    expect(link.hash).toBe("#poste-detail-reperes");
    await userEvent.click(within(rows).getByRole("button", { name: /^Lavabo.*1 question.*Sans poste/ }));
    await press("Créer « Lavabo »");
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].kinds[1]).toMatchObject({ key: "lavabo", itemId: id(9) }));
    expect(postes.create).toHaveBeenCalledExactlyOnceWith(PROJECT, expect.objectContaining({ label: "Lavabo", unit: "u", jobId: JOB }));
  });

  it("met à la fin ce qui est vérifié, et ouvre la sorte d’un repère touché sur le plan", async () => {
    const mark = (key: string, rank: number) => ({ kind: key, point: { x: 0.1 * rank, y: 0.5 }, confidence: 1, doubt: null, tile: 0, rank });
    api.fetchSheetReading.mockResolvedValue(reading({ objects: [mark("wc", 1), mark("lavabo", 2)],
      kinds: [found("wc", "WC", { objects: 1, itemId: WC_POSTE, poste: "WC suspendus", checked: true }), found("lavabo", "Lavabo", { objects: 1, itemId: id(9), poste: "Lavabos", toCheck: 1 })] }));
    show();
    const rows = await screen.findByRole("list", { name: "Objets trouvés" }), names = () => within(rows).getAllByRole("button").map((row) => row.textContent);
    expect(names()).toEqual([expect.stringMatching(/Lavabo1 à vérifier · Lavabos1$/), expect.stringMatching(/WCVérifié · WC suspendus1$/)]);
    const [wc] = screen.getAllByTestId("object-point");
    fireEvent.pointerDown(wc, { clientX: 5, clientY: 5 });
    fireEvent.click(wc, { clientX: 5, clientY: 5 });
    expect(within(rows).getByRole("button", { name: /^WC|WCVérifié/ })).toHaveAttribute("aria-expanded", "true");
    expect(within(rows).getByRole("link", { name: "Voir" })).toBeVisible();
  });

  it("met une sorte dans le seul poste qui porte son nom, même au pluriel", async () => {
    postes.items = [{ id: id(8), label: "Lavabos", expectedUnit: "u" }, { id: WC_POSTE, label: "WC suspendus", expectedUnit: "u" }];
    api.fetchSheetReading.mockResolvedValue(reading({ kinds: [found("lavabo", "Lavabo", { objects: 3, toPropose: 3, held: "no_poste" })] }));
    show();
    await press("Mettre dans « Lavabos »");
    await waitFor(() => expect(api.saveObjectBook.mock.lastCall![1].kinds[1]).toMatchObject({ key: "lavabo", itemId: id(8) }));
    expect(postes.create).not.toHaveBeenCalled();
  });

  it("compte et montre comme non lues les zones qu’une lecture arrêtée n’a pas atteintes", async () => {
    api.fetchSheetReading.mockResolvedValue(reading({ state: "stopped", stopReason: "PERSON", costNanoUsd: 1_080_000_000, heldNanoUsd: 900_000_000,
      tiles: [zone(0, "unread"), zone(1, "waiting"), zone(2, "read")], kinds: [found("wc", "WC", { objects: 2, held: "no_poste" }), found("evier", "Évier")] }));
    const { container } = show();
    await press("2 zones non lues");
    expect(plan.bring).toHaveBeenLastCalledWith({ x0: 0, y0: 0, x1: 0.5, y1: 1 }, { share: PLAN_BRING.zoneShare });
    expect([...container.querySelectorAll("[data-zone]")].map((at) => at.getAttribute("data-zone"))).toEqual(["shown", "waiting"]);
    await press("2 zones non lues");
    expect(plan.bring).toHaveBeenLastCalledWith({ x0: 0.5, y0: 0, x1: 1, y1: 1 }, { share: PLAN_BRING.zoneShare });
    expect(screen.getByText("Rien vu dans les zones lues : Évier.")).toBeVisible();
    // What was on its way is not a cost yet.
    expect(screen.getByText("Coût : 1,00 € pour l’instant")).toBeVisible();
  });

  it("dit les zones non lues, les montre et les fait relire, sans jamais les dire vides", async () => {
    api.fetchSheetReading.mockResolvedValue(reading({ tiles: [zone(0, "read"), zone(1, "unread")], kinds: [found("wc", "WC", { objects: 2, held: "no_poste" }), found("evier", "Évier")] }));
    api.commandObjectReading.mockResolvedValue(reading({ state: "reading", tiles: [zone(0, "read"), zone(1, "waiting")] }));
    show();
    await press("1 zone non lue");
    expect(plan.bring).toHaveBeenCalledWith({ x0: 0.5, y0: 0, x1: 1, y1: 1 }, { share: PLAN_BRING.zoneShare });
    expect(screen.queryByText("Rien vu : Évier.")).toBeNull();
    await press("Relire · 0,93 €");
    expect(api.commandObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, READING, { action: "reread", tiles: [1], payment: null });
    expect(await screen.findByRole("progressbar")).toBeVisible();
  });

  it("reprend une lecture arrivée à son plafond avec un nouveau plafond confirmé", async () => {
    api.fetchSheetReading.mockResolvedValue(reading({ state: "stopped", stopReason: "BUDGET_EXHAUSTED", tiles: [zone(0, "read"), zone(1, "waiting")] }));
    api.commandObjectReading.mockResolvedValue(reading({ state: "reading", tiles: [zone(0, "read"), zone(1, "waiting")] }));
    show();
    expect(await screen.findByText("Le plafond est atteint.")).toBeVisible();
    await press("Relever le plafond");
    // Its own price: the affaire's book may have changed since, or no longer count anything.
    expect(api.previewObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, { planFileId: FILE, page: 1, readingId: READING });
    // One zone cost 1,85 €, the other should too; the margin of a whole sheet comes with it.
    expect((await screen.findByText("Encore environ")).parentElement).toHaveTextContent("Encore environ 1,85 €");
    expect(screen.getByText("Dont 1,85 € déjà comptés.")).toBeVisible();
    const ceiling = screen.getByLabelText("Nouveau plafond");
    expect(ceiling).toHaveValue("6,00");
    expect(api.commandObjectReading).not.toHaveBeenCalled();
    await userEvent.clear(ceiling);
    await userEvent.type(ceiling, "9");
    await press("Reprendre, 9,00 € au plus");
    expect(api.commandObjectReading).toHaveBeenCalledExactlyOnceWith(PROJECT, READING, { action: "resume", payment: { expectedConnectionId: id(7), ceilingEuroCents: 900 } });
    expect(await screen.findByRole("progressbar")).toBeVisible();
  });

  it.each([
    ["reprend", { state: "stopped" as const, stopReason: "PERSON" as const, tiles: [zone(0, "read"), zone(1, "waiting")] }, "Reprendre", { action: "resume" }, "6,00"],
    ["relit", { tiles: [zone(0, "read"), zone(1, "unread")] }, /^Relire/, { action: "reread", tiles: [1] }, "5,00"],
  ])("%s la même lecture avec une autre clé, son prix confirmé, sans en lancer une autre", async (_does, state, name, asked, most) => {
    api.fetchSheetReading.mockResolvedValue(reading(state));
    api.commandObjectReading.mockRejectedValueOnce(REPLACED).mockResolvedValue(reading({ state: "reading", tiles: [zone(0, "read"), zone(1, "waiting")] }));
    show();
    await press(name);
    await press("Voir le nouveau prix");
    await screen.findByLabelText(/lafond$/);
    expect(screen.queryByRole("button", { name: /^Lancer/ })).toBeNull();
    expect(await screen.findByLabelText("Nouveau plafond")).toHaveValue(most);
    await press(new RegExp(`${most} € au plus$`));
    await waitFor(() => expect(api.commandObjectReading).toHaveBeenLastCalledWith(PROJECT, READING, { ...asked, payment: { expectedConnectionId: id(7), ceilingEuroCents: Number.parseInt(most, 10) * 100 } }));
    expect(await screen.findByRole("progressbar")).toBeVisible();
    expect(api.launchObjectReading).not.toHaveBeenCalled();
  });

  it("demande le prix de la nouvelle clé dès « Reprendre » quand l’ancienne a été refusée", async () => {
    api.fetchSheetReading.mockResolvedValue(reading({ state: "stopped", stopReason: "KEY_REFUSED", tiles: [zone(0, "read"), zone(1, "waiting")] }));
    show();
    await press("Reprendre");
    expect(await screen.findByLabelText("Nouveau plafond")).toBeVisible();
    expect(api.commandObjectReading).not.toHaveBeenCalled();
  });

  it("laisse un collègue la suivre sans lui offrir de la payer", async () => {
    api.fetchSheetReading.mockResolvedValue(reading({ mine: false, state: "stopped", stopReason: "KEY_EMPTY", tiles: [zone(0, "unread"), zone(1, "waiting")] }));
    show({ ...SHEET, canWrite: false });
    expect(await screen.findByText(/^La lecture a été arrêtée/)).toBeVisible();
    for (const name of [/^Reprendre/, /^Relire/, "Masquer une zone"]) expect(screen.queryByRole("button", { name })).toBeNull();
    // Not a zone was read: nothing is said of what was not seen, nor of a key that is not theirs.
    for (const words of [/^Coût/, /^Rien vu/, /votre compte/i]) expect(screen.queryByText(words)).toBeNull();
    await press("Carnet");
    expect(await screen.findByRole("checkbox", { name: "Compter WC" })).toBeDisabled();
    expect(screen.queryByText("Montrez-en un")).toBeNull();
    expect(screen.queryByRole("button", { name: /la feuille$/ })).toBeNull();
  });
});

describe("un plan jamais ouvert", () => {
  const plans = (...found: object[]) => vi.stubGlobal("fetch", vi.fn(async (_address: string, asked?: RequestInit) => (asked?.method === "POST" ? opened(asked) : Response.json({ ok: true, data: { offered: true, plans: found } }))));
  const opened = vi.fn<(asked: RequestInit) => Response>(() => Response.json({ ok: true, data: { job_id: JOB, plan_key: KEY, answer_count: 1, replayed: false } }));
  const entry = { plan_file_id: FILE, plan_key: KEY, name: "Plan fictif.pdf", page_count: 1, pages: null, state: "open", job_id: null, reason: null };
  afterEach(() => vi.unstubAllGlobals());

  it("s’ouvre d’un seul geste, gratuit", async () => {
    plans(entry);
    show({ ...SHEET, plan: null });
    await press("Ouvrir ce plan");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(api.fetchObjectBook).not.toHaveBeenCalled();
  });

  it("dit ce qui le retient, et où le régler", async () => {
    plans({ ...entry, state: "unavailable", reason: "Ce plan n’est pas confirmé." });
    show({ ...SHEET, plan: null });
    expect(await screen.findByText("Ce plan n’est pas confirmé.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Paramètres du métré" })).toHaveAttribute("href", `/dashboard/affaires/${PROJECT}?view=takeoff&metreOptions=1#metre`);
    expect(screen.queryByRole("button", { name: "Ouvrir ce plan" })).toBeNull();
  });
});
