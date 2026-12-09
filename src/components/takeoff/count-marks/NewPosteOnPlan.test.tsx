import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// « Nouveau poste » from the plan (2026-12-09): an article the analysed list does not name is added and counted on the
// plan shown. Ways it could fail the member, written with the screen (fictional values):
// - the entry hidden (a gesture or a key only), or offered to a member who may not correct the marks;
// - a form that asks more than the poste's designation, its unit and, if wanted, its section; a unit not counted offered;
// - a refusal shown in English or as a code, or what was typed lost; a second tap adding a second poste;
// - the poste created but not shown, or shown without the pointing armed: the next touch would not place its first mark.

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope } from "@/components/takeoff/count-marks/CountMarksScope";
import { NewPosteOnPlanProvider, usePendingPointing, type NewPosteOnPlan } from "@/components/takeoff/count-marks/NewPosteOnPlan";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";

import { ANSWER, answer, double, frame, JOB, mark, panel, PROJECT, Tools, view, VIEWER } from "./CountMarks.test-utils";

const ITEM = "b0000000-0000-4000-8000-000000000009";
const CREATED_ANSWER = "a0000000-0000-4000-8000-000000000009";

let posted: Array<Record<string, unknown>> = [];
let replies: Array<{ status: number; body: unknown } | "network"> = [];

beforeEach(() => {
  window.sessionStorage.clear();
  posted = [];
  replies = [];
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e3000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    // The list's sections, read with the ouvrages repérés: unavailable here, the form offers « Postes ajoutés » alone.
    if (!init?.method || init.method === "GET") return new Response(JSON.stringify({ ok: false, error: { message: "Indisponible" } }), { status: 500 });
    expect(url).toBe(`/api/affaires/${PROJECT}/takeoff/manual-postes`);
    posted.push(JSON.parse(String(init.body)));
    const reply = replies.shift() ?? { status: 200, body: { ok: true, data: { item_id: ITEM, answer_id: CREATED_ANSWER, list_revision: 5,
      replayed: false } } };
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mountWith(reader: CountMarksReader, value: NewPosteOnPlan | null, arm: { armAddFor?: string | null; onArmed?: () => void } = {}) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NewPosteOnPlanProvider value={value}>
        <CountMarksScope projectId={PROJECT} answer={answer} page={7} itemLabels={{}} reader={reader} {...arm}>
          <div><Tools /><CountMarksLayer frame={frame()} /><CountMarksPanel /></div>
        </CountMarksScope>
      </NewPosteOnPlanProvider>
    </SWRConfig>,
  );
}

const context = (onCreated = vi.fn()): NewPosteOnPlan => ({ projectId: PROJECT, viewerKey: VIEWER, jobId: JOB, onCreated });
const tools = () => within(panel()).getByRole("group", { name: "Outils des repères" });
const form = () => screen.getByRole("form", { name: "Nouveau poste" });

describe("« Nouveau poste » in « Repères du poste »", () => {
  it("is a labelled button beside « Ajouter un repère », for a member who may correct the marks", async () => {
    mountWith(double(view([mark(1)], { newPoste: true })).reader, context());
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).getByRole("button", { name: /^Ajouter un repère/ })).toBeInTheDocument();
    const button = within(tools()).getByRole("button", { name: "Nouveau poste" });
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(within(form()).getByLabelText("Désignation")).toHaveFocus();
    const unit = within(form()).getByLabelText<HTMLSelectElement>("Unité");
    expect(unit.value).toBe("u");
    expect([...unit.options].map(({ value }) => value)).toEqual(["u", "pce", "ens", "lot"]);
    expect(within(form()).getByLabelText<HTMLSelectElement>("Section (facultative)").value).toBe("");
    fireEvent.keyDown(within(form()).getByLabelText("Désignation"), { key: "Escape" });
    expect(screen.queryByRole("form", { name: "Nouveau poste" })).toBeNull();
  });

  it("is not offered where the screen names no analysis, nor to a member who only reads the marks", async () => {
    const { unmount } = mountWith(double(view([mark(1)])).reader, null);
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).queryByRole("button", { name: "Nouveau poste" })).toBeNull();
    unmount();
    mountWith(double(view([mark(1)], { edit: { allowed: false, reason: "forbidden" } })).reader, context());
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByRole("button", { name: "Nouveau poste" })).toBeNull();
  });

  it("is not offered on an analysis the server says is not the plan's current one", async () => {
    mountWith(double(view([mark(1)])).reader, context());
    await screen.findByTestId("reperes-liste");
    expect(within(tools()).getByRole("button", { name: /^Ajouter un repère/ })).toBeInTheDocument();
    expect(within(tools()).queryByRole("button", { name: "Nouveau poste" })).toBeNull();
  });

  it("asks the designation in French, then creates the poste once and hands it to the detail", async () => {
    const onCreated = vi.fn();
    mountWith(double(view([mark(1)], { newPoste: true })).reader, context(onCreated));
    await screen.findByTestId("reperes-liste");
    fireEvent.click(within(tools()).getByRole("button", { name: "Nouveau poste" }));
    fireEvent.click(within(form()).getByRole("button", { name: "Créer et pointer" }));
    expect(await within(form()).findByText("Donnez la désignation du poste.")).toBeInTheDocument();
    expect(posted).toHaveLength(0);
    fireEvent.change(within(form()).getByLabelText("Désignation"), { target: { value: "Siphon de sol" } });
    fireEvent.change(within(form()).getByLabelText("Unité"), { target: { value: "pce" } });
    await act(async () => {
      fireEvent.click(within(form()).getByRole("button", { name: "Créer et pointer" }));
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ itemId: ITEM, answerId: CREATED_ANSWER }));
    expect(posted).toEqual([{ intent_key: expect.stringMatching(/^[0-9a-f-]{36}$/), job_id: JOB, label: "Siphon de sol", unit: "pce",
      section_of_item_id: null }]);
    expect(screen.queryByRole("form", { name: "Nouveau poste" })).toBeNull();
  });

  it("says a refusal in the server's French words, keeps what was typed and sends the same tap again under its key", async () => {
    replies = ["network", { status: 409, body: { ok: false, error: { code: "TAKEOFF_MANUAL_POSTE_PLAN_SENT",
      message: "Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus." } } }];
    mountWith(double(view([mark(1)], { newPoste: true })).reader, context());
    await screen.findByTestId("reperes-liste");
    fireEvent.click(within(tools()).getByRole("button", { name: "Nouveau poste" }));
    fireEvent.change(within(form()).getByLabelText("Désignation"), { target: { value: "Siphon de sol" } });
    await act(async () => {
      fireEvent.click(within(form()).getByRole("button", { name: "Créer et pointer" }));
    });
    expect(await within(form()).findByText(/La réponse du serveur n’est pas arrivée/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(form()).getByRole("button", { name: "Créer et pointer" }));
    });
    expect(await within(form()).findByText("Ce plan est déjà envoyé au devis : un nouveau poste ne s’y ajoute plus.")).toBeInTheDocument();
    expect(within(form()).getByLabelText<HTMLInputElement>("Désignation").value).toBe("Siphon de sol");
    expect(posted).toHaveLength(2);
    expect(posted[1].intent_key).toBe(posted[0].intent_key);
  });
});

describe("the poste created is pointed at once", () => {
  it("opens the window and arms the pointing once the poste shown is the one created, then says it", async () => {
    const onArmed = vi.fn();
    mountWith(double(view([], { newPoste: true })).reader, context(), { armAddFor: ANSWER, onArmed });
    expect(await screen.findByTestId("reperes-pointage")).toHaveTextContent("Touchez le plan à l’endroit de l’objet.");
    expect(panel()).toBeVisible();
    expect(onArmed).toHaveBeenCalledTimes(1);
    expect(within(screen.getByRole("toolbar", { name: "Outils du plan" })).getByRole("button", { name: /Ajouter un repère/ }))
      .toHaveAttribute("aria-pressed", "true");
  });

  it("waits while another poste is shown", async () => {
    const onArmed = vi.fn();
    mountWith(double(view([mark(1)], { newPoste: true })).reader, context(), { armAddFor: CREATED_ANSWER, onArmed });
    await screen.findByTestId("reperes-liste");
    expect(screen.queryByTestId("reperes-pointage")).toBeNull();
    expect(onArmed).not.toHaveBeenCalled();
  });
});

describe("the pointing a poste just created waits for", () => {
  it("holds while the poste created is shown, and is dropped once another poste is shown", () => {
    const shown = renderHook(({ itemId }) => usePendingPointing(itemId), { initialProps: { itemId: "b0000000-0000-4000-8000-000000000001" } });
    act(() => shown.result.current.arm({ itemId: ITEM, answerId: CREATED_ANSWER }));
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ itemId: ITEM });
    expect(shown.result.current.armFor).toBe(CREATED_ANSWER);
    shown.rerender({ itemId: "b0000000-0000-4000-8000-000000000002" });
    expect(shown.result.current.armFor).toBeNull();
    shown.rerender({ itemId: ITEM });
    expect(shown.result.current.armFor).toBeNull();
  });
});
