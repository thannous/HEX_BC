import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Review of the redrawn send dialogs (2026-12-05): « Envoyer au devis » for a takeoff, on its real components, the network
// answering as the test says. Each case is a finding written before its fix: a refusal that hid why the confirmation is
// disabled, « seul un administrateur peut forcer » said to an administrator, a receipt its hosts never showed. Fictional
// values only.

const network = vi.hoisted(() => ({ preview: vi.fn(), send: vi.fn(), toast: vi.fn(), toastError: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: network.push }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: network.toast, error: network.toastError }) }));
vi.mock("@/lib/estimates/client-locks", () => ({ releaseEstimateDraftLock: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/takeoff/apply-draft-lock", () => ({
  ensureTakeoffApplyDraftLock: vi.fn().mockResolvedValue({ acquired: true, shouldRelease: false, errorMessage: null }),
}));
vi.mock("@/lib/takeoff/client", async () => ({
  previewTakeoffSend: network.preview, sendTakeoffJobToEstimate: network.send,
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

const view = (props: { isAdmin?: boolean; onSent?: (response: TakeoffSendResponse) => void } = {}) => (
  <TakeoffSendDialog open jobId={job} isAdmin={props.isAdmin ?? false} jobLevel="B" onOpenChange={() => undefined}
    onSent={props.onSent ?? (() => undefined)} />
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
