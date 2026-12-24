import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TakeoffReadingProgress } from "@/components/takeoff/TakeoffReadingProgress";
import { ToastProvider } from "@/components/feedback/toast-provider";
import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";

import { AnalysisProgressIndicator } from "./AnalysisProgressIndicator";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

// The older page the member keeps in view while the panel is open: its tab reads it alone, one read at a time.
// The panel is a stub that shows the statuses it is given; the reads of the older page are settled by the test.
// Fictional identifiers only.
const TENANT = "00000000-0000-4000-8000-000000000001";
const USER = "00000000-0000-4000-8000-000000000002";

vi.mock("./AnalysisProgressPopover", () => ({
  default: function PanelStub({ affaires, onOpenChange, onPageChange }: {
    affaires: AnalysisProgress["affaires"]; onOpenChange(open: boolean): void; onPageChange(cursor: string | null): void;
  }) {
    return <div>
      <button type="button" onClick={() => onOpenChange(true)}>Ouvrir</button>
      <button type="button" onClick={() => onPageChange("page-2")}>Page suivante</button>
      <output>{affaires.flatMap(({ lines }) => lines.map(({ status }) => status)).join(", ")}</output>
      {affaires.flatMap(({ lines }) => lines.map(line => line.detail && <span key={line.id}>{line.detail}</span>))}
      {affaires.flatMap(({ lines }) => lines.map(line => line.readings &&
        <TakeoffReadingProgress key={line.id} readings={line.readings} compact />))}
    </div>;
  },
}));

function page(status: string, nextCursor: string | null = null): AnalysisProgress {
  const line: AnalysisProgressLine = { id: "ligne-fictive", kind: "dossier", state: "reading", status, detail: null,
    href: "/dashboard", updatedAt: "2026-11-30T09:00:00.000Z", completionKeys: [] };
  return { viewer: { tenantId: TENANT, userId: USER }, observedAt: "2026-11-30T09:00:00.000Z", nextCursor,
    affaires: [{ id: "affaire-fictive", name: "Affaire fictive", lines: [line] }] };
}
const answer = (data: AnalysisProgress) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });

it("refreshes the open notification list when a hold appears and clears, not on each poll", async () => {
  const data = page("Métré en cours");
  data.affaires[0].lines[0].kind = "takeoff";
  vi.stubGlobal("fetch", async () => answer(data));
  const view = render(<ToastProvider><AnalysisProgressIndicator tenantId={TENANT} userId={USER} active /></ToastProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(refresh).not.toHaveBeenCalled();
  data.controls = [{ name: "R+8", designation: "Siphon", itemId: USER, jobId: USER, projectId: TENANT }];
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(refresh).toHaveBeenCalledTimes(1);
  data.controls = [];
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(refresh).toHaveBeenCalledTimes(2);
  view.unmount();
});

it("retains live plan states in the dashboard and refreshes after leaving the affaire", async () => {
  const prior = window.location.href;
  const data = page("Métré en cours");
  const line = data.affaires[0].lines[0];
  line.kind = "takeoff";
  line.readings = [
    { name: "RDC", state: "running", label: "Identification et mesure IA" },
    { name: "Toiture", state: "waiting", label: "En file d’attente" },
  ];
  vi.stubGlobal("fetch", async () => answer(data));
  const open = async () => {
    const view = render(<ToastProvider><AnalysisProgressIndicator tenantId={TENANT} userId={USER} /></ToastProvider>);
    await act(() => vi.advanceTimersByTimeAsync(0));
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir" }));
    return view;
  };
  try {
    window.history.pushState(null, "", "/dashboard/affaires/affaire-fictive");
    const initial = await open();
    expect(screen.getByRole("list")).toHaveTextContent("Identification et mesure IA");
    initial.unmount();
    window.history.pushState(null, "", "/dashboard/notifications");
    const elsewhere = await open();
    expect(screen.getByRole("list")).toHaveTextContent("En file d’attente");
    line.readings[0].label = "Contrôle indépendant";
    line.readings[1] = { name: "Toiture", state: "failed", label: "Lecture non démarrée", reason: "Poste indisponible." };
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    const list = screen.getByRole("list", { name: "Avancement par plan" });
    expect(list).toHaveTextContent("Contrôle indépendant");
    expect(list).toHaveTextContent("Poste indisponible.");
    expect(list).not.toHaveTextContent("Identification et mesure IA");
    line.readings[0] = { name: "RDC", state: "review", label: "Prêt à revoir" };
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(screen.getByText("1 plan lu sur 2 · 1 en échec")).toBeVisible();
    expect(screen.getByRole("list", { name: "Avancement par plan" })).toHaveTextContent("Prêt à revoir");
    expect(screen.queryByText("Envoyé au devis")).toBeNull();
    elsewhere.unmount();
  } finally { window.history.replaceState(null, "", prior); }
});

/** The reads of the older page, in the order they were sent, each settled by the test. */
let olderReads: Array<{ settle(response: Response): void }> = [];
let visibility: DocumentVisibilityState = "visible";
function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  olderReads = [];
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    if (!String(input).includes("cursor=")) return answer(page("Première page", "page-2"));
    return new Promise<Response>((resolve) => olderReads.push({ settle: resolve }));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("updates the selected piece in the open panel, then clears its position when classification ends", async () => {
  const data = page("Classement des documents en cours");
  const line = data.affaires[0].lines[0];
  line.detail = "Pièce 15 sur 28";
  vi.stubGlobal("fetch", async () => answer(data));
  const view = render(<ToastProvider><AnalysisProgressIndicator tenantId={TENANT} userId={USER} /></ToastProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(screen.getByRole("button", { name: "Ouvrir" }));
  expect(screen.getByText("Pièce 15 sur 28")).toBeVisible();
  line.detail = "Pièce 16 sur 28";
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.getByText("Pièce 16 sur 28")).toBeVisible();
  line.detail = null;
  line.state = "finished";
  line.status = "28 pièces classées";
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(screen.queryByText(/Pièce \d+ sur 28/)).toBeNull();
  view.unmount();
});

it("reads the older page in view one read at a time, so an earlier answer never replaces a later one", async () => {
  const view = render(<ToastProvider><AnalysisProgressIndicator tenantId={TENANT} userId={USER} /></ToastProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(screen.getByRole("button", { name: "Ouvrir" }));
  fireEvent.click(screen.getByRole("button", { name: "Page suivante" }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(olderReads).toHaveLength(1);

  // The member switches tabs and back while the read of the older page is pending.
  await act(async () => {
    setVisibility("hidden");
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(olderReads).toHaveLength(1);

  // Every read sent is answered, the last one sent first: what shows is the answer of the last read sent.
  const answers = olderReads.map((_, index) => index === olderReads.length - 1 ? "Analyse terminée" : "Analyse en cours");
  for (const index of [...olderReads.keys()].reverse()) {
    await act(async () => {
      olderReads[index].settle(answer(page(answers[index])));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(screen.getByRole("status")).toHaveTextContent("Analyse terminée");
  view.unmount();
});
