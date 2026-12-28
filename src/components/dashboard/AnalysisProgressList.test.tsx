import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import AnalysisProgressList from "./AnalysisProgressList";

vi.mock("next/link", async () => ({ default: (await import("@/components/navigation/ClientLink.test-utils")).ClientLink }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff-estimate-outline", () => ({ readInterruptedControlsAction: vi.fn() }));
vi.mock("@/components/takeoff/TakeoffReadingProgress", () => ({ TakeoffReadingProgress: vi.fn() }));

const original = window.location.href;
afterEach(() => {
  window.history.replaceState(null, "", original);
  vi.unstubAllGlobals();
});

it("conserve un seul lien, sans pourcentage inventé, et révèle le brief dans le dossier déjà ouvert", async () => {
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
  const path = "/dashboard/affaires/fiction?view=dossier";
  window.history.replaceState(null, "", path);
  const close = vi.fn(), onSeen = vi.fn();
  const panel = (state: AnalysisProgressLine["state"], status: string, detail: string | null = null) =>
    <AnalysisProgressList viewerKey="viewer" onSeen={onSeen} close={close} showOutline={vi.fn()} resume={vi.fn()}
      affaires={[{ id: "fiction", name: "Affaire fictive", lines: [{ id: "brief", kind: "dossier",
        state, status, detail, href: path + "#brief", updatedAt: new Date().toISOString(),
        completionKeys: state === "finished" ? ["result"] : [] }] }]} />;
  const view = render(panel("waiting", "Brief en attente de traitement"));
  const link = screen.getByRole("link");
  expect(link.getAttribute("href")).toBe(path + "#brief");
  expect(screen.queryByRole("progressbar")).toBeNull();
  view.rerender(panel("reading", "Synthèse du brief en cours"));
  expect(screen.getByRole("progressbar").hasAttribute("aria-valuenow")).toBe(false);
  expect(screen.queryByText(/%/)).toBeNull();
  view.rerender(panel("finished", "Analyse interrompue", "Des pièces restent à valider."));
  expect(screen.getByText("Des pièces restent à valider.")).toBeTruthy();
  expect(screen.queryByRole("progressbar")).toBeNull();
  view.rerender(panel("finished", "Brief prêt à relire"));
  expect(screen.getByRole("link")).toBe(link);
  const changed = new Promise(resolve => window.addEventListener("hashchange", resolve, { once: true }));
  fireEvent.click(link);
  await changed;
  expect(window.location.hash).toBe("#brief");
  expect(onSeen).toHaveBeenCalledWith(["result"]);
  expect(close).toHaveBeenCalledOnce();
  view.unmount();
});
