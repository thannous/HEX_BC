import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  BoundedTakeoffPreparationPanel, PREPARATION_PANEL_LOAD_TIMEOUT_MS,
} from "@/components/takeoff/LazyTakeoffPreparationPanel";
import type { TakeoffPreparationPanel } from "@/components/takeoff/TakeoffPreparationPanel";

type Props = ComponentProps<typeof TakeoffPreparationPanel>;
type PanelModule = { TakeoffPreparationPanel: ComponentType<Props> };

const LOADING = "Chargement de la préparation…";
const RETRY = "Réessayer le chargement de la préparation";
const props = { projectId: "project-1", planSetId: "plan-set-1", onLaunch: vi.fn() } as unknown as Props;
const panel: PanelModule = { TakeoffPreparationPanel: ({ planSetId }: Props) => <p>Panneau chargé {planSetId}</p> };

function deferred() {
  let resolve!: (value: PanelModule) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<PanelModule>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

async function settle() {
  await act(async () => { await Promise.resolve(); });
}

describe("LazyTakeoffPreparationPanel", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
  afterEach(() => { cleanup(); vi.useRealTimers(); });

  it("shows the panel once its code arrives within the bound", async () => {
    const first = deferred();
    render(<BoundedTakeoffPreparationPanel {...props} load={() => first.promise} />);
    expect(screen.getByRole("status")).toHaveTextContent(LOADING);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS - 1); });
    first.resolve(panel);
    await settle();
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    expect(screen.queryByRole("button", { name: RETRY })).not.toBeInTheDocument();
  });

  it("offers the retry instead of loading forever when the code never arrives", async () => {
    render(<BoundedTakeoffPreparationPanel {...props} load={() => new Promise<PanelModule>(() => undefined)} />);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS - 1); });
    expect(screen.getByRole("status")).toHaveTextContent(LOADING);
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText(LOADING)).not.toBeInTheDocument();
    expect(screen.getByText(/La préparation n.a pas pu être chargée/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: RETRY })).toBeInTheDocument();
  });

  it("loads again on retry after a timed-out load", async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<BoundedTakeoffPreparationPanel {...props} load={load} />);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    expect(load).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent(LOADING);
    second.resolve(panel);
    await settle();
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
  });

  it("takes a late first module after the retry started, and the retry's own result changes nothing", async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<BoundedTakeoffPreparationPanel {...props} load={load} />);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    first.resolve(panel);
    await settle();
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
    second.reject(new Error("chunk"));
    await settle();
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: RETRY })).not.toBeInTheDocument();
  });

  it("replaces the alert with a module that arrives late, without a retry", async () => {
    const first = deferred();
    render(<BoundedTakeoffPreparationPanel {...props} load={() => first.promise} />);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    expect(screen.getByRole("button", { name: RETRY })).toBeInTheDocument();
    first.resolve(panel);
    await settle();
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
  });

  it("keeps the timed-out first attempt from failing a retry that is still within its bound", async () => {
    const first = deferred();
    const second = deferred();
    const load = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<BoundedTakeoffPreparationPanel {...props} load={load} />);
    await act(async () => { vi.advanceTimersByTime(PREPARATION_PANEL_LOAD_TIMEOUT_MS); });
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    first.reject(new Error("chunk"));
    await settle();
    expect(screen.getByRole("status")).toHaveTextContent(LOADING);
    expect(screen.queryByRole("button", { name: RETRY })).not.toBeInTheDocument();
  });

  it("shows the alert at once when the code fails to load, and its retry loads again", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("chunk")).mockResolvedValueOnce(panel);
    render(<BoundedTakeoffPreparationPanel {...props} load={load} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: RETRY }));
    await settle();
    expect(screen.getByText("Panneau chargé plan-set-1")).toBeInTheDocument();
  });
});
