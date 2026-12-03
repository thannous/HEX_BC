import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_ITEM_PROJECT } from "@/lib/takeoff/item-table.test-fixtures";
import { AtelierSdkPilot } from "./AtelierSdkPilot";
import { createAtelierPlanVisits, createAtelierReviewNavigation } from "./atelier-review-navigation";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "./takeoff-tool-view";

const path = `/dashboard/affaires/${FIXTURE_ITEM_PROJECT}/takeoff`;
const query = "revue=affaire";
const transport = "[data-atelier-pilot-transport]";

function scope(canReview: boolean) {
  const data = fixtureItemTable({ canReview, items: [fixturePoste(1, "Conduite fictive")],
    readings: [fixtureReading(1, "rdc", fixtureAnswer("measured", 105))] });
  data.proofPlanNames = { [data.page.lines[0].readings[0].answer!.answerId]: "Plan scellé.pdf" };
  let url = new URL(`${path}?${query}`, "http://localhost");
  const visits = createAtelierPlanVisits();
  const navigate = vi.fn((next: string) => { visits.update(next); url = new URL(`?${next}`, url); });
  const navigation = createAtelierReviewNavigation({ projectId: FIXTURE_ITEM_PROJECT, query, data,
    location: () => url, navigate, visits, canLeavePlan: () => true });
  return { navigation, navigate };
}

function request<T = unknown>(element: Element, op: string, input?: unknown) {
  return new Promise<T>(reply => element.dispatchEvent(new CustomEvent("mergeone:atelier-pilot", { detail: { op, input, reply } })));
}

describe("Atelier UI SDK", () => {
  it("routes the application’s assisted filter through the SDK with the recipe transport absent", async () => {
    const { navigation, navigate } = scope(true);
    const store = createTakeoffToolViewStore();
    const page = render(<TakeoffToolViewContext.Provider value={store}>
      <AtelierSdkPilot navigation={navigation} testTransport={false} />
    </TakeoffToolViewContext.Provider>);
    const assisted = store.read().atelierSdk!;
    expect(page.container.querySelector(transport)).toBeNull();
    const result = await assisted.filter(undefined, new AbortController().signal);
    expect(navigate).toHaveBeenCalledWith("revue=affaire&posteGap=review", false);
    expect(result).toBe("revue=affaire&posteGap=review");
    page.unmount();
    expect(await assisted.filter(undefined, new AbortController().signal)).toBeNull();
  });

  it("navigates through the official SDK and refuses closed queries and stale references", async () => {
    const first = scope(true);
    const page = render(<AtelierSdkPilot navigation={first.navigation} testTransport />);
    const element = page.container.querySelector(transport)!;
    const snapshot = await request<{ ref: string; proofs: [{ ref: string; label: string; page: number }] }>(element, "snapshot");
    const proof = snapshot.proofs[0];
    expect(proof).toMatchObject({ label: "Conduite fictive", page: 1 });
    expect(await request(element, "query", { ref: proof.ref, closed: true })).toBeNull();
    expect(await request(element, "query", { ref: proof.ref })).toEqual(proof);
    expect(await request(element, "act", { ref: proof.ref, action: "openEvidence", confirm: true })).toEqual({ ok: false });
    expect(await request(element, "act", { ref: proof.ref, action: "openEvidence" })).toEqual({ ok: false, navigation: "opened", painted: false });
    expect(first.navigate.mock.calls[1][0]).toContain("feuille=1");
    expect(await request(element, "snapshot")).toBeNull();

    const second = scope(true);
    page.rerender(<AtelierSdkPilot navigation={second.navigation} testTransport />);
    expect(await request(element, "act", { ref: proof.ref, action: "openEvidence" })).toEqual({ ok: false });
    expect(second.navigate).not.toHaveBeenCalled();
    const inFlight = request(element, "query", { ref: (await request<{ ref: string }>(element, "snapshot")).ref });
    act(() => page.unmount());
    expect(await inFlight).toBeNull();
  });

  it("lets a reader filter the visible items while refusing decision actions", async () => {
    const reader = scope(false);
    const page = render(<AtelierSdkPilot navigation={reader.navigation} testTransport />);
    const element = page.container.querySelector(transport)!;
    const view = await request<{ ref: string }>(element, "snapshot");
    expect(view).toMatchObject({ actions: ["filterGaps", "openEvidence"], proofs: [{ label: "Conduite fictive", plan: "Plan scellé.pdf" }] });
    expect(await request(element, "act", { ref: view.ref, action: "approve" })).toEqual({ ok: false });
    expect(await request(element, "act", { ref: view.ref, action: "filterGaps", filter: "review" })).toEqual({ ok: true });
    expect(reader.navigate).toHaveBeenCalledWith("revue=affaire&posteGap=review", false);
  });
});
