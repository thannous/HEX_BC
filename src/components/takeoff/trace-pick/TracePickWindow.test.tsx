import { webcrypto } from "node:crypto";
import { createRef } from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  at, card, COLLEAGUE, double, frame, ITEM, mount, OTHER_ITEM, OTHER_ITEM_LABEL, page, PLAN, PROJECT, setUpHandMeasuresTests, tap, trace,
} from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { desktopProposalTools } from "@/lib/webmcp/desktop-tools";
import { TakeoffBrowserToolsEnabledContext } from "../takeoff-tool-view";
import { PipeProposalLayer } from "../item-detail/PipeProposalLayer";
import { SharedBandsScope } from "@/components/takeoff/shared-bands/SharedBandsScope";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { HAND_MEASURE_SENTENCES } from "@/lib/takeoff/plan-traces/hand-measures";

import { TracePickWindow, type TracePickDone } from "./TracePickWindow";

type Facts = { refusal: string | null; entry: { quantity: number; unit: string } | null; revision: number; answerId?: string | null };
type Outcome = { kind: "applied" } | { kind: "entryChanged"; facts: Facts } | { kind: "answerChanged"; facts: Facts } | { kind: "tracesChanged" }
  | { kind: "refused"; message: string };
const entry = vi.hoisted(() => ({
  read: vi.fn<(...args: unknown[]) => Promise<Facts>>(async () => ({ refusal: null, entry: null, revision: 0 })),
  retain: vi.fn<(...args: unknown[]) => Promise<Outcome>>(async () => ({ kind: "applied" })),
}));
vi.mock("@/lib/takeoff/plan-traces/trace-pick-retain", () => ({ readTracePickEntry: entry.read, retainTracePick: entry.retain }));
const creation = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("./createTracePickPoste", () => ({ createTracePickPoste: creation.create }));
const rights = vi.hoisted(() => ({ allowed: vi.fn<(...args: unknown[]) => Promise<{ allowed: boolean }>>(async () => ({ allowed: true })) }));
vi.mock("@/lib/takeoff/manual-poste-client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/manual-poste-client")>(), readManualPosteAllowed: rights.allowed }));

// Fictional postes of a fictional list: three in metres (one « non trouvé » on its plan, shown in no table), one counted.
const NEW_ITEM = "d0000000-0000-4000-8000-000000000009";
const NOT_FOUND_ITEM = "d0000000-0000-4000-8000-000000000007";
const list = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/components/takeoff/AddManualPosteDialog", () => ({ fetchItemListSnapshot: list.read }));
const items = [
  { id: ITEM, label: "Réseau EF fictif", sections: [{ id: "s1", title: "Plomberie" }], expectedUnit: "m" },
  { id: OTHER_ITEM, label: OTHER_ITEM_LABEL, sections: [{ id: "s1", title: "Plomberie" }], expectedUnit: "m" },
  { id: "d0000000-0000-4000-8000-000000000005", label: "Robinet fictif", sections: [], expectedUnit: "u" },
  { id: NOT_FOUND_ITEM, label: "Réseau non trouvé fictif", sections: [], expectedUnit: "ml" },
];

setUpHandMeasuresTests();

beforeEach(() => {
  window.localStorage.clear();
  entry.read.mockReset().mockResolvedValue({ refusal: null, entry: null, revision: 0 });
  entry.retain.mockReset().mockResolvedValue({ kind: "applied" });
  creation.create.mockReset();
  rights.allowed.mockReset().mockResolvedValue({ allowed: true });
  list.read.mockReset().mockResolvedValue({ canWrite: true, current: { revision: 3, items } });
});

/** The detail with the tool: a stroke of 3,53 m laid and finished, the window open. */
async function traceAndFinish(options: { unit?: string; before?: (reads: number) => void; pages?: ReturnType<typeof page>[];
  bands?: boolean } = {}) {
  const { state, client } = double({ pages: options.pages ?? [page()] });
  const onDone = vi.fn<(done: TracePickDone) => void>();
  const window_ = <TracePickWindow projectId={PROJECT} planName="Plomberie fictive" planKey="plan-rdc" canReview createJob="job-rdc"
    onDone={onDone} />;
  mount(client, { target: { itemId: ITEM, unit: options.unit ?? "m", plan: PLAN },
    children: options.bands ? <SharedBandsScope projectId={PROJECT} sheet={{ planContentSha256: PLAN.contentSha256, page: 1 }}
      suggestedName="Z1" canEdit>{window_}</SharedBandsScope> : window_ });
  const tool = await screen.findByRole("button", { name: "Tracer puis choisir" });
  options.before?.(state.reads);
  fireEvent.click(tool);
  await waitFor(() => expect(screen.getByRole("button", { name: "Tracer puis choisir" })).toHaveAttribute("aria-pressed", "true"));
  tap(100, 100);
  tap(300, 100);
  fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
  const dialog = await screen.findByRole("dialog", { name: "Longueur tracée : 3,53 m" });
  return { state, client, onDone, dialog };
}

describe("« Tracer puis choisir »", () => {
  it("writes nothing before the choice, offers the postes in metres, the first chosen, and announces what « Ajouter et retenir » retains", async () => {
    const { state, dialog } = await traceAndFinish();
    expect(state.commands).toHaveLength(0);
    expect(within(dialog).getByText("Rien n’est enregistré avant votre choix.")).toBeInTheDocument();
    const radios = await within(dialog).findAllByRole("radio");
    expect(radios.map((radio) => radio.closest("label")?.textContent))
      .toEqual(["Réseau EF fictif (m)", `${OTHER_ITEM_LABEL} (m)`, "Réseau non trouvé fictif (ml)"]);
    expect(radios[0]).toBeChecked();
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m (1 tracé sur ce plan)"));
    expect(entry.read).toHaveBeenCalledWith("e0000000-0000-4000-8000-000000000001", ITEM, "plan-rdc", true);
  });

  it("« Ajouter » lays the tracé for the poste chosen, then says so", async () => {
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click((await within(dialog).findAllByRole("radio"))[1]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: OTHER_ITEM, label: OTHER_ITEM_LABEL, created: false, retained: null }));
    expect(state.commands).toHaveLength(1);
    expect(state.commands[0]!.gestures[0]).toMatchObject({ type: "add", item_id: OTHER_ITEM, kind: "length", origin: "hand",
      points: [at(100, 100), at(300, 100)] });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(entry.retain).not.toHaveBeenCalled();
  });

  it("« Ajouter et retenir » lays it, reads the total again, and writes the entry announced", async () => {
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ajouter et retenir" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: ITEM, label: "Réseau EF fictif", created: false, retained: "3,53 m" }));
    expect(state.commands).toHaveLength(1);
    expect(entry.retain).toHaveBeenCalledWith("e0000000-0000-4000-8000-000000000001", expect.objectContaining({ itemId: ITEM,
      planKey: "plan-rdc", quantity: 3.53, unit: "m", note: expect.stringContaining("1 tracé"), seenRevision: 0,
      traces: { plan_content_sha256: PLAN.contentSha256, pages: [{ page: 1, revision: 3 }],
        totals: [{ item_id: ITEM, measure: "length", total: expect.closeTo(3.5278, 3) }] } }));
  });

  it("« Ajouter et retenir » on a poste that already has tracés on this plan announces and writes their total with the new one", async () => {
    const pages = [page({ traces: [trace(1, [at(100, 300), at(300, 300)]), trace(2, [at(100, 400), at(300, 400)])] })];
    const { onDone, dialog } = await traceAndFinish({ pages });
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 10,58 m (3 tracés sur ce plan)"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter et retenir" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: ITEM, label: "Réseau EF fictif", created: false, retained: "10,58 m" }));
    expect(entry.retain).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ quantity: 10.58,
      note: expect.stringContaining("3 tracés"),
      traces: expect.objectContaining({ totals: [{ item_id: ITEM, measure: "length", total: expect.closeTo(10.5833, 3) }] }) }));
  });

  it("offers a poste of the affaire's list that no table line shows (« non trouvé »)", async () => {
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(await within(dialog).findByRole("radio", { name: /Réseau non trouvé fictif/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ itemId: NOT_FOUND_ITEM })));
    expect(state.commands[0]!.gestures[0]).toMatchObject({ item_id: NOT_FOUND_ITEM });
  });

  it("« Réessayer de retenir » reads the tracés as saved again: a read that failed after the tracé was laid is not the total", async () => {
    const { client, onDone, dialog } = await traceAndFinish();
    // The tracé is laid, the read that follows fails, then the first retry's read fails too; the second one reads it.
    vi.mocked(client.read).mockRejectedValueOnce(new Error("Réseau fictif indisponible"))
      .mockRejectedValueOnce(new Error("Réseau fictif indisponible"));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel")).toHaveTextContent("Tracé ajouté à « Réseau EF fictif », mais rien n’est retenu");
    expect(entry.retain).not.toHaveBeenCalled();
    const reads = vi.mocked(client.read).mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Réessayer de retenir" }));
    await waitFor(() => expect(vi.mocked(client.read).mock.calls.length).toBe(reads + 1));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Réessayer de retenir" })).toBeEnabled());
    expect(entry.retain).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Réessayer de retenir" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: ITEM, label: "Réseau EF fictif", created: false, retained: "3,53 m" }));
    expect(entry.retain).toHaveBeenCalledTimes(1);
    expect(entry.retain).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ quantity: 3.53, seenRevision: 0 }));
  });

  it("writes nothing on another answer than the one shown when the total was offered, names it, and asks the gesture again", async () => {
    const SHOWN = "a0000000-0000-4000-8000-000000000001";
    const NEWER = "a0000000-0000-4000-8000-000000000002";
    entry.read.mockResolvedValue({ refusal: null, entry: null, revision: 0, answerId: SHOWN });
    entry.retain.mockResolvedValueOnce({ kind: "answerChanged", facts: { refusal: null, entry: null, revision: 0, answerId: NEWER } });
    const { onDone, dialog } = await traceAndFinish();
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel")).toHaveTextContent(
      "Tracé ajouté à « Réseau EF fictif ». Une nouvelle réponse de l’analyse vise ce poste sur ce plan depuis l’annonce");
    expect(entry.retain).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ seenAnswerId: SHOWN }));
    expect(onDone).not.toHaveBeenCalled();
    // The member's new gesture goes to the answer now shown (the database still refuses one of another copy).
    fireEvent.click(within(dialog).getByRole("button", { name: "Retenir 3,53 m" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ retained: "3,53 m" })));
    expect(entry.retain).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ seenAnswerId: NEWER }));
  });

  it("never replaces unseen an entry saved meanwhile: it asks to replace it, then writes under the revision now shown", async () => {
    entry.retain.mockResolvedValueOnce({ kind: "entryChanged", facts: { refusal: null, entry: { quantity: 18, unit: "m" }, revision: 4 } });
    const { onDone, dialog } = await traceAndFinish();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel")).toHaveTextContent(
      "Tracé ajouté à « Réseau EF fictif ». Une saisie de 18,00 m a été enregistrée entre-temps sur ce plan : rien n’est encore retenu. "
      + "Remplacer la saisie de 18,00 m par 3,53 m ?");
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remplacer la saisie" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ retained: "3,53 m" })));
    expect(entry.retain).toHaveBeenCalledTimes(2);
    expect(entry.retain.mock.calls[1]![1]).toMatchObject({ seenRevision: 4, quantity: 3.53 });
  });

  it("offers the new total when the tracés changed before the entry was written, and writes it only on a new gesture", async () => {
    const { state, onDone, dialog } = await traceAndFinish();
    // A colleague's tracé of the same poste on another page, saved between the read and the write: the server refuses.
    entry.retain.mockImplementationOnce(async () => {
      state.pages.push(page({ page: 2, revision: 1, traces: [trace(9, [at(100, 100), at(300, 100)], { createdBy: COLLEAGUE })] }));
      return { kind: "tracesChanged" };
    });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel"))
      .toHaveTextContent("Les tracés de ce plan ont changé pendant l’enregistrement : rien n’est encore retenu.");
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retenir 7,06 m" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ retained: "7,06 m" })));
    expect(entry.retain.mock.calls[1]![1]).toMatchObject({ quantity: 7.06,
      traces: expect.objectContaining({ pages: [{ page: 1, revision: 3 }, { page: 2, revision: 1 }] }) });
  });

  it("reads the shared bands again before writing: changed in another tab since the click, nothing is written, the new total offered", async () => {
    const { onDone, dialog } = await traceAndFinish({ bands: true });
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m"));
    // Another tab declares a band over the right half of the stroke, counted on Z2: stored, this screen not told.
    entry.retain.mockClear();
    window.localStorage.setItem(`mergeone.bandes-communes.v1.${PROJECT}`, JSON.stringify({ version: 1, sheetNames: {}, bands: [{
      id: "b1000000-0000-4000-8000-000000000001", counted: 1, createdAt: "2026-12-09T09:00:00.000Z",
      sides: [{ name: "Z1", key: `${PLAN.contentSha256}#1`, outline: [{ x: 0.2, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0.2, y: 1 }] },
        { name: "Z2", key: null, outline: null }] }] }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel"))
      .toHaveTextContent("Le total de ce poste sur ce plan a changé depuis l’annonce : rien n’est encore retenu.");
    expect(entry.retain).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retenir 1,76 m" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ retained: "1,76 m" })));
    // Written under the bands read then, named for the server to derive the same net.
    expect(entry.retain.mock.calls[0]![1]).toMatchObject({ quantity: 1.76, traces: expect.objectContaining({
      bands: [expect.objectContaining({ page: 1, zones: [expect.objectContaining({ countedOn: "Z2" })] })] }) });
    expect((entry.retain.mock.calls[0]![1] as { traces: { totals: Array<{ total: number }> } }).traces.totals[0]!.total).toBeCloseTo(1.7639, 3);
  });

  it("offers the total read once the tracé is laid when another tracé came meanwhile, never the one announced", async () => {
    const { state, onDone, dialog } = await traceAndFinish();
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m"));
    state.pages.push(page({ page: 2, revision: 1, traces: [trace(9, [at(100, 100), at(300, 100)], { createdBy: COLLEAGUE })] }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter et retenir" }));
    expect(await within(dialog).findByTestId("tracer-choisir-partiel"))
      .toHaveTextContent("Le total de ce poste sur ce plan a changé depuis l’annonce : rien n’est encore retenu.");
    expect(entry.retain).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retenir 7,06 m" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ retained: "7,06 m" })));
  });

  it("offers « Ajouter » alone, with why, where the poste's entry is refused on this plan", async () => {
    entry.read.mockResolvedValue({ refusal: HAND_MEASURE_SENTENCES.noReading, entry: null, revision: 0 });
    const { dialog } = await traceAndFinish();
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent(HAND_MEASURE_SENTENCES.noReading));
    expect(within(dialog).getByRole("button", { name: "Ajouter" })).toBeEnabled();
    expect(within(dialog).queryByRole("button", { name: /retenir/ })).not.toBeInTheDocument();
  });

  it("says a tracé refused and keeps the stroke for another choice", async () => {
    const { state, dialog } = await traceAndFinish();
    state.answer = async () => { throw new TakeoffApiError("Ce poste ne reçoit plus de tracé sur ce plan.", 409, null, null); };
    fireEvent.click(within(dialog).getByRole("button", { name: "Ajouter" }));
    expect(await within(dialog).findByTestId("tracer-choisir-erreur")).toHaveTextContent("Ce poste ne reçoit plus de tracé sur ce plan.");
    expect(screen.getByRole("dialog", { name: "Longueur tracée : 3,53 m" })).toBeInTheDocument();
  });

  it("erases on Escape or « Effacer », writing nothing, and « Rétablir » brings the stroke back", async () => {
    const user = userEvent.setup();
    const { state } = await traceAndFinish();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(state.commands).toHaveLength(0);
    expect(screen.getByTestId("tracer-choisir-efface")).toHaveTextContent("Tracé effacé.");
    fireEvent.click(within(card()).getByRole("button", { name: "Rétablir" }));
    const again = await screen.findByRole("dialog", { name: "Longueur tracée : 3,53 m" });
    fireEvent.click(within(again).getByRole("button", { name: "Effacer" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(state.commands).toHaveLength(0);
  });

  it("creates a poste named after the label beside the tracé and in its unit, then « Créer et retenir » retains it", async () => {
    creation.create.mockResolvedValue({ ok: true, itemId: NEW_ITEM, answered: true });
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    expect(within(dialog).getByRole("radio", { name: "m" })).toBeChecked();
    expect(within(dialog).getByRole("radio", { name: "ml" })).not.toBeChecked();
    expect(within(dialog).getByLabelText("Désignation du poste")).toHaveAttribute("placeholder", "Désignation de l’ouvrage");
    fireEvent.change(within(dialog).getByLabelText("Désignation du poste"), { target: { value: "Évacuation fictive" } });
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m (1 tracé sur ce plan)"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer et retenir" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: NEW_ITEM, label: "Évacuation fictive", created: true, retained: "3,53 m" }));
    expect(creation.create).toHaveBeenCalledWith("e0000000-0000-4000-8000-000000000001", expect.objectContaining({ label: "Évacuation fictive",
      unit: "m", jobId: "job-rdc" }));
    expect(state.commands[0]!.gestures[0]).toMatchObject({ item_id: NEW_ITEM });
    expect(entry.retain).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ itemId: NEW_ITEM, quantity: 3.53 }));
  });

  it("says a poste created whose tracé was refused, and « Réessayer » lays it there without creating it twice", async () => {
    creation.create.mockResolvedValue({ ok: true, itemId: NEW_ITEM, answered: true });
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    fireEvent.change(within(dialog).getByLabelText("Désignation du poste"), { target: { value: "Évacuation fictive" } });
    state.answer = async () => { throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null); };
    fireEvent.click(await within(dialog).findByRole("button", { name: "Créer" }));
    expect(await within(dialog).findByTestId("tracer-choisir-erreur"))
      .toHaveTextContent("Le poste « Évacuation fictive » est créé, mais le tracé n’y est pas ajouté");
    state.answer = null;
    fireEvent.click(within(dialog).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: NEW_ITEM, label: "Évacuation fictive", created: true, retained: null }));
    expect(creation.create).toHaveBeenCalledTimes(1);
    // The same command sent again: never twice the tracé.
    expect(state.commands.map((command) => command.intent_key)).toEqual([state.commands[0]!.intent_key, state.commands[0]!.intent_key]);
  });

  it("is offered on a poste whose unit the hand measures do not serve, reading the plan's tracés only once asked", async () => {
    const before = vi.fn();
    const { state, dialog } = await traceAndFinish({ unit: "u", before });
    expect(before).toHaveBeenCalledWith(0);
    expect(state.reads).toBe(1);
    expect(await within(dialog).findAllByRole("radio")).toHaveLength(3);
  });

  it("resumes a creation the server accepted but could not read back under the same intention, creating one poste", async () => {
    creation.create.mockResolvedValueOnce({ ok: false, decided: false, written: "accepted",
      message: "Le poste est ajouté à la liste, mais il n’a pas pu être relu. Réessayez : il ne sera pas créé deux fois." })
      .mockResolvedValueOnce({ ok: true, itemId: NEW_ITEM, answered: false });
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    fireEvent.change(within(dialog).getByLabelText("Désignation du poste"), { target: { value: "Évacuation fictive" } });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Créer" }));
    expect(await within(dialog).findByTestId("tracer-choisir-erreur")).toHaveTextContent("il ne sera pas créé deux fois");
    // The same poste, then: its name and unit are no longer changed.
    expect(within(dialog).getByLabelText("Désignation du poste")).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ itemId: NEW_ITEM, label: "Évacuation fictive", created: true, retained: null }));
    const [first, second] = creation.create.mock.calls.map((call) => call[1] as { intentKey: string; written: string | null; jobId: string | null });
    expect(second).toMatchObject({ intentKey: first!.intentKey, written: "accepted", jobId: first!.jobId });
    expect(state.commands[0]!.gestures[0]).toMatchObject({ item_id: NEW_ITEM });
  });

  it("closed after a creation whose tracé was refused, says the poste created without it, and « Rétablir » lays it there", async () => {
    creation.create.mockResolvedValue({ ok: true, itemId: NEW_ITEM, answered: true });
    const { state, onDone, dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    fireEvent.change(within(dialog).getByLabelText("Désignation du poste"), { target: { value: "Évacuation fictive" } });
    state.answer = async () => { throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null); };
    fireEvent.click(await within(dialog).findByRole("button", { name: "Créer" }));
    await within(dialog).findByTestId("tracer-choisir-erreur");
    fireEvent.click(within(dialog).getByRole("button", { name: "Effacer" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onDone).toHaveBeenCalledWith({ itemId: NEW_ITEM, label: "Évacuation fictive", created: true, retained: null, attached: false });
    state.answer = null;
    fireEvent.click(within(card()).getByRole("button", { name: "Rétablir" }));
    const again = await screen.findByRole("dialog", { name: "Longueur tracée : 3,53 m" });
    expect(within(again).getByText("Le poste « Évacuation fictive » est créé : « Créer » y ajoute le tracé.")).toBeInTheDocument();
    fireEvent.click(within(again).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(onDone).toHaveBeenLastCalledWith({ itemId: NEW_ITEM, label: "Évacuation fictive", created: true, retained: null }));
    expect(creation.create).toHaveBeenCalledTimes(1);
    expect(state.commands.at(-1)!.gestures[0]).toMatchObject({ item_id: NEW_ITEM });
  });

  it("keeps « Créer » off until the analysis's answer is read, and offers to read it again when the read fails", async () => {
    let answer: (value: { allowed: boolean }) => void = () => undefined;
    rights.allowed.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    const { dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    fireEvent.change(within(dialog).getByLabelText("Désignation du poste"), { target: { value: "Évacuation fictive" } });
    expect(within(dialog).getByRole("button", { name: "Créer" })).toBeDisabled();
    rights.allowed.mockRejectedValueOnce(new Error("Réseau coupé (fictif)."));
    answer({ allowed: true });
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Créer" })).toBeEnabled());
  });

  it("asks the analysis again after a failed read, « Créer » off meanwhile", async () => {
    rights.allowed.mockRejectedValueOnce(new Error("Réseau coupé (fictif)."));
    const { dialog } = await traceAndFinish();
    fireEvent.click(within(dialog).getByRole("button", { name: "Créer un poste…" }));
    expect(await within(dialog).findByTestId("tracer-choisir-analyse")).toHaveTextContent("L’analyse du plan n’a pas pu être lue");
    expect(within(dialog).getByRole("button", { name: "Créer" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Relire l’analyse" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Créer" })).toBeEnabled());
    expect(rights.allowed).toHaveBeenCalledTimes(2);
  });

  it("reads a page with no tracé yet before the first stroke: its value is known, and « … et retenir » offered", async () => {
    const { state, dialog } = await traceAndFinish({ pages: [] });
    expect(state.probes).toEqual([1]);
    await waitFor(() => expect(within(dialog).getByTestId("tracer-choisir-retenir")).toHaveTextContent("Retenir 3,53 m (1 tracé sur ce plan)"));
    expect(state.commands).toHaveLength(0);
  });
});

describe("« Tracer puis choisir » on a page without a scale", () => {
  it("asks the scale first, never tracing without one", async () => {
    const { state, client } = double({ pages: [] });
    state.probeScale = null;
    mount(client, { target: { itemId: ITEM, unit: "m", plan: PLAN },
      children: <TracePickWindow projectId="e0000000-0000-4000-8000-000000000001" planName="Plomberie fictive" planKey="plan-rdc"
        canReview createJob="job-rdc" onDone={() => undefined} /> });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer puis choisir" }));
    await waitFor(() => expect(state.probes).toEqual([1]));
    await waitFor(() => expect(card()).toHaveTextContent("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue."));
    expect(within(card()).queryByRole("button", { name: "Tracer sans échelle" })).not.toBeInTheDocument();
    expect(state.commands).toHaveLength(0);
  });
});

describe("Tracé de conduite proposé", () => {
  it("explique l’absence de repère sur un scan et refuse une demande tardive pour une page démontée", async () => {
    const { client, state } = double({ pages: [page()] });
    const shown = frame({ overlay: document.body, printedLabels: async () => ({ status: "none", reason: "no_text" }) });
    const view = mount(client, { frame: shown, children: <TakeoffBrowserToolsEnabledContext.Provider value>
      <PipeProposalLayer frame={shown} /></TakeoffBrowserToolsEnabledContext.Provider> });
    const tool = desktopProposalTools().find(t => t.name === "proposer_trace_conduite")!;
    const context = { signal: new AbortController().signal };
    await act(async () => { expect(await tool.execute({ dn: 20 }, context)).toEqual({ recherche_demandee: true, troncons: 0, message: "Aucun repère textuel lisible sur cette page." }); });
    expect(await screen.findByText("Aucun repère textuel lisible sur cette page.")).toBeVisible();
    expect(state.commands).toHaveLength(0);
    view.unmount();
    const before = vi.mocked(shown.drawnStrokes!).mock.calls.length;
    expect(await tool.execute({ dn: 20 }, context)).toHaveProperty("erreur");
    expect(shown.drawnStrokes).toHaveBeenCalledTimes(before);
  });

  it("laisse la sélection active si elle est demandée pendant une recherche entre repères", async () => {
    const { client, state } = double({ pages: [page()] });
    const pause = Promise.withResolvers<void>();
    const shown = frame({ overlay: document.body, printedLabels: async () => {
      await pause.promise;
      return { status: "read", labels: [], lines: [] };
    } });
    vi.stubGlobal("Worker", class {
      onmessage?: (event: unknown) => void;
      postMessage() {
        queueMicrotask(() => this.onmessage?.({ data: [{ dn: 25, network: "EF", points: [at(100, 100), at(300, 100)],
          proof: [{ text: "EF DN25", box: { x0: 0.1, y0: 0.2, x1: 0.17, y1: 0.22 } }], constraintLabels: [] }] }));
      }
      terminate() {}
    });
    try {
      const layer = (current: typeof shown) => <TakeoffBrowserToolsEnabledContext.Provider value>
        <PipeProposalLayer frame={current} /></TakeoffBrowserToolsEnabledContext.Provider>;
      const view = mount(client, { frame: shown, children: layer(shown) });
      const tool = desktopProposalTools().find(t => t.name === "proposer_trace_conduite")!;
      const leaveSelection = vi.fn();
      let response!: ReturnType<typeof tool.execute>;
      act(() => { response = tool.execute({ dn: 25, entre_reperes: true }, { signal: new AbortController().signal }); });
      view.update({ children: layer({ ...shown, leaveSelection }) });
      await act(async () => {
        pause.resolve();
        await expect(response).resolves.toMatchObject({ troncons: 1 });
      });
      expect(leaveSelection).not.toHaveBeenCalled();
      expect(screen.queryByText(/Pointez le départ A/)).toBeNull();
      fireEvent.click(await screen.findByRole("button", { name: "Délimiter entre A et B" }));
      expect(leaveSelection).toHaveBeenCalledOnce();
      expect(state.commands).toHaveLength(0);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each(["Appliquer au plan", "Retenir au métré"])("vérifie la preuve et confirme %s au poste du diamètre imprimé", async (action) => {
    const source = "EF DN25", material = "EF - Cuivre DN25", box = {x0:0.1,y0:0.2,x1:0.17,y1:0.22};
    list.read.mockResolvedValue({canWrite:true,current:{ revision:3,items:[
      {...items[0],label:material}, {...items[1],label:"EF - PVC DN25"}, {...items[1],id:NEW_ITEM,label:"EF - Cuivre DN20"},
    ]}});
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("Worker", class {
      onmessage?: (event: unknown) => void;
      postMessage() { queueMicrotask(() => this.onmessage?.({data:[{dn:25, network:"EF",
        points:[at(100,100),at(300,100)],proof:[{text:source,box}],constraintLabels:[source,material]}]})); }
      terminate() {}
    });
    try {
      const open = createRef<() => void>();
      const shown = frame({ overlay:document.body, printedLabels:async () => ({status:"read",labels:[],lines:[]}) });
      const {client,state} = double({pages:[page()]});
      mount(client,{ frame:shown,children:<><PipeProposalLayer frame={shown} openRef={open}/>
        <TracePickWindow projectId={PROJECT} planName="Plan fictif" planKey="plan-rdc" canReview createJob="job-rdc" onDone={vi.fn()} /></> });
      act(() => open.current!());
      fireEvent.change(screen.getByLabelText("Diamètre nominal recherché (DN)"),{target:{value:"20"}});
      fireEvent.click(screen.getByRole("button",{name:"Chercher le tracé"}));
      await screen.findByText(/Le PDF indique DN25/);
      fireEvent.click(screen.getByRole("button",{name:/Repère 1/}));
      expect(shown.bring).toHaveBeenCalledWith(box,expect.objectContaining({outline:true, reserve:expect.any(Object)}));
      fireEvent.click(screen.getByRole("button",{name:"Revenir au tronçon"}));
      await waitFor(() => expect(screen.getByRole("button",{name:action})).toBeEnabled());
      fireEvent.click(screen.getByRole("button",{name:action}));
      const dialog=await screen.findByRole("dialog",{name:/Longueur tracée/});
      await within(dialog).findByRole("radio",{name:/EF - Cuivre DN25/});
      expect(within(dialog).getAllByRole("radio")).toHaveLength(1);
      expect(state.commands).toHaveLength(0);
      expect(entry.retain).not.toHaveBeenCalled();
      const retain = action === "Retenir au métré";
      fireEvent.click(await within(dialog).findByRole("button",{name:retain ? "Ajouter et retenir":"Appliquer au plan"}));
      await waitFor(() => expect(state.commands).toHaveLength(1));
      expect(state.commands[0].gestures).toMatchObject([{type:"add",item_id:ITEM,origin:"drawing",kind:"length"}]);
      if (retain) await waitFor(() => expect(entry.retain.mock.calls.flat()).toEqual(expect.arrayContaining([
        expect.objectContaining({note:expect.stringContaining(`Repère imprimé p. 1 : ${source}.`)})])));
      else expect(entry.retain).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
