import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({ proposeTakeoffPageTriageAction: vi.fn() }));

import { TakeoffPageTriage } from "@/components/takeoff/TakeoffPageTriage";
import type { TakeoffPageTriage as Triage } from "@/lib/takeoff/page-triage";
import { createEmptyTakeoffPreparation, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";

const NAME = "Plan fictif niveau courant.pdf";

function triage(accepted = false): Triage {
  const page = (number: number, proposal: "exclude" | "keep" | "review") => ({
    page: number, request_fingerprint: "b".repeat(64), type: proposal === "exclude" ? "facade" as const : "reseau" as const,
    level: proposal === "keep" ? "R+1" : null, zone: null, confidence: proposal === "review" ? 0.4 : 0.95, proposal,
    status: proposal === "review" ? "to_review" as const : "proposed" as const, reason: proposal === "review" ? "low_confidence" as const : null,
  });
  return {
    source_version: "v1", page_count: 3, questions_fingerprint: "a".repeat(64), model: "gpt-6-luna", prompt_version: "takeoff-page-triage-v1",
    usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 }, generated_at: "2026-11-03T10:00:00.000Z", accepted,
    pages: [page(1, "exclude"), page(2, "keep"), page(3, "review")],
  };
}

function draft(accepted = false): TakeoffPreparation {
  const source: TakeoffPreparationSource = {
    document_id: "file-a", document_name: NAME, kind: "plan", revision: "A", source_version: "v1", pages: [], active: true, confirmed: true,
    plan_set_id: "set-a", file_path: "tenant/set/file.pdf", page_count: 3, logical_document_id: null, content_hash: null,
    source_updated_at: null, mime_type: "application/pdf", page_triage: triage(accepted),
  };
  return { ...createEmptyTakeoffPreparation(), sources: [source] };
}

function show(value: TakeoffPreparation, onChange = vi.fn()) {
  render(<TakeoffPageTriage projectId="p" draft={value} availability={{ status: "available", message: "Tri disponible.", model: "gpt-6-luna", max_pages: 60 }}
    onChange={onChange} save={vi.fn()} adopt={vi.fn()} disabled={false} onBusyChange={vi.fn()} />);
  return onChange;
}

afterEach(cleanup);

describe("TakeoffPageTriage", () => {
  it("reads each proposed page as one row: page, type, proposal and status, with its retained box", () => {
    show(draft());
    const table = within(screen.getByRole("region", { name: "Tri des pages" })).getByRole("table", { name: `Tri proposé pour ${NAME}` });
    expect(within(table).getByRole("row", { name: /^Page 1\b.*Façade.*À écarter.*Proposée/ })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /^Page 3\b.*À vérifier.*À vérifier/ })).toBeInTheDocument();
    expect(screen.getByText("Proposition à accepter")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: `Retenir la page 2 de ${NAME}` })).toBeInTheDocument();
  });

  it("writes nothing until the estimator accepts, then keeps every page but the one set aside", async () => {
    const onChange = show(draft());
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: `Accepter le tri de ${NAME}` }));
    const accepted: TakeoffPreparation = onChange.mock.calls[0][0];
    expect(accepted.sources[0].page_triage?.accepted).toBe(true);
    expect(accepted.sources[0].pages).toEqual([2, 3]);
  });

  it("has its live region in the page before its first message, which it then announces", async () => {
    const value = { ...draft(), processing: { level: "C" as const, provider: "chatgpt" as const } };
    render(<TakeoffPageTriage projectId="p" draft={{ ...value, sources: value.sources.map((source) => ({ ...source, page_triage: null })) }}
      availability={{ status: "available", message: "Tri disponible.", model: "gpt-6-luna", max_pages: 60 }}
      onChange={vi.fn()} save={vi.fn().mockResolvedValue(3)} adopt={vi.fn()} disabled={false} onBusyChange={vi.fn()} />);
    const live = screen.getByRole("region", { name: "Tri des pages" }).querySelector("[aria-live='polite']");
    expect(live).toBeInTheDocument();
    expect(live).toBeEmptyDOMElement();
    await userEvent.click(screen.getByRole("button", { name: "Proposer le tri des pages" }));
    expect(await within(live as HTMLElement).findByText(/Le tri des pages a échoué/)).toBeInTheDocument();
  });

  it("turns a page the estimator unticks into his own correction", async () => {
    const onChange = show(draft(true));
    expect(screen.getByText("Tri accepté")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: `Retenir la page 2 de ${NAME}` }));
    const corrected: TakeoffPreparation = onChange.mock.calls[0][0];
    expect(corrected.sources[0].page_triage?.pages.find((page) => page.page === 2)?.status).toBe("corrected");
  });
});
