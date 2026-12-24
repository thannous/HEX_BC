import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Couleur du réseau » in the « Poste » window. Ways it could mislead, written with it:
// - a length shown that the server did not read, or kept without being shown first;
// - « Annuler » that keeps something, or « Retenir » that writes the poste's quantity without the member's entry;
// - a tap on the plan while the network is not chosen, or a drag taken for a tap;
// - an answer for a former tap or another poste shown in place of the current one;
// - a kept correspondence whose author is named, or that cannot be withdrawn;
// - an answer for one poste opening another poste's entry (same designation, same plan and job);
// - a length that crosses a shared band this sheet does not count, prefilled whole;
// - a poste the reading measured showing the tool without a kept pen to withdraw, or hiding the one it keeps.
// The server, the vector pages and the plan frame are fictional.

vi.mock("./ItemDetailPlanAim", () => ({
  vectorReading: vi.fn(async () => [{ id: PAGE_ID, plan_file_id: PLAN, source_page: 2, reading: { size_pt: [1190, 842], scale: {} }, items: [], located: [] }]),
}));

import { sharedBandSheetKey } from "@/lib/takeoff/shared-bands/bands";
import { rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";
import { writeSharedBands } from "@/lib/takeoff/shared-bands/store";

import { useColorNetwork, type ColorNetworkTarget } from "./ColorNetwork";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

const JOB = "b0000000-0000-4000-8000-000000000001";
const PLAN = "b0000000-0000-4000-8000-000000000002";
const PAGE_ID = "b0000000-0000-4000-8000-000000000003";
const ROW = "b0000000-0000-4000-8000-000000000004";
const PROJECT = "b0000000-0000-4000-8000-000000000005";
const SHA = "b".repeat(64);
const TARGET: ColorNetworkTarget = { viewer: "member", itemId: "item-ef", projectId: PROJECT, jobId: JOB, planFileId: PLAN,
  planContentSha256: SHA, keptOnly: false, unit: "ml", designation: "EF cuivre Ø 16" };
const FRAME = { page: 2, size: { width: 1190, height: 842 }, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 1190, height: 842 },
  geometry: null, centre: () => undefined, painted: true } as unknown as ItemDetailPageFrame;

const PREVIEW = {
  action: "preview", pen: { group_id: "c:#0000ff|w:0.7|d:", colors: ["#0000ff"], width: 0.7, dash: null, layer_name: null },
  network: "EF", previous: null, length_m: 42.1, added_m: 42.1, scale_denominator: 50, segments: [[0.1, 0.2, 0.4, 0.2]], segments_cut: false,
  page_size_pt: [1190, 842], kept: null,
};
const SAVED = { action: "saved", correspondence: { id: ROW, group_id: PREVIEW.pen.group_id, network: "EF", created_at: "2026-12-10T08:00:00Z", mine: true },
  length_m: 42.1 };

type Call = { method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let kept: unknown[] = [];
let answers: unknown[] = [];

beforeEach(() => {
  calls = [];
  kept = [];
  answers = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
    calls.push({ method, body });
    if (method === "GET") return new Response(JSON.stringify({ data: { correspondences: kept } }), { status: 200 });
    const next = answers.shift() as { status?: number; body: unknown } | undefined;
    return new Response(JSON.stringify(next?.body ?? { error: { message: "Erreur" } }), { status: next?.status ?? 500 });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function Harness({ onRetain, target = TARGET, panel = true }: { onRetain: (prefill: unknown) => void; target?: ColorNetworkTarget | null;
  panel?: boolean }) {
  const tool = useColorNetwork(target, onRetain);
  return <div>{panel ? tool.panel : null}<div style={{ position: "relative" }}>{tool.layer(FRAME)}</div></div>;
}

/** A tap on the armed plan at (x, y) of the page, as pointer events at the same place. */
function tapPlan(x: number, y: number, move = 0) {
  const plan = screen.getByTestId("couleur-reseau-plan");
  plan.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1190, height: 842, right: 1190, bottom: 842, x: 0, y: 0, toJSON: () => ({}) });
  fireEvent.pointerDown(plan, { clientX: x, clientY: y, pointerType: "mouse" });
  fireEvent.pointerUp(plan, { clientX: x + move, clientY: y, pointerType: "mouse" });
}

describe("useColorNetwork", () => {
  it("never leaves the plan armed: « Annuler », a second press, a refusal then « Annuler », or the panel leaving the screen", async () => {
    const view = render(<Harness onRetain={vi.fn()} />);
    const toggle = () => fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    toggle();
    expect(screen.getByTestId("couleur-reseau-plan")).toBeTruthy();
    toggle();
    expect(screen.queryByTestId("couleur-reseau-plan")).toBeNull();
    toggle();
    answers.push({ status: 200, body: { data: { action: "refused", message: "Aucun trait sous la touche." } } });
    await act(async () => tapPlan(10, 10));
    await screen.findByTestId("couleur-reseau-refus");
    // Still armed for another tap after a refusal, and « Annuler » disarms it.
    expect(screen.getByTestId("couleur-reseau-plan")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByTestId("couleur-reseau-plan")).toBeNull();
    toggle();
    expect(screen.getByTestId("couleur-reseau-plan")).toBeTruthy();
    view.rerender(<Harness onRetain={vi.fn()} panel={false} />);
    expect(screen.queryByTestId("couleur-reseau-plan")).toBeNull();
    view.rerender(<Harness onRetain={vi.fn()} />);
    expect(screen.queryByTestId("couleur-reseau-plan")).toBeNull();
  });

  it("preselects the poste's network, shows the length the server read and keeps nothing until « Retenir »", async () => {
    const onRetain = vi.fn();
    render(<Harness onRetain={onRetain} />);
    expect((screen.getByLabelText("Réseau") as HTMLSelectElement).value).toBe("EF");
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    const preview = calls.find((call) => call.body?.action === "preview")!;
    expect(preview.body).toMatchObject({ action: "preview", network: "EF", point: { x: 0.1, y: 0.2 } });
    expect(screen.getByText(/EF sur la page 2 : 42,10 m/)).toBeTruthy();
    expect(screen.getByTestId("couleur-reseau-traits")).toBeTruthy();
    expect(calls.some((call) => call.body?.action === "save")).toBe(false);
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("« Retenir » keeps the correspondence with the length shown, then opens the entry with a note naming a member", async () => {
    const onRetain = vi.fn();
    render(<Harness onRetain={onRetain} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } }, { status: 200, body: { data: SAVED } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    kept = [SAVED.correspondence];
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    await waitFor(() => expect(onRetain).toHaveBeenCalledTimes(1));
    expect(calls.find((call) => call.body?.action === "save")!.body).toEqual({ action: "save", network: "EF",
      group_id: "c:#0000ff|w:0.7|d:", expected_length_m: 42.1 });
    const prefill = onRetain.mock.calls[0]![0] as { quantity: string; unit: string; note: string; origin: string };
    expect(prefill).toMatchObject({ quantity: "42,10", unit: "ml" });
    expect(prefill.note).toMatch(/réseau EF par un membre \(trait #0000ff, page 2\)/);
    expect(prefill.note).toMatch(/42,10 m/);
    expect(prefill.origin).toMatch(/couleur associée/);
    // The page's kept correspondences are read again: the author is « vous », never a name.
    await screen.findByTestId("couleur-reseau-associees");
    expect(screen.getByText(/saisi par vous le 10\/12\/2026/)).toBeTruthy();
  });

  it("« Annuler » keeps nothing, and a drag on the plan picks nothing", async () => {
    render(<Harness onRetain={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    await act(async () => tapPlan(119, 168.4, 30));
    expect(calls.some((call) => call.body?.action === "preview")).toBe(false);
    answers.push({ status: 200, body: { data: PREVIEW } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(screen.queryByTestId("couleur-reseau-apercu")).toBeNull();
    expect(screen.queryByTestId("couleur-reseau-traits")).toBeNull();
    expect(calls.filter((call) => call.method === "POST").map((call) => call.body?.action)).toEqual(["preview"]);
  });

  it("asks for a network before a tap when the poste names none, and says the server's refusal", async () => {
    render(<Harness onRetain={vi.fn()} target={{ ...TARGET, designation: "Réseau de distribution" }} />);
    const arm = screen.getByRole("button", { name: /Toucher une couleur/ });
    expect((arm as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Réseau"), { target: { value: "ECS" } });
    fireEvent.click(arm);
    answers.push({ status: 200, body: { data: { action: "refused", message: "Ce trait est noir, gris ou presque blanc." } } });
    await act(async () => tapPlan(10, 10));
    expect((await screen.findByTestId("couleur-reseau-refus")).textContent).toMatch(/noir, gris/);
    expect(calls.find((call) => call.body?.action === "preview")!.body).toMatchObject({ network: "ECS" });
  });

  it("refuses at « Retenir » when the server reads another length, and opens no entry", async () => {
    const onRetain = vi.fn();
    render(<Harness onRetain={onRetain} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } },
      { status: 409, body: { error: { message: "La longueur a changé depuis l’aperçu : vérifiez-la de nouveau avant de la retenir." } } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    expect((await screen.findByTestId("couleur-reseau-refus")).textContent).toMatch(/La longueur a changé/);
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("lists a kept correspondence of another member and withdraws it", async () => {
    kept = [{ ...SAVED.correspondence, mine: false }];
    render(<Harness onRetain={vi.fn()} />);
    await screen.findByText(/saisi par un membre le 10\/12\/2026/);
    answers.push({ status: 200, body: { data: { action: "removed", id: ROW } } });
    kept = [];
    fireEvent.click(screen.getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(screen.queryByTestId("couleur-reseau-associees")).toBeNull());
    expect(calls.find((call) => call.body?.action === "remove")!.body).toEqual({ action: "remove", id: ROW });
  });

  it("says that a member answered « Ne pas compter », and keeps the pen only as one who saw it", async () => {
    render(<Harness onRetain={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: { ...PREVIEW, previous: "pas du tuyau" } } }, { status: 200, body: { data: SAVED } });
    await act(async () => tapPlan(119, 168.4));
    expect(await screen.findByRole("note")).toHaveTextContent("Un membre a choisi de ne pas compter ces traits : retenir cette longueur remplace sa réponse.");
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    await waitFor(() => expect(calls.find((call) => call.body?.action === "save")?.body).toEqual({ action: "save", network: "EF",
      group_id: "c:#0000ff|w:0.7|d:", expected_length_m: 42.1, dismissed: true }));
  });

  it("says in one line what the length leaves out: what waits for a person, whatever the reason", async () => {
    render(<Harness onRetain={vi.fn()} />);
    for (const [answer, said] of [[{ ...PREVIEW, background_m: 10 }, ["10,00 m à vérifier, non comptés."]], [PREVIEW, []]] as const) {
      fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
      answers.push({ status: 200, body: { data: answer } });
      await act(async () => tapPlan(119, 168.4));
      const shown = await screen.findByTestId("couleur-reseau-apercu");
      expect([...shown.querySelectorAll("p")].map((line) => line.textContent).filter((line) => /non comptés/.test(line ?? ""))).toEqual(said);
      expect(screen.getByTestId("couleur-reseau-retenir")).toHaveTextContent("Retenir 42,10 ml pour ce poste");
    }
  });

  it("proposes no length where all of it waits for a person", async () => {
    render(<Harness onRetain={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: { ...PREVIEW, length_m: 0, added_m: 0, background_m: 26.4, segments: [] } } });
    await act(async () => tapPlan(119, 168.4));
    expect(await screen.findByTestId("couleur-reseau-apercu")).toHaveTextContent("26,40 m à vérifier, non comptés : tracez la longueur à la main.");
    expect(screen.queryByTestId("couleur-reseau-retenir")).toBeNull();
    expect(screen.getByRole("button", { name: "Annuler" })).toBeEnabled();
  });

  it("lists only the network's own kept pens, a layer without a width", async () => {
    const said = (n: number, network: string, group_id: string) => ({ ...SAVED.correspondence, id: `b0000000-0000-4000-8000-00000000001${n}`, network, group_id });
    kept = [said(1, "EF", "oc:6R"), said(2, "EF", "c:#0000ff|w:0.7|d:"), said(3, "ECS", "c:#ff0000|w:0.7|d:")];
    render(<Harness onRetain={vi.fn()} />);
    const list = await screen.findByTestId("couleur-reseau-associees");
    expect(within(list).getAllByRole("listitem").map((row) => row.textContent)).toEqual([expect.stringMatching(/^calque = EF/), expect.stringMatching(/^#0000ff · 0,70 pt = EF/)]);
    fireEvent.change(screen.getByLabelText("Réseau"), { target: { value: "ECS" } });
    expect(within(list).getByRole("listitem")).toHaveTextContent("#ff0000 · 0,70 pt = ECS");
  });

  it("opens the entry at the length less a shared band this sheet does not count, the note saying what was left out", async () => {
    // A band on this sheet's page 2 (x 0.2 to 0.3 of the page), counted on Z1: a third of the run (0.1 to 0.4) lies in it.
    writeSharedBands(PROJECT, (state) => ({ ...state, bands: [{ id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f60",
      sides: [{ name: "Z2", key: sharedBandSheetKey(SHA, 2), outline: rectangleOutline({ x: 0.2, y: 0 }, { x: 0.3, y: 1 }) },
        { name: "Z1", key: null, outline: null }], counted: 1, createdAt: "2026-12-09T10:00:00.000Z" }] }));
    const onRetain = vi.fn();
    render(<Harness onRetain={onRetain} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } }, { status: 200, body: { data: SAVED } });
    await act(async () => tapPlan(119, 168.4));
    expect((await screen.findByTestId("couleur-reseau-bande")).textContent).toBe("14,03 ml exclus : bande commune comptée sur Z1.");
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    await waitFor(() => expect(onRetain).toHaveBeenCalledTimes(1));
    const prefill = onRetain.mock.calls[0]![0] as { quantity: string; note: string };
    expect(prefill.quantity).toBe("28,07");
    expect(prefill.note).toMatch(/14,03 ml exclus : bande commune comptée sur Z1\.$/);
  });

  it("proposes no length where the drawing leaves runs out on a sheet with a shared band (its share cannot be measured)", async () => {
    writeSharedBands(PROJECT, (state) => ({ ...state, bands: [{ id: "6f1c1c55-4b7a-4a43-9a3c-2d3c3d4e5f60",
      sides: [{ name: "Z2", key: sharedBandSheetKey(SHA, 2), outline: rectangleOutline({ x: 0.8, y: 0 }, { x: 0.9, y: 1 }) },
        { name: "Z1", key: null, outline: null }], counted: 1, createdAt: "2026-12-09T10:00:00.000Z" }] }));
    render(<Harness onRetain={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: { ...PREVIEW, segments_cut: true } } });
    await act(async () => tapPlan(119, 168.4));
    expect((await screen.findByTestId("couleur-reseau-bande")).textContent)
      .toBe("Trop de traits pour mesurer la part dans la bande commune comptée sur Z1 : tracez la longueur à la main.");
    expect(screen.queryByTestId("couleur-reseau-retenir")).toBeNull();
    expect(calls.some((call) => call.body?.action === "save")).toBe(false);
  });

  it("withdraws nothing while a save waits for its answer, which then opens the entry", async () => {
    kept = [{ ...SAVED.correspondence, id: "b0000000-0000-4000-8000-000000000008", group_id: "c:#ff0000|w:0.7|d:", mine: false }];
    const onRetain = vi.fn();
    render(<Harness onRetain={onRetain} />);
    await screen.findByText(/saisi par un membre/);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    let release: (value: Response) => void = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    const withdraw = screen.getByRole("button", { name: "Retirer" }) as HTMLButtonElement;
    expect(withdraw.disabled).toBe(true);
    fireEvent.click(withdraw);
    expect(calls.some((call) => call.body?.action === "remove")).toBe(false);
    await act(async () => release(new Response(JSON.stringify({ data: SAVED }), { status: 200 })));
    await waitFor(() => expect(onRetain).toHaveBeenCalledTimes(1));
  });

  it("drops an answer asked for another poste of the same plan, never opening its entry", async () => {
    const onRetain = vi.fn();
    const view = render(<Harness onRetain={onRetain} />);
    fireEvent.click(screen.getByRole("button", { name: /Toucher une couleur/ }));
    answers.push({ status: 200, body: { data: PREVIEW } });
    await act(async () => tapPlan(119, 168.4));
    await screen.findByTestId("couleur-reseau-apercu");
    let release: (value: Response) => void = () => {};
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { release = resolve; }));
    fireEvent.click(screen.getByTestId("couleur-reseau-retenir"));
    view.rerender(<Harness onRetain={onRetain} target={{ ...TARGET, itemId: "item-ef-bis" }} />);
    expect(screen.queryByTestId("couleur-reseau-apercu")).toBeNull();
    await act(async () => release(new Response(JSON.stringify({ data: SAVED }), { status: 200 })));
    expect(onRetain).not.toHaveBeenCalled();
  });

  it("shows the tool on a poste the reading measured only while the page keeps a pen, to withdraw it", async () => {
    const view = render(<Harness onRetain={vi.fn()} target={{ ...TARGET, keptOnly: true }} />);
    await waitFor(() => expect(calls.some((call) => call.method === "GET")).toBe(true));
    expect(screen.queryByTestId("couleur-reseau")).toBeNull();
    // Another network's pens are the page's « Questions » to change, not this poste's.
    const others = { ...SAVED.correspondence, id: "b0000000-0000-4000-8000-000000000021", network: "ECS", mine: false };
    kept = [others];
    view.rerender(<Harness onRetain={vi.fn()} target={{ ...TARGET, keptOnly: true, itemId: "item-ef-bis" }} />);
    await waitFor(() => expect(calls.filter((call) => call.method === "GET").length).toBeGreaterThan(1));
    expect(screen.queryByTestId("couleur-reseau")).toBeNull();
    kept = [{ ...SAVED.correspondence, mine: false }, others];
    view.rerender(<Harness onRetain={vi.fn()} target={{ ...TARGET, keptOnly: true, itemId: "item-ef-ter" }} />);
    await screen.findByText(/saisi par un membre le 10\/12\/2026/);
    expect(screen.getByRole("button", { name: "Retirer" })).toBeTruthy();
    // Looking at another network never takes the tool away from under the member.
    fireEvent.change(screen.getByLabelText("Réseau"), { target: { value: "EU" } });
    expect(screen.getByTestId("couleur-reseau")).toBeTruthy();
  });

  it("shows nothing without a target", () => {
    render(<Harness onRetain={vi.fn()} target={null} />);
    expect(screen.queryByTestId("couleur-reseau")).toBeNull();
  });
});
