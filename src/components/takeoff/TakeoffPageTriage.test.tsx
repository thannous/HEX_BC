import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => vi.fn());
const request = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/affaires/_actions/takeoff-preparation", () => ({ proposeTakeoffPageTriageAction: request, rankTakeoffSheetsAction: local }));

import { TakeoffPageTriage, TriagedPages } from "@/components/takeoff/TakeoffPageTriage";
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

/** The proposed pages of the plan, as its row of the register shows them. */
function showPages(source: TakeoffPreparationSource, onUpdate = vi.fn()) {
  render(<TriagedPages source={source} disabled={false} onUpdate={onUpdate} />);
  return onUpdate;
}

afterEach(() => { cleanup(); request.mockReset(); local.mockReset(); });

describe("TakeoffPageTriage", () => {
  it("never sends an active draft plan omitted from the current launch for paid or local page sorting", async () => {
    const value = draft();
    value.processing = { level: "C", provider: "chatgpt" };
    value.sources.push({ ...value.sources[0], document_id: "file-b", document_name: "B.pdf", page_triage: null });
    request.mockResolvedValue({ ok: true, data: { state: { revision: 4 }, outcome: { message: "Tri proposé.", stop_reason: null } } });
    local.mockResolvedValue({ ok: true, data: { sheets: [], error: null } });
    render(<TakeoffPageTriage projectId="p" draft={value} selectedIds={new Set(["file-b"])}
      availability={{ status: "available", message: "", model: "gpt-6-luna", max_pages: 60 }}
      onChange={vi.fn()} save={vi.fn().mockResolvedValue(3)} adopt={vi.fn()} disabled={false} onBusyChange={vi.fn()} />);
    expect(screen.getByText(/Le tri porte sur 1 plan du lancement/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Proposer le tri des pages" }));
    expect(request.mock.calls).toEqual([[{ projectId: "p", expectedRevision: 3, documentId: "file-b" }]]);
    await userEvent.click(screen.getByRole("button", { name: "Classer sans IA" }));
    expect(local.mock.calls.map(([input]) => input.documentId)).toEqual(["file-b"]);
  });

  it("ranks without Decisions or a write, keeps scans visible, and only edits the explicit selection", async () => {
    const value = draft();
    value.sources[0].page_triage = null;
    local.mockResolvedValue({ ok: true, data: { sheets: [
      { page: 1, type: "reseau", trades: ["CVC"], uncertain: false, basis: "title" },
      { page: 2, type: null, trades: [], uncertain: true, basis: "none" },
      { page: 3, type: "schema", trades: ["Plomberie"], uncertain: false, basis: "text" },
    ], error: null } });
    const onChange = show(value);
    expect(local).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Classer sans IA" }));
    expect(local).toHaveBeenCalledWith({ projectId: "p", documentId: "file-a", sourceVersion: "v1" });
    await userEvent.selectOptions(await screen.findByRole("combobox"), "Plomberie");
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(3);
    expect(rows[0]).toHaveTextContent("Page 3");
    expect(rows[1]).toHaveTextContent(/Page 2.*À vérifier/);
    expect(rows[2]).toHaveTextContent("Page 1");
    expect(onChange).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    await userEvent.click(within(rows[2]).getByRole("checkbox"));
    expect(onChange.mock.calls[0][0].sources[0]).toMatchObject({ pages: [2, 3], confirmed: false, page_triage: null });
  });

  it("retries only failed plans and lets the last page be reselected without another read", async () => {
    const value = draft();
    const plan = { ...value.sources[0], page_count: 1, page_triage: null };
    value.sources = [plan, { ...plan, document_id: "file-b", document_name: "B.pdf" }];
    const response = { ok: true, data: { sheets: [
      { page: 1, type: "reseau", trades: ["CVC"], uncertain: false, basis: "title" },
    ], error: null } };
    local.mockResolvedValueOnce(response).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(response);
    const onChange = vi.fn();
    const view = (current: TakeoffPreparation) => <TakeoffPageTriage projectId="p" draft={current} availability={null}
      selectedIds={new Set(current.sources.filter(s => s.active).map(s => s.document_id))}
      onChange={onChange} save={vi.fn()} adopt={vi.fn()} disabled={false} onBusyChange={vi.fn()} />;
    const { rerender } = render(view(value));
    expect(screen.queryByRole("button", { name: "Proposer le tri des pages" })).toBeNull();
    expect(screen.queryByText("Détails du tri")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Classer sans IA" }));
    await userEvent.click(await screen.findByRole("button", { name: /Classer les plans restants/ }));
    expect(local.mock.calls.map(([input]) => input.documentId)).toEqual(["file-a", "file-b", "file-b"]);
    await userEvent.selectOptions(screen.getByRole("combobox"), "CVC");
    const box = () => screen.getByRole("checkbox", { name: /B\.pdf$/ });
    await userEvent.click(box());
    rerender(view(onChange.mock.calls[0][0]));
    expect(box()).not.toBeChecked();
    expect(screen.getByRole("combobox")).toHaveValue("CVC");
    await userEvent.click(box());
    expect(onChange.mock.calls[1][0].sources[1]).toMatchObject({ active: true, pages: [] });
    expect(local).toHaveBeenCalledTimes(3);
    rerender(view({ ...value, sources: [{ ...plan, source_version: "v2" }] }));
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("reads each proposed page as one row: page, type, proposal and status, with its retained box", () => {
    showPages(draft().sources[0]);
    const table = screen.getByRole("table", { name: `Tri proposé pour ${NAME}` });
    expect(within(table).getByRole("row", { name: /^Page 1\b.*Façade.*À écarter.*Proposée/ })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /^Page 3\b.*À vérifier.*À vérifier/ })).toBeInTheDocument();
    expect(screen.getByText("Proposition à accepter")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: `Retenir la page 2 de ${NAME}` })).toBeInTheDocument();
  });

  it("writes nothing until the estimator accepts, then keeps every page but the one set aside", async () => {
    const onUpdate = showPages(draft().sources[0]);
    expect(onUpdate).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: `Accepter le tri de ${NAME}` }));
    const accepted: TakeoffPreparationSource = onUpdate.mock.calls[0][0];
    expect(accepted.page_triage?.accepted).toBe(true);
    expect(accepted.pages).toEqual([2, 3]);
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

  it("reports a quota once and leaves the next document unsent", async () => {
    const value = draft();
    value.processing = { level: "C", provider: "chatgpt" };
    const source = { ...value.sources[0], page_triage: null };
    value.sources = [source, { ...source, document_id: "file-b", document_name: "B.pdf" }];
    const state = { revision: 4 };
    request.mockResolvedValueOnce({ ok: true, data: { state, outcome: { message: "Quota épuisé.", stop_reason: "quota" } } });
    const adopt = vi.fn();
    render(<TakeoffPageTriage projectId="p" draft={value} availability={{ status: "available", message: "", model: "gpt-6-luna", max_pages: 60 }}
      onChange={vi.fn()} save={vi.fn().mockResolvedValue(3)} adopt={adopt} disabled={false} onBusyChange={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Proposer le tri des pages" }));
    expect(await screen.findByText(/Quota épuisé.*B.pdf/)).not.toBeVisible();
    await userEvent.click(screen.getByText("Détails du tri"));
    expect(screen.getByText(/Quota épuisé.*B.pdf/)).toBeVisible();
    expect(adopt).toHaveBeenCalledWith(state);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith({ projectId: "p", expectedRevision: 3, documentId: "file-a" });
  });

  it("revalidates completed active plans on resume after a scope edit before asking for the remaining documents", async () => {
    const value = draft();
    value.processing = { level: "C", provider: "chatgpt" };
    value.scope.levels = ["GANTRY"];
    const interrupted = triage();
    interrupted.pages[2].reason = "quota";
    value.sources.push({ ...value.sources[0], document_id: "file-b", document_name: "B.pdf", page_triage: interrupted },
      { ...value.sources[0], document_id: "file-c", document_name: "C.pdf", page_triage: null },
      { ...value.sources[0], document_id: "file-d", document_name: "D.pdf", active: false });
    for (const revision of [4, 5, 6]) {
      request.mockResolvedValueOnce({ ok: true, data: { state: { revision }, outcome: { message: "Tri proposé.", stop_reason: null } } });
    }
    render(<TakeoffPageTriage projectId="p" draft={value} availability={{ status: "available", message: "", model: "gpt-6-luna", max_pages: 60 }}
      onChange={vi.fn()} save={vi.fn().mockResolvedValue(3)} adopt={vi.fn()} disabled={false} onBusyChange={vi.fn()} />);
    expect(screen.getByText(/Quota épuisé/)).toBeVisible();
    expect(screen.getByText("5 réponses conservées · 1 page à reprendre · 1 document à traiter")).toBeVisible();
    expect(request).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Reprendre le tri" }));
    expect(request.mock.calls).toEqual([
      [{ projectId: "p", expectedRevision: 3, documentId: "file-a" }],
      [{ projectId: "p", expectedRevision: 4, documentId: "file-b" }],
      [{ projectId: "p", expectedRevision: 5, documentId: "file-c" }],
    ]);
  });

  it("keeps a long selection behind a focusable disclosure with the billing notice before resuming", async () => {
    const value = draft();
    value.processing = { level: "C", provider: "chatgpt" };
    const proposal = value.sources[0].page_triage!;
    proposal.page_count = 100;
    proposal.pages = Array.from({ length: 100 }, (_, index) => ({
      ...proposal.pages[2], page: index + 1, reason: index === 0 ? "quota" : "stopped",
    }));
    show(value);
    showPages(value.sources[0]);
    const action = screen.getByRole("button", { name: "Reprendre le tri" });
    expect(action).toHaveAccessibleDescription("API Decisions facturée séparément du forfait ChatGPT.");
    expect(screen.getByText(/100 pages à reprendre/)).toBeVisible();
    expect(screen.getByText(/Pages à reprendre · 1,/)).not.toBeVisible();
    const summary = screen.getByRole("button", { name: "Sélection actuelle · 100 sur 100 retenues" });
    summary.focus();
    expect(summary).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/Pages à reprendre · 1,/)).toBeVisible();
    expect(screen.getByRole("region", { name: `Sélection des pages de ${NAME}` })).toHaveAttribute("tabindex", "0");
    await userEvent.keyboard("{Enter}");
    expect(screen.getByText(/Pages à reprendre · 1,/)).not.toBeVisible();
    expect(request).not.toHaveBeenCalled();
  });

  it("turns a page the estimator unticks into his own correction", async () => {
    const onUpdate = showPages(draft(true).sources[0]);
    expect(screen.getByText("Tri accepté")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: `Retenir la page 2 de ${NAME}` }));
    const corrected: TakeoffPreparationSource = onUpdate.mock.calls[0][0];
    expect(corrected.page_triage?.pages.find((page) => page.page === 2)?.status).toBe("corrected");
  });
});
