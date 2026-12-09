import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FIXTURE_PROJECT, fixtureActivityResponse, fixtureRequest } from "@/lib/takeoff/request-activity.test-fixtures";

vi.mock("./useTakeoffRequestActivity", () => ({
  useTakeoffRequestActivity: () => ({ data: undefined, kept: undefined, error: undefined, isLoading: false, mutate: vi.fn(), refreshMs: 0 }),
}));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: vi.fn(), readTakeoffPaymentOptionsAction: vi.fn() }));
vi.mock("@/lib/takeoff/client", () => ({ cancelTakeoffJob: vi.fn(), resubmitTakeoffJob: vi.fn(), isTakeoffApiError: () => false }));
// The reading card, reduced to whether it is handed the request's gesture.
vi.mock("./TakeoffAnalysisOverview", async (importOriginal) => ({
  ...await importOriginal<typeof import("./TakeoffAnalysisOverview")>(),
  TakeoffAnalysisOverview: ({ onRequestChanged }: { onRequestChanged?: () => void }) => onRequestChanged
    ? <button type="button" onClick={onRequestChanged}>Geste de la lecture</button> : <p>Lecture sans geste</p>,
}));

import { TakeoffRequestActivity } from "./TakeoffRequestActivity";
import { useTakeoffRequestHistory } from "./TakeoffRequestActivityHistory";
import { TakeoffZoneShown } from "./takeoff-zone-shown";

const held = fixtureRequest(null, [], { action: { kind: "resume", label: "Reprendre avec mon forfait", mandateRevision: 7 } });

function Panel(props: Pick<ComponentProps<typeof TakeoffRequestActivity>, "overviewOnly" | "onChanged">) {
  const history = useTakeoffRequestHistory({ viewerKey: "tenant:member", projectId: FIXTURE_PROJECT, linked: false, includeStandaloneHistory: true });
  return <TakeoffRequestActivity projectId={FIXTURE_PROJECT} viewerKey="tenant:member" linked={null} history={history}
    live={{ data: fixtureActivityResponse(held, { live: false }), error: undefined, isLoading: false, refused: false, refreshMs: 0,
      checkedAt: null, refresh: vi.fn() }}
    overview={{ canManageTemplate: false, emptyAction: null, reviewLeads: true, standaloneJobs: [] }}
    onShowLatest={vi.fn()} {...props} />;
}

afterEach(cleanup);

describe("TakeoffRequestActivity, where the reading card is all it shows of a request", () => {
  it("hands the request's gesture to the reading card, and tells the page when it was made", () => {
    const onChanged = vi.fn();
    render(<Panel overviewOnly onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Geste de la lecture" }));
    expect(onChanged).toHaveBeenCalled();
    // No request panel in this view: the card's gesture is the only one.
    expect(screen.queryByRole("button", { name: /Reprendre avec/ })).toBeNull();
  });

  it("leaves the gesture to the affaire's zone when the page shows it beside", () => {
    render(<TakeoffZoneShown.Provider value><Panel overviewOnly onChanged={vi.fn()} /></TakeoffZoneShown.Provider>);
    expect(screen.getByText("Lecture sans geste")).toBeVisible();
  });

  it("keeps the gesture in the request panel of the full page", () => {
    render(<Panel onChanged={vi.fn()} />);
    expect(screen.getByText("Lecture sans geste")).toBeVisible();
    expect(screen.getByRole("button", { name: "Reprendre avec mon forfait" })).toBeInTheDocument();
  });
});
