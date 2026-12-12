import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useContext } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { TakeoffToolsProvider } from "./TakeoffToolsProvider";
import { TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext } from "./takeoff-tool-view";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("./TakeoffPageTools", () => {
  loaded();
  return { default: () => <span>Outils de la liste</span> };
});
vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname }));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

it("keeps the review store and permissions without loading list tools on a direct review visit", async () => {
  const base = "/dashboard/affaires/p/takeoff";
  function Review() {
    const store = useContext(TakeoffToolViewContext);
    const enabled = useContext(TakeoffBrowserToolsEnabledContext);
    return store && !enabled ? <span>Revue seule</span> : null;
  }
  const screen = () => <TakeoffToolsProvider projectId="p" tenantId="t" userId="u" enabled={false}>
    <Review />
  </TakeoffToolsProvider>;
  window.history.replaceState(null, "", base + "/job/review");
  const view = render(screen());
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(view.getByText("Revue seule")).toBeTruthy();
  expect(loaded).not.toHaveBeenCalled();

  window.history.pushState(null, "", base);
  view.rerender(screen());
  await waitFor(() => expect(view.getByText("Outils de la liste")).toBeTruthy());
  expect(loaded).toHaveBeenCalledTimes(1);
  window.history.pushState(null, "", base + "/job/review");
  view.rerender(screen());
  expect(view.queryByText("Outils de la liste")).toBeNull();
});
