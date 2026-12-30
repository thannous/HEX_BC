import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { basinLine, JOB_RDC, PLAN_RDC } from "@/lib/takeoff/item-detail.test-fixtures";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { atelierProofs } from "../atelier-review-navigation";
import { AtelierPostsTable } from "./AtelierFrameParts";
import { RegisterEvidence, RegisterModes, RegisterProof, type WorkshopRegister } from "./AtelierRegister";
import { INITIAL_REGISTER_FILTER, registerGroups, registerMatches } from "./atelier-register";
import { useAtelierPanels } from "./atelier-layout";

const pipe = { ...basinLine, label: "Conduite Ø114,3", sectionPath: ["Distribution"],
  reference: { quantity: 113, dpgfReference: "3.17" } };
const valve = { ...basinLine, itemId: "valve", label: "Robinet d’arrêt", sectionPath: ["Équipements"] };
const other = { ...pipe, itemId: "other", label: "Compteur", readings: [] };
const rows = [pipe, valve, other];
const index = new Map([
  [pipe.itemId, { id: pipe.itemId, label: pipe.label, qualifiers: { network: "EF", material: "Inox" } }],
  [valve.itemId, { id: valve.itemId, label: valve.label, qualifiers: { network: " ef " } }],
]);

describe("Atelier de métré · registre", () => {
  it("uses the network of the post, never its chapter or the number of views", () => {
    const groups = registerGroups(rows, index, INITIAL_REGISTER_FILTER);
    expect(groups.map(group => [group.name, group.rows.map(row => row.label)])).toEqual([
      ["EF", [pipe.label, valve.label]], ["À classer", [other.label]],
    ]);
    expect(registerGroups(rows, new Map(), INITIAL_REGISTER_FILTER)[0].name).toBe("À classer");
    expect(registerGroups([other], index, { ...INITIAL_REGISTER_FILTER, system: "network:ef" }))
      .toContainEqual({ name: "EF (0)", key: "network:ef", rows: [] });
    expect(registerGroups(rows, index, { ...INITIAL_REGISTER_FILTER, query: "ef 114.3 INOX 3.17" })[0].rows).toEqual([pipe]);
    expect(registerGroups(rows, index, { ...INITIAL_REGISTER_FILTER, query: "arret" })[0].rows).toEqual([valve]);
    expect(registerGroups(rows, index, { ...INITIAL_REGISTER_FILTER, filter: "unlocated" })[1].rows).toEqual([other]);
  });

  it("only follows explicit links on the right plan, reading and sheet, even when a trace is shared", () => {
    const linked = rows.map(row => ({ ...row, readings: row.readings.map(reading => ({ ...reading,
      answer: reading.answer && { ...reading.answer, observations: reading.answer.observations.map(obs => ({ ...obs, vectorItemId: "trace" })) },
    })) }));
    expect(registerMatches(linked, JOB_RDC, 2, PLAN_RDC, "trace").map(match => match.target.itemId)).toEqual([pipe.itemId, valve.itemId]);
    expect(registerMatches(linked, JOB_RDC, 1, PLAN_RDC, "trace")).toEqual([]);
    expect(registerMatches(linked, JOB_RDC, 2, "another", "trace")).toEqual([]);
    expect(registerMatches(linked, "another", 2, PLAN_RDC, "trace")).toEqual([]);
    expect(registerMatches(linked, JOB_RDC, 2, PLAN_RDC, "missing")).toEqual([]);
  });

  it("filters and folds without navigating, and shows previous amounts only on request", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    const onDetail = vi.fn();
    function Register() {
      const [filters, change] = useState(INITIAL_REGISTER_FILTER);
      const [showQuantities, show] = useState(false);
      const { panels } = useAtelierPanels("wide", true);
      return <>
        <RegisterModes panels={panels} measure={vi.fn()} show={showQuantities} change={show} />
        <AtelierPostsTable rows={rows} picked={undefined} selected={atelierProofs(pipe)[0]} open={open} planKey={undefined}
          proofName={(_, page) => "Plan " + page} sections={null} gapReview={false}
          register={{ index, showQuantities, filters, change, total: 3, onDetail }} />
      </>;
    }
    render(<Register />);
    const table = within(screen.getByRole("table"));
    expect(table.queryByText(/113/)).toBeNull();
    const group = table.getByRole("button", { name: /EF/ });
    await user.click(group);
    expect(table.queryByText(pipe.label)).toBeNull();
    await user.click(group);
    const input = screen.getByRole("searchbox");
    await user.type(input, "114.3");
    expect(table.queryByText(valve.label)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Comparer" }));
    expect(table.getByText(/113/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Vérifier" }));
    expect(table.queryByText(/113/)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    await user.clear(input);
    await user.click(table.getByRole("button", { name: /Compteur/ }));
    expect(onDetail).toHaveBeenCalledWith(other.itemId);
    await user.click(table.getByRole("button", { name: /Conduite.*Plan 7/ }));
    expect(open).toHaveBeenCalledWith(atelierProofs(pipe)[1]);
  });

  it("distinguishes evidence from geometry, cycles real traces and never corrects an alternative", () => {
    const answer = (pipe as ItemTableResponseLine).readings.find(entry => entry.planKey === PLAN_RDC)!.answer!;
    const observations = [
      { ...answer.observations[0], vectorItemId: "a" },
      { ...answer.observations[0], observationId: "alternative", role: "alternative" as const, takeoffItemId: "x" },
    ];
    const select = vi.fn();
    const register: WorkshopRegister = { itemId: pipe.itemId, showQuantities: false, strip: () => null, evidence: () => null, head: null,
      observations, current: "a", remember: vi.fn(), matches: () => [], open: vi.fn() };
    render(<>
      <RegisterProof register={register} ids={["a", "b"]} scale={null} disabled={false} select={select} open={vi.fn()} />
      <RegisterEvidence answer={{ ...answer, observations }} page={2} show={false} ids={["a"]} current="a" inspect={select}
        projectId="demo" allowLeave={() => true} canCorrect />
    </>);
    fireEvent.click(screen.getByRole("button", { name: "Tracé suivant" }));
    expect(select).toHaveBeenCalledWith("b");
    fireEvent.click(screen.getByRole("button", { name: "Voir le tracé 1" }));
    expect(select).toHaveBeenLastCalledWith("a");
    expect(screen.getByText("Variante non retenue", { exact: false })).toBeVisible();
    expect(screen.getByText(/aucun tracé précis/)).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
