import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/feedback/toast-provider";
import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";

import { AnalysisProgressIndicator } from "./AnalysisProgressIndicator";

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
