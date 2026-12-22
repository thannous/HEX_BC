import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Review of the redrawn send dialogs (2026-12-05): « Envoyer au devis » for a takeoff, on its real components, the network
// answering as the test says. Each case is a finding written before its fix: a refusal that hid why the confirmation is
// disabled, « seul un administrateur peut forcer » said to an administrator, a receipt its hosts never showed. Fictional
// values only.

const network = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn(), settle: vi.fn(), patch: vi.fn(), toast: vi.fn(), toastError: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: network.push }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: network.toast, error: network.toastError }) }));
vi.mock("@/lib/estimates/client-locks", () => ({ releaseEstimateDraftLock: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/takeoff/apply-draft-lock", () => ({
  ensureTakeoffApplyDraftLock: vi.fn().mockResolvedValue({ acquired: true, shouldRelease: false, errorMessage: null }),
}));
vi.mock("@/lib/takeoff/client", async () => ({
  previewTakeoffSend: network.preview, sendTakeoffJobToEstimate: network.send, settleTakeoffSendDuplicates: network.settle,
  patchTakeoffItems: network.patch,
  isTakeoffApiError: (await import("@/lib/takeoff/client-http")).isTakeoffApiError,
}));

import { TakeoffSendDialog } from "@/components/takeoff/takeoff-send/TakeoffSendDialog";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffSendPreviewResponse as Preview, TakeoffSendResponse } from "@/lib/takeoff/send-contracts";

const job = "00000000-0000-4000-8000-000000000101";
const item = "00000000-0000-4000-8000-000000000102";
const version = "00000000-0000-4000-8000-000000000103";
const section = "00000000-0000-4000-8000-000000000104";
const line = "00000000-0000-4000-8000-000000000105";
const draft = { kind: "existing_draft", version_id: version } as const;

const response = (overrides: Partial<Preview> = {}): Preview => ({
  job_id: job, fingerprint: "a".repeat(64), destinations: [{ destination: draft, label: "V1 · brouillon", blocked: null }],
  destination: draft, destination_label: "V1 · brouillon", section: { kind: "existing", id: section, title: "Plomberie" },
  section_options: [{ id: section, label: "Plomberie" }], new_section_title: "Métré", blocked: null, engine: 3,
  lines: [{ takeoff_item_id: item, designation: "Tube fictif", quantity: 12, unit: "ml", source_file_name: "plan-fictif.pdf",
    source_page: 1, renamed_from: null, target: { kind: "new_line" } }],
  left_out: [], price_rules_ignored: [], reservations: [],
  estimate_lines: [{ change: "created", section_title: "Plomberie", title: "Tube fictif", unit: "ml", quantity: 12,
    quantity_before: null, unit_price_ht_cents: null, takeoff_item_ids: [item] }],
  outcome_pending: null,
  controls: { evaluated_for: "existing_draft", not_evaluated_reason: null, cross_takeoff: { duplicates: "evaluated", coverage: "evaluated" },
    blocked_items: [], medium_items: [], threshold: 0.6 },
  page_proposal: null,
  impact: { sent_count: 1, accumulated_count: 0, version_created: false, section_created: false },
  ...overrides,
});
const blockedItem = { item_id: item, designation: "Tube fictif", confidence: 0.2, is_verified: false, reasons: ["low_confidence" as const] };
const sent: TakeoffSendResponse = { job_id: job, receipt_id: "00000000-0000-4000-8000-000000000106",
  request_id: "00000000-0000-4000-8000-000000000107", replayed: false, version_id: version, version_created: false,
  created_count: 1, updated_count: 0, removed_count: 0, ignored_count: 0, lines_created: [line], lines_updated: [], lines_removed: [],
  sections_changed: [section] };

const view = (props: { isAdmin?: boolean; jobLevel?: string; onSent?: (response: TakeoffSendResponse) => void; onLinesChanged?: () => void } = {}) => (
  <TakeoffSendDialog open jobId={job} isAdmin={props.isAdmin ?? false} jobLevel={props.jobLevel ?? "B"} onOpenChange={() => undefined}
    onSent={props.onSent ?? (() => undefined)} onLinesChanged={props.onLinesChanged} />
);
const sendButton = () => screen.getByRole("button", { name: /^Envoyer \d+ lignes? dans V1$/ });
const REASSURANCE = "Rien n’est écrit dans un devis avant votre confirmation : ni version, ni section, ni quantité.";

beforeEach(() => {
  vi.clearAllMocks();
  network.preview.mockResolvedValue(response());
});

describe("TakeoffSendDialog", () => {
  it("keeps saying why nothing can be confirmed beside a refusal, once the preview read again holds it back", async () => {
    let refused = false;
    network.preview.mockImplementation(async () => refused
      ? response({ blocked: { reason: "plan_send_pending", message: "Un autre envoi de ce métré est en cours." },
        estimate_lines: null, impact: { sent_count: 0, accumulated_count: 0, version_created: false, section_created: false } })
      : response());
    network.send.mockImplementation(async () => {
      refused = true;
      throw new TakeoffApiError("Le métré a changé depuis l’aperçu. Rien n’a été écrit.", 409, null, "CONFLICT");
    });
    render(view());
    await waitFor(() => expect(sendButton()).toBeEnabled());
    expect(screen.getByText(REASSURANCE)).toBeVisible();
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Le métré a changé depuis l’aperçu."));
    await waitFor(() => expect(screen.getAllByRole("status").some((status) =>
      status.textContent?.includes("Un autre envoi de ce métré est en cours."))).toBe(true));
    expect(screen.queryByText(REASSURANCE)).toBeNull();
    const button = screen.getByRole("button", { name: /^Envoyer \d+ lignes? dans V1$/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/a changé depuis l’aperçu.*Un autre envoi de ce métré est en cours\./);
  });

  // Dogfood N83-N84: the draft made from the DPGF was offered like any other, refused only once chosen, and the dialog
  // then promised « Envoyer 0 ligne dans V2 » and a comparison « une fois la destination choisie ».
  it("names a draft that holds DPGF lines before it is chosen, and counts no line for a destination that refuses the send", async () => {
    const dpgf = { kind: "existing_draft", version_id: "00000000-0000-4000-8000-000000000108" } as const;
    const destinations = [{ destination: dpgf, label: "V2 — Import DPGF · brouillon", blocked: "dpgf_reconciliation_required" as const },
      { destination: draft, label: "V1 · brouillon", blocked: null }];
    network.preview.mockResolvedValue(response({
      destinations, destination: dpgf, destination_label: "V2 — Import DPGF · brouillon", section: null, section_options: [],
      blocked: { reason: "dpgf_reconciliation_required", message: "Ce devis contient des lignes DPGF." }, engine: null, lines: [],
      estimate_lines: null,
      controls: { evaluated_for: null, not_evaluated_reason: null, cross_takeoff: null, blocked_items: [], medium_items: [], threshold: 0 },
      impact: { sent_count: 0, accumulated_count: 0, version_created: false, section_created: false },
    }));
    render(view());
    const choice = await screen.findByRole("combobox", { name: "Devis qui reçoit le métré" });
    expect(within(choice).getByRole("option", { name: "V2 — Import DPGF · brouillon (lignes DPGF : envoi impossible)" })).toBeInTheDocument();
    expect(within(choice).getByRole("option", { name: "V1 · brouillon" })).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Envoyer au devis" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Ce devis contient des lignes DPGF\./);
    const dialog = screen.getByRole("dialog");
    expect(dialog).not.toHaveTextContent(/0 ligne|0 mesure|une fois la destination choisie/);
    expect(dialog).toHaveTextContent("Lignes non comptées : ce devis ne peut pas recevoir ce métré.");
  });

  it("keeps the lines counted for a refusal that comes with them: a destination to choose, a draft being saved", async () => {
    const other = { kind: "existing_draft", version_id: "00000000-0000-4000-8000-000000000109" } as const;
    const destinations = [{ destination: draft, label: "V1 · brouillon", blocked: null }, { destination: other, label: "V2 · brouillon", blocked: null }];
    network.preview.mockResolvedValue(response({ destinations, destination: null, destination_label: null, section: null,
      blocked: { reason: "choose_destination", message: "Plusieurs brouillons peuvent recevoir ce métré." }, estimate_lines: null,
      controls: { ...response().controls, evaluated_for: null, cross_takeoff: null } }));
    const { unmount } = render(view());
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveTextContent("1 mesure retenue"));
    expect(dialog).toHaveTextContent(/1\s*ligne part/);
    expect(dialog).toHaveTextContent("une fois la destination choisie");
    expect(dialog).not.toHaveTextContent("Lignes non comptées");
    unmount();
    network.preview.mockResolvedValue(response({ blocked: { reason: "draft_locked", message: "Ce brouillon est en cours d’enregistrement." },
      estimate_lines: null }));
    render(view());
    const locked = await screen.findByRole("button", { name: "Envoyer 1 ligne dans V1" });
    expect(locked).toBeDisabled();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("Lignes non comptées");
  });

  it("tells only a member who cannot force that an administrator can", async () => {
    network.preview.mockResolvedValue(response({ controls: { ...response().controls, blocked_items: [blockedItem] } }));
    const { unmount } = render(view({ isAdmin: false }));
    await waitFor(() => expect(sendButton()).toHaveAccessibleDescription(/seul un administrateur peut forcer leur envoi/));
    unmount();
    render(view({ isAdmin: true }));
    await waitFor(() => expect(sendButton()).toHaveAccessibleDescription(/forcez leur application ci-dessus/));
    expect(screen.queryByText(/seul un administrateur/)).toBeNull();
  });

  it("hands the sent estimate to its host and opens it on the first line written, with no receipt of its own", async () => {
    network.send.mockResolvedValue(sent);
    const onSent = vi.fn();
    render(view({ onSent }));
    await waitFor(() => expect(sendButton()).toBeEnabled());
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalledWith(sent));
    expect(network.toast).toHaveBeenCalledTimes(1);
    expect(network.push).toHaveBeenCalledWith(`/dashboard/estimates/${version}/edit?focusItemId=${line}`);
    expect(screen.queryByRole("link", { name: /devis/i })).toBeNull();
  });
});

// The band two sheets of a level both draw: one gesture for all its lines, shown and undone here before the send. Ways it
// fails: the lines are settled for another choice than the one previewed, the review behind keeps the old quantities, a
// refusal leaves the old figures on screen, the same duplicates are listed twice, or what was taken for one estimate is
// sent to another that does not count the other line, unsaid.
describe("TakeoffSendDialog — lengths two sheets both draw", () => {
  const whole = "00000000-0000-4000-8000-000000000110";
  const open = { settled: [], to_check: [], open: [
    { item_id: item, designation: "Tube fictif", unit: "ml", quantity: 12, keeps: 9.5, other: "« Tube fictif » (Z1)" },
    { item_id: whole, designation: "Tube court", unit: "ml", quantity: 1.5, keeps: null, other: "« Tube court » (Z1)" }] };
  const settled = { open: [], to_check: [], settled: [
    { item_id: item, designation: "Tube fictif", unit: "ml", quantity: 9.5, updated_at: "2026-12-01T00:00:00Z", restores: 12,
      other: "« Tube fictif » (Z1)", counted: true },
    { item_id: whole, designation: "Tube court", unit: "ml", quantity: 1.5, updated_at: "2026-12-01T00:00:01Z", restores: null,
      other: null, counted: true }] };
  const duplicateOnly = { item_id: item, designation: "Tube fictif", confidence: 0.95, rule_failures: [{ rule: "zone_overlap" as const,
    code: "ZONE_OVERLAP_DUPLICATE", reason: "Tronçon compté aussi sur une autre page.", acceptable: true }] };
  const region = () => screen.findByRole("region", { name: "En double sur une autre feuille" });

  it("counts them once by one gesture, then puts them back by another", async () => {
    let duplicates: Preview["duplicates"] = open;
    network.preview.mockImplementation(async () => response({ duplicates }));
    network.settle.mockImplementation(async () => { duplicates = settled; return { job_id: job, settled_count: 2 }; });
    network.patch.mockImplementation(async () => { duplicates = open; return { results: [{ success: true }, { success: true }] }; });
    const onLinesChanged = vi.fn();
    render(view({ onLinesChanged }));

    expect(await region()).toHaveTextContent("4 m · 2 lignes");
    fireEvent.click(within(await region()).getByRole("button", { name: "Détail" }));
    expect(within(await region()).getByRole("list", { name: "Lignes en double" })).toHaveTextContent(/12 → 9,5 ml.*1,5 → 0 ml/);
    fireEvent.click(within(await region()).getByRole("button", { name: "Compter une seule fois" }));
    expect(sendButton()).toBeDisabled();
    await waitFor(async () => expect(await region()).toHaveTextContent("−4 m · 2 lignes comptées une seule fois"));
    expect(network.settle).toHaveBeenCalledExactlyOnceWith(job, { fingerprint: "a".repeat(64) });
    expect(onLinesChanged).toHaveBeenCalledTimes(1);

    fireEvent.click(within(await region()).getByRole("button", { name: "Rétablir" }));
    await waitFor(async () => expect(await region()).toHaveTextContent("4 m · 2 lignes"));
    expect(network.patch).toHaveBeenCalledExactlyOnceWith(job, { items: [
      { item_id: item, updated_at: "2026-12-01T00:00:00Z", fields: { quantity: 12 } },
      { item_id: whole, updated_at: "2026-12-01T00:00:01Z", fields: { is_excluded: false, exclusion_reason: null } }] });
    expect(onLinesChanged).toHaveBeenCalledTimes(2);
    expect(network.send).not.toHaveBeenCalled();
  });

  it("says what another estimate does not count, refuses the send, and puts back those lines only", async () => {
    const [reduced, aside] = settled.settled;
    const elsewhere = { open: [], to_check: [], settled: [{ ...reduced, other: null, counted: false }, aside] };
    let preview = response({ duplicates: elsewhere, estimate_lines: null,
      blocked: { reason: "duplicate_counted_nowhere", message: "Doublons retirés mais comptés nulle part." } });
    network.preview.mockImplementation(async () => preview);
    network.patch.mockImplementation(async () => { preview = response({ duplicates: { ...settled, settled: [aside] } }); return { results: [{ success: true }] }; });
    render(view());

    expect(await region()).toHaveTextContent(/−2,5 m · 1 ligne dont la copie n’est pas comptée telle quelle dans ce devis.*−1,5 m · 1 ligne comptée une seule fois/);
    expect(sendButton()).toBeDisabled();
    expect(sendButton()).toHaveAccessibleDescription("Doublons retirés mais comptés nulle part.");
    fireEvent.click(within(await region()).getByRole("button", { name: "Rétablir", description: /n’est pas comptée/ }));
    await waitFor(() => expect(sendButton()).toBeEnabled());
    expect(network.patch).toHaveBeenCalledExactlyOnceWith(job, { items: [
      { item_id: item, updated_at: "2026-12-01T00:00:00Z", fields: { quantity: 12 } }] });
    expect(await region()).toHaveTextContent("−1,5 m · 1 ligne comptée une seule fois");
  });

  it("names the lines already sent to look at again, without a gesture nor holding the send", async () => {
    network.preview.mockResolvedValue(response({ duplicates: { open: [], settled: [], to_check: [
      { item_id: item, designation: "Tube fictif", unit: "ml", length: 2.5, other: "« Tube fictif » (Z1)" }] } }));
    render(view());
    expect(await region()).toHaveTextContent("2,5 m · 1 ligne d’un métré déjà envoyé à revoir");
    fireEvent.click(within(await region()).getByRole("button", { name: "Détail" }));
    expect(within(await region()).getByRole("list", { name: "Lignes à revoir" })).toHaveTextContent("Tube fictif · comptée par « Tube fictif » (Z1)2,5 ml");
    expect(within(await region()).queryByRole("button", { name: /Compter|Rétablir/ })).toBeNull();
    expect(sendButton()).toBeEnabled();
  });

  it("offers the gesture after the pages to decide, for the decisions made", async () => {
    const [earlier, old, key] = ["00000000-0000-4000-8000-000000000111", "00000000-0000-4000-8000-000000000112", "page"];
    const page_proposal: Preview["page_proposal"] = { job_id: job, version_id: version,
      pages: [{ key, document: { plan_file_id: null, content_hash: null, logical_document_id: null, file_name: "plan-fictif.pdf" },
        file_name: "plan-fictif.pdf", page: 1, earlier_job_ids: [earlier], lines: [{ id: line, item_ids: [old] }], new_line_ids: [item],
        dpgf_fed_again: [], ambiguous_document: false, keep_both_refused: null }],
      lines: [{ id: line, title: "Tube fictif", unit_key: "m", quantity: 11, measured_quantity: 11, changed_by_hand: false,
        updated_at: "2026-12-01T00:00:00Z", unit_price_ht_cents: null, dpgf_target: false, assembly: false, outside_pages: false,
        sources: [{ id: old, quantity: 11 }], length_factor: 1 }],
      new_lines: [{ id: item, designation: "Tube fictif", unit: "ml", quantity: 12, unit_key: "m", candidates: [{ key, line_ids: [line] }] }],
      pairs: [{ takeoff_item_id: item, estimate_item_id: line, reason: "same_designation", locked: false }],
      jobs: [{ id: earlier, created_at: "2026-12-01T00:00:00Z", level: "B", source_file_name: "plan-fictif.pdf" }],
      unidentified_count: 0, merge_required: false, dpgf_targets: [], dpgf_merge_refusals: [] };
    network.preview.mockImplementation(async (_job: string, request: { page_decisions?: unknown[] }) => request.page_decisions
      ? response({ page_proposal, duplicates: open }) : response({ page_proposal, estimate_lines: null, outcome_pending: "page_decisions" }));
    network.settle.mockResolvedValue({ job_id: job, settled_count: 2 });
    render(view());
    const decisions = await screen.findByRole("region", { name: "Choix à faire avant l’envoi" });
    expect(decisions.compareDocumentPosition(await region()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compter une seule fois" }));
    await waitFor(() => expect(network.settle).toHaveBeenCalledExactlyOnceWith(job, { fingerprint: "a".repeat(64),
      page_decisions: [expect.objectContaining({ decision: "replace", lines: [expect.objectContaining({ action: "update", item_ids: [old] })] })] }));
  });

  it("settles them for the section chosen, and reads the preview again after a refusal", async () => {
    network.preview.mockResolvedValue(response({ duplicates: open }));
    network.settle.mockRejectedValue(new TakeoffApiError("Le métré a changé depuis l’aperçu.", 409, null, "CONFLICT"));
    render(view());
    await region();
    fireEvent.change(screen.getByRole("combobox", { name: "Section cible" }), { target: { value: "new" } });
    await waitFor(() => expect(network.preview).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Compter une seule fois" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Compter une seule fois" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Le métré a changé depuis l’aperçu."));
    expect(network.settle).toHaveBeenCalledExactlyOnceWith(job, { fingerprint: "a".repeat(64), destination: draft, section: { kind: "new" } });
    await waitFor(() => expect(network.preview).toHaveBeenCalledTimes(3));
  });

  it("lists a duplicate once: among the recommended controls only when the gesture does not settle it", async () => {
    const controls = { ...response().controls, medium_items: [duplicateOnly] };
    network.preview.mockResolvedValue(response({ duplicates: open, controls }));
    const { unmount } = render(view({ jobLevel: "C" }));
    await region();
    expect(screen.queryByText("Contrôle recommandé (non bloquant)")).toBeNull();
    unmount();
    network.preview.mockResolvedValue(response({ controls }));
    render(view({ jobLevel: "C" }));
    expect(await screen.findByText("Contrôle recommandé (non bloquant)")).toBeVisible();
    expect(screen.queryByRole("region", { name: "En double sur une autre feuille" })).toBeNull();
  });
});
