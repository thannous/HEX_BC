import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { INITIAL_REGISTER_FILTER } from "../atelier/atelier-register";
import { previousPreparationView, rememberPreparationView } from "../preparation-atelier";
import { answer, double, id, mark, PROJECT, view, type Double } from "./CountMarks.test-utils";
import { CountMarksPanel } from "./CountMarksPanel";
import { CountMarksScope, useCountMarks } from "./CountMarksScope";
import { PreparationCount, usePreparationCount } from "./PreparationCount";

const valve = (n: number) => mark(n, { origin: "manual", state: "retained", x: n / 10 });
const target = { owner: "onglet-atelier", itemId: id(10), answerId: answer.answerId, page: 7 };
const filters = { ...INITIAL_REGISTER_FILTER, query: "vanne", system: "EF" };
const zoom = new Map([["plan", 1.25]]);

function Mode() {
  const count = useCountMarks()!;
  return <output data-testid="mode">{count.mode.kind} / {count.draft?.entries.length}</output>;
}

function Workshop({ served, resume = false, at = target }: { served: Double; resume?: boolean; at?: typeof target }) {
  const position = usePreparationCount(resume ? previousPreparationView(at.owner)?.count : undefined, at);
  return <CountMarksScope projectId={PROJECT} answer={answer} page={at.page} reader={served.reader} itemLabels={{ [at.itemId]: "Vannes" }}>
    <PreparationCount position={position} />
    <Mode />
    <CountMarksPanel />
    <button onClick={() => rememberPreparationView(at.owner, { count: position.selection.current.selected,
      filters, zoom, vectors: new Map() })}>Préparation</button>
  </CountMarksScope>;
}

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

async function selectSecondValve() {
  const served = double(view([valve(1), valve(2)]));
  const first = render(<Workshop served={served} />);
  const list = await screen.findByTestId("reperes-liste");
  fireEvent.click(within(list).getAllByRole("option")[1]);
  fireEvent.click(screen.getByText("Préparation"));
  first.unmount();
  expect(served.edits).toEqual([]);
  expect(previousPreparationView(target.owner)).toMatchObject({ count: { markId: id(2) }, filters, zoom });
  expect(previousPreparationView("autre-affaire")).toBeUndefined();
}

it("resumes the second valve by identity even when the list is reordered, without arming a tool or saving", async () => {
  await selectSecondValve();
  const served = double(view([valve(2), valve(1)], { revision: 4 }));
  render(<Workshop served={served} resume />);
  const list = await screen.findByTestId("reperes-liste");
  expect(list).toHaveAttribute("aria-activedescendant", `repere-${id(2)}`);
  expect(within(list).getByRole("option", { selected: true })).toHaveAttribute("data-mark", id(2));
  expect(screen.getByTestId("mode")).toHaveTextContent("idle / 0");
  fireEvent.click(within(list).getAllByRole("option")[1]);
  expect(list).toHaveAttribute("aria-activedescendant", `repere-${id(1)}`);
  expect(served.edits).toEqual([]);
  expect(served.reads).toHaveLength(1);
});

it.each([
  ["repère absent", view([valve(1), valve(3)]), target],
  ["repère retiré", view([valve(1), { ...valve(2), state: "removed" }]), target],
  ["autre poste", view([valve(1), valve(2)]), { ...target, itemId: id(11) }],
  ["autre feuille", view([valve(1), valve(2)], { page: 2 }), { ...target, page: 2 }],
  ["autre fichier", view([valve(1), valve(2)], { geometry: { ...view([]).geometry!, plan_file_id: id(22) } }), target],
  ["autre lecteur", view([valve(1), valve(2)], { viewerId: id(23) }), target],
] as const)("leaves every valve unselected for %s", async (_, data, at) => {
  await selectSecondValve();
  const served = double(data);
  render(<Workshop served={served} resume at={at} />);
  const list = await screen.findByTestId("reperes-liste");
  expect(list).not.toHaveAttribute("aria-activedescendant");
  expect(within(list).queryByRole("option", { selected: true })).toBeNull();
  expect(screen.getByTestId("mode")).toHaveTextContent("idle / 0");
  expect(served.edits).toEqual([]);
});

it("cancels the return if the user leaves the poste before the read finishes", async () => {
  await selectSecondValve();
  const served = double(view([valve(1), valve(2)]));
  let finish!: () => void;
  served.hold = new Promise<void>(resolve => { finish = resolve; });
  const result = render(<Workshop served={served} resume />);
  result.rerender(<Workshop served={served} resume at={{ ...target, itemId: id(11) }} />);
  result.rerender(<Workshop served={served} resume />);
  finish();
  expect(await screen.findByTestId("reperes-liste")).not.toHaveAttribute("aria-activedescendant");
  expect(served.edits).toEqual([]);
});
