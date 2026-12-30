import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useMemo } from "react";

import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffCountMark } from "@/lib/takeoff/count-marks";
import { countMarksEditRequestSchema } from "@/lib/takeoff/count-marks-contracts";
import { viewReference } from "@/lib/takeoff/count-view-link";

import { CountComparisonModes, CountComparisonScope } from "./CountComparison";
import { CountMarksLayer } from "./CountMarksLayer";
import { CountMarksPanel } from "./CountMarksPanel";
import { CountMarksScope, useCountMarks } from "./CountMarksScope";
import { PreparationCount, usePreparationCount } from "./PreparationCount";
import { ANSWER, answer, double, frame, id, JOB, mark, pageFacts, PROJECT, summary, view, VIEWER, type Double } from "./CountMarks.test-utils";

const valve = (n: number, x: number) => mark(n, { origin: "manual", state: "retained", x, decidedBy: VIEWER, decidedAt: "2026-03-01T10:00:00Z" });
const a = valve(1, 0.1);
const b = valve(2, 0.85);
const target = { owner: "essai", itemId: id(10), answerId: ANSWER, page: 7 };
const drawing = { answerId: ANSWER, canvas: { current: document.createElement("canvas") } };
const paint = vi.fn();

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(), drawImage: paint, beginPath: vi.fn(), stroke: vi.fn(), rect: vi.fn(), arc: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  paint.mockClear();
});

function page(active: TakeoffCountMark[], removed: number, revision: number) {
  const retained = active.length;
  const facts = { retained, removed, state: "verified" as const, reread: retained };
  return view(active, { revision, summary: summary({ ...facts, revision, quantity: retained, pages: [pageFacts(7, facts)] }) });
}

function recording() {
  const served = double(page([a, b], 0, 3));
  let active = [a, b];
  let removed: TakeoffCountMark[] = [];
  let revision = 3;
  const read = () => page(active, removed.length, revision);
  served.reader.readPage = async input => {
    const current = read();
    return input.states?.includes("removed") ? { ...current, marks: removed, total: removed.length, loaded: removed.length } : current;
  };
  served.edit = async command => {
    expect(countMarksEditRequestSchema.safeParse(command).success).toBe(true);
    expect(command.revisions).toEqual({ [ANSWER]: revision });
    expect(command.gestures).toHaveLength(1);
    const decision = command.gestures[0];
    expect(decision).toMatchObject({ answer_id: ANSWER, mark_id: b.markId });
    if (decision.op === "remove") {
      expect(decision.reason).toBe("duplicate");
      active = [a];
      removed = [{ ...b, state: "removed", priorState: "retained", reasonCode: decision.reason, reasonText: decision.note ?? null }];
    } else {
      expect(decision.op).toBe("restore");
      active = [a, b];
      removed = [];
    }
    revision++;
    return { replayed: false, commandId: id(901), revisions: { [ANSWER]: revision }, added: [], summaries: { [ANSWER]: read().summary } };
  };
  return served;
}

function Status() {
  const marks = useCountMarks()!;
  return <div data-testid="state">{marks.activeId} / {marks.draft?.entries.length} / {marks.notice}
    <button onClick={marks.startAdd}>Ajouter</button>
    <button onClick={() => marks.remove(a.markId, "not_installed", null)}>Retirer aussi A</button>
  </div>;
}

function Atelier({ served, resume, readOnly, plan = frame({ drawing }) }: {
  served: Double; resume?: string; readOnly?: boolean; plan?: ReturnType<typeof frame>;
}) {
  const position = usePreparationCount(resume ? { address: JSON.stringify([target.owner, target.itemId, ANSWER, 7]),
    source: JSON.stringify([VIEWER, JOB, ANSWER, 7, JOB, null]), markId: resume } : undefined, target);
  const items = useMemo(() => ({ [target.itemId]: "Vannes" }), []);
  return <CountMarksScope projectId={PROJECT} answer={answer} page={7} reader={served.reader} readOnly={readOnly} itemLabels={items}>
    <PreparationCount position={position} />
    <CountComparisonScope label="Vannes">
      <CountComparisonModes />
      <CountMarksLayer frame={plan} />
      <CountMarksPanel />
      <Status />
    </CountComparisonScope>
  </CountMarksScope>;
}

const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const active = () => screen.getByTestId("state");
const open = async () => {
  const first = (await screen.findAllByTestId("repere"))[0];
  click("Vérifier");
  fireEvent.click(first);
  return screen.findByRole("dialog");
};
const group = async () => {
  const dialog = await open();
  expect(dialog).toHaveTextContent("Correspondance à vérifier");
  expect(dialog).not.toHaveTextContent("Compté une seule fois");
  click("Même élément pour ce poste");
  expect(dialog).toHaveTextContent(/Garder le repère 1 et retirer le repère 2/);
  click("Confirmer");
  expect(screen.getByTestId("reperes-session")).not.toHaveTextContent("Multivue");
};

it("uses the saved selection without opening a dialog, and isolates measuring, panning and adding from verification", async () => {
  const served = recording();
  const plan = frame({ drawing });
  render(<Atelier served={served} plan={plan} resume={b.markId} />);
  const [first] = await screen.findAllByTestId("repere");
  await waitFor(() => expect(active()).toHaveTextContent(b.markId));
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Voir les vues");
  expect(await screen.findByRole("dialog")).toHaveTextContent("Page 7 · Repère 2");
  expect(paint).toHaveBeenCalledWith(drawing.canvas.current, expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number));
  click("Voir en entier");
  click("Retour au poste");
  expect(active()).toHaveTextContent(b.markId);
  fireEvent.click(first);
  expect(active()).toHaveTextContent(a.markId);
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Vérifier");
  fireEvent.pointerDown(first, { clientX: 30, clientY: 22 });
  fireEvent.click(first, { clientX: 70, clientY: 22 });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(plan.bring).not.toHaveBeenCalled();
  expect(plan.centre).not.toHaveBeenCalled();
  click("Ajouter");
  expect(screen.getByRole("button", { name: "Mesurer" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(first);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(served.edits).toHaveLength(0);
});

it("only saves the explicit duplicate, recovers its evidence after a fresh read, and allows undo and restore", async () => {
  const served = recording();
  const first = render(<Atelier served={served} />);
  await group();
  expect(served.edits).toHaveLength(0);
  expect(screen.getByTestId("reperes-apres")).toHaveTextContent("1 retenu");
  click("Abandonner");
  expect(screen.getAllByTestId("repere")).toHaveLength(2);
  click("Mesurer");
  await group();
  click(/^Enregistrer /);
  await waitFor(() => expect(screen.queryByTestId("reperes-session")).toBeNull());
  expect(served.edits).toHaveLength(1);
  first.unmount();
  window.sessionStorage.clear();
  render(<Atelier served={served} />);
  const dialog = await open();
  await within(dialog).findByText("Justificatif");
  expect(dialog).toHaveTextContent("Compté une seule fois pour ce poste");
  expect(dialog).toHaveTextContent(/Total vérifié du poste sur ce plan\s*: 1 u/);
  click("Rétablir le repère");
  click("Confirmer");
  expect(served.edits).toHaveLength(1);
  click("Voir les vues");
  expect(screen.getByRole("dialog")).toHaveTextContent("Non enregistré");
  expect(screen.queryByRole("combobox")).toBeNull();
  click("Retour au poste");
  click(/^Enregistrer /);
  await waitFor(() => expect(served.edits).toHaveLength(2));
  await waitFor(() => expect(screen.queryByTestId("reperes-session")).toBeNull());
  expect(screen.getAllByTestId("repere")).toHaveLength(2);
});

it("refuses a second removal on the kept mark in the same session", async () => {
  const served = recording();
  render(<Atelier served={served} />);
  await group();
  click("Retirer aussi A");
  click(/^Enregistrer /);
  expect(active()).toHaveTextContent("Annulez ce retrait");
  expect(served.edits).toHaveLength(0);
});

it("does not reapply a decision after a competing operator has removed the opposite mark", async () => {
  const served = double(page([a, b], 0, 3));
  served.edit = async () => {
    served.next.push(page([b], 1, 4));
    throw new TakeoffApiError("Conflit", 409, null, "TAKEOFF_MARKS_REVISION_CONFLICT");
  };
  render(<Atelier served={served} />);
  await group();
  click(/^Enregistrer /);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Enregistrer / })).toBeEnabled());
  click(/^Enregistrer /);
  expect(active()).toHaveTextContent("Annulez ce retrait");
  expect(served.edits).toHaveLength(1);
});

it.each(["moved", "overlap", "generation", "incomplete", "replaced", "unverified", "no evidence"])(
  "withholds a definitive count when the evidence is %s", async reason => {
    const active = reason === "overlap" ? [a, valve(3, b.x)] : [a];
    const current = page(active, 1, 4);
    if (reason === "generation") current.geometry!.plan_generation = "nouvelle-feuille";
    if (reason === "replaced") current.edit = { allowed: false, reason: "replaced" };
    if (reason === "unverified") current.summary.quantity = null;
    const served = double(current);
    const proof = { ...b, state: "removed" as const, priorState: b.state, reasonCode: "duplicate",
      reasonText: reason === "no evidence" ? "Doublon" : viewReference(page([a, b], 0, 3), a, b), positionRevision: +(reason === "moved") };
    served.reader.readPage = async input => input.states?.includes("removed")
      ? { ...current, marks: [proof], total: reason === "incomplete" ? 2 : 1, loaded: 1 } : current;
    render(<Atelier served={served} readOnly />);
    const dialog = await open();
    expect(dialog).not.toHaveTextContent("Compté une seule fois");
    if (reason === "overlap") expect(dialog).toHaveTextContent("recouvre");
    if (reason === "moved" || reason === "generation") expect(dialog).toHaveTextContent("a changé");
    expect(dialog).not.toHaveTextContent("Rétablir le repère");
  },
);


it("keeps the comparison open while loading the rest of the same sheet and never guesses a match", async () => {
  const values = [a, b, valve(3, 0.3), valve(4, 0.4), valve(5, 0.5), valve(6, 0.6)];
  const current = page(values, 0, 3);
  const served = double(current);
  served.reader.readPage = async input => {
    const index = values.findIndex(value => value.markId === input.after) + 1;
    return { ...current, marks: [values[index]], loaded: 1, nextAfter: index < values.length - 1 ? values[index].markId : null };
  };
  render(<Atelier served={served} />);
  const dialog = await open();
  expect(dialog).toHaveTextContent("incomplète");
  const select = within(dialog).getByRole("combobox");
  expect(select).toHaveValue("");
  fireEvent.change(select, { target: { value: b.markId } });
  click("Charger les repères manquants");
  await within(dialog).findByText("Correspondance à vérifier");
  expect(select).toHaveValue(b.markId);
  click("Même élément pour ce poste");
  fireEvent.change(select, { target: { value: id(3) } });
  expect(within(dialog).queryByText("Confirmer")).toBeNull();
  click("Retour au poste");
  expect(active()).toHaveTextContent(`${a.markId} / 0`);
  expect(served.edits).toHaveLength(0);
});

it("leaves nearby marks to the existing neighbour review and refuses a drawing for a different answer", async () => {
  const served = double(page([a, valve(2, 0.101)], 0, 3));
  const first = render(<Atelier served={served} />);
  const dialog = await open();
  expect(dialog).toHaveTextContent("Repères voisins");
  expect(dialog).not.toHaveTextContent("Même élément");
  click("Retour au poste");
  first.unmount();
  render(<Atelier served={served} plan={frame({ drawing: { ...drawing, answerId: id(60) } })} />);
  const one = (await screen.findAllByTestId("repere"))[0];
  click("Vérifier");
  fireEvent.click(one);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: "Voir les vues" })).toBeDisabled();
});


it("does not restore a proof another operator has since linked to a different mark", async () => {
  const served = double(page([a], 1, 4));
  let revision = 4;
  const c = valve(3, 0.3);
  served.reader.readPage = async input => {
    const kept = revision === 4 ? a : c;
    const current = page([kept], 1, revision);
    const proof = { ...b, state: "removed" as const, priorState: b.state, reasonCode: "duplicate",
      reasonText: viewReference(page([kept, b], 0, revision - 1), kept, b) };
    return input.states?.includes("removed") ? { ...current, marks: [proof] } : current;
  };
  served.edit = async () => {
    revision += 2;
    throw new TakeoffApiError("Conflit", 409, null, "TAKEOFF_MARKS_REVISION_CONFLICT");
  };
  render(<Atelier served={served} />);
  const dialog = await open();
  await within(dialog).findByText("Justificatif");
  click("Rétablir le repère");
  click("Confirmer");
  click(/^Enregistrer /);
  await waitFor(() => expect(screen.getByRole("button", { name: /^Enregistrer / })).toBeEnabled());
  click(/^Enregistrer /);
  expect(active()).toHaveTextContent("Annulez ce rétablissement");
  expect(served.edits).toHaveLength(1);
});
