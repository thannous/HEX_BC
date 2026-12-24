import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { beforeEach, expect, it, vi } from "vitest";

// Lot 4, PR 5c, review of #499: the send of one plan by item on its real components, the network answering as the test
// says. Each case is a review finding reproduced first: a choice or a page decision kept across a change of what it was
// made on, a lease left held, a completion acting on a screen the member left, a preview kept after the right is gone, a
// lost confirmation sent again under another key. Fictional values only.

const network = vi.hoisted(() => ({
  preview: vi.fn(), confirm: vi.fn(), renew: vi.fn(), acquire: vi.fn(), release: vi.fn(),
  toast: vi.fn(), toastError: vi.fn(), push: vi.fn(), table: vi.fn(), history: vi.fn(),
}));
let searchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: network.push }),
  usePathname: () => "/dashboard/affaires/fiction/takeoff", useSearchParams: () => searchParams }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: network.toast, error: network.toastError }) }));
vi.mock("@/lib/estimates/client-locks", () => ({
  latestDraftLockAcquisition: () => 1, releaseEstimateDraftLock: network.release, renewEstimateDraftLock: network.renew, acquireEstimateDraftLock: network.acquire,
}));
vi.mock("@/lib/takeoff/client", async () => ({
  requestItemRedistribution: async () => ({ action: "list", options: [] }),
  confirmTakeoffItemSend: network.confirm, previewTakeoffItemSend: network.preview,
  isTakeoffApiError: (await import("@/lib/takeoff/client-http")).isTakeoffApiError,
}));

import { TakeoffItemSendDialog } from "@/components/takeoff/item-send/TakeoffItemSendDialog";
import { EstimateApiError } from "@/lib/estimates/client-errors";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import type { ItemSendPreviewRequest, ItemSendPreviewResponse as Preview } from "@/lib/takeoff/item-send-contracts";

const job = "00000000-0000-4000-8000-000000000001";
const replacementJob = "00000000-0000-4000-8000-000000000002";
const item = "00000000-0000-4000-8000-000000000003";
const lineA = "00000000-0000-4000-8000-000000000004";
const lineB = "00000000-0000-4000-8000-000000000005";
const version = "00000000-0000-4000-8000-000000000006";
const firstDraft = { kind: "first_draft" } as const;
const draft = { kind: "existing_draft", version_id: version } as const;
const group = { key: "together", label: "Ensemble", reason: null } as const;
const entry = {
  key: `entry:${item}|together`, kind: "entered_quantity", item_id: item, label: "Lavabo", page: null,
  held_item_ids: [], earlier_lines: [], message: "Quantité saisie à la main.",
  options: [{ kind: "keep_entry" }, { kind: "use_retained" }, { kind: "leave_out" }],
  facts: { entered: 4, retained: 5, measured: 5, reference: null },
} satisfies Preview["to_resolve"][number];

const line = (id = lineA, after = 5): Preview["lines"][number] => ({
  key: `${item}|together`, item_id: item, label: "Lavabo", title: "Ligne " + (id === lineA ? "A" : "B"),
  change: "fed", target: "earlier_line", estimate_item_id: id, section_key: null, compartment: group, unit: "u",
  quantity_before: 4, quantity_after: after, reference: null, entered: 4, earlier: 3, replaced: 0, added: 2,
  measured: after, retained: after, rounded_from: null, gap: null, kept_entry: false, pages: [2], rule: null,
});
const response = (overrides: Partial<Preview> = {}): Preview => ({
  job_id: job, plan: { key: "plan-a", name: "Plan A" }, list: { revision_id: job, revision: 1 }, destinations: [],
  destination: draft, destination_label: "V1 · brouillon", version_created: false, engine: 3, breakdown: "together",
  blocked: null, sections: [], lines: [line()], not_sent: [], parts_not_sent: [], to_resolve: [], not_added: [],
  page_contributions: [], invalid_page_decisions: [], rules: [], confirmable: true, focus_item_id: lineA, plan_digest: "a".repeat(64),
  ...overrides,
});
const confirmResponse = { version_id: version, lines_written: 1, focus_item_id: lineA };
const stale = () => new TakeoffApiError("Aperçu périmé. Rien n’a été écrit.", 409, { guard: "item_send_preview_stale" }, "CONFLICT");
const view = (onSent = vi.fn(), jobId = job) =>
  <TakeoffItemSendDialog open jobId={jobId} planName="Plan A" viewerKey="tenant:actor" onOpenChange={() => undefined} onSent={onSent} />;
const sendButton = () => screen.getByRole("button", { name: /^Envoyer \d+ postes? dans V1$/ }) as HTMLButtonElement;
const radio = (name: RegExp) => screen.getByRole("radio", { name }) as HTMLInputElement;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.resetAllMocks();
  network.preview.mockResolvedValue(response());
  network.renew.mockResolvedValue({ renewed: true, lock: { isOwnedByCurrentUser: true } });
});

it("shows the new reconciliation after the writer refuses and requires its confirmation before retrying", async () => {
  const message = "Le métré, le devis ou la liste ont changé depuis l’aperçu. Rouvrez l’aperçu puis confirmez de nouveau. Rien n’a été écrit.";
  const shown = { ...line(lineA, 7), quantity_before: 2, entered: null, earlier: 2, added: 5 };
  const freshDigest = "b".repeat(64);
  network.preview.mockResolvedValueOnce(response({ lines: [shown] })).mockResolvedValue(response({
    plan_digest: freshDigest, lines: [shown], measure_reviews: [{ target: shown.key, answer_id: item, decision_revision: 2,
      version_id: version, line_id: lineA, matched: true, reference: 4, measured: 7, unit: "u", gap: 3, quantity_after: 7 }],
  }));
  network.confirm.mockRejectedValueOnce(new TakeoffApiError(message, 409, {
    guard: "item_send_preview_stale", reason: "measure_reconciliation_changed",
  }, "CONFLICT")).mockResolvedValue(confirmResponse);
  const onSent = vi.fn();
  render(view(onSent));
  const row = await screen.findByTestId(`item-send-line-${item}-${group.key}`);
  // The line's quantity before and after, then what makes it: what was already there and what this plan brings.
  expect(row).toHaveTextContent(/2\s*u\s*→\s*7\s*u/);
  expect(row).toHaveTextContent(/déjà au devis 2\s*u · apport 5\s*u/);
  fireEvent.click(sendButton());
  expect(await screen.findByTestId("item-send-notice")).toHaveTextContent(message);
  expect(onSent).not.toHaveBeenCalled();
  const check = await screen.findByRole("checkbox", { name: /vérifié le rapprochement/ });
  expect(screen.getByText(/Référence DPGF · 4 u · Quantité cumulée · 7 u · Écart · 3 u/)).toBeVisible();
  expect(check).not.toBeChecked();
  expect(sendButton()).toBeDisabled();
  expect(network.confirm).toHaveBeenCalledTimes(1);
  fireEvent.click(check);
  fireEvent.click(sendButton());
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
  expect(network.confirm).toHaveBeenLastCalledWith(job, expect.objectContaining({
    plan_digest: freshDigest, measure_reviews_checked: true, review_measures: true,
  }));
});

it.each([
  { name: "the line was replaced, with the same entered quantity", replacement: lineB, after: 5 },
  { name: "the measured quantity to retain changed", replacement: lineA, after: 7 },
])("asks again after a stale confirmation when $name", async ({ replacement, after }) => {
  let latest = false;
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.resolutions?.length
      ? response({ lines: [latest ? line(replacement, after) : line()], plan_digest: (latest ? "b" : "a").repeat(64) })
      : response({ lines: [], to_resolve: [latest ? { ...entry, facts: { ...entry.facts, retained: after, measured: after } } : entry],
        confirmable: false, plan_digest: null }));
  network.confirm.mockImplementation(async () => { latest = true; throw stale(); });
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Retenir le métré/ }));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await screen.findByTestId("item-send-notice");
  // Read again with the choice, then without it once the new preview no longer applies it. The reads are counted
  // once they are all made: a count caught between two of them depends on when it is looked at.
  await waitFor(() => expect(network.preview.mock.calls.map(([, request]) => request.resolutions?.length ?? 0)).toEqual([0, 1, 1, 0]));
  await screen.findByRole("radio", { name: /^Retenir le métré/ });
  expect({ checked: radio(/^Retenir le métré/).checked, confirmable: !sendButton().disabled }).toEqual({ checked: false, confirmable: false });
});

it("says a send that ends after the member left it was written, without moving them nor acting on the old screen", async () => {
  const confirmation = deferred<typeof confirmResponse>();
  network.confirm.mockReturnValue(confirmation.promise);
  const onSent = vi.fn();
  const nextOnSent = vi.fn();
  const rendered = render(view(onSent));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.confirm).toHaveBeenCalledTimes(1));
  rendered.rerender(view(nextOnSent, replacementJob));
  await waitFor(() => expect(network.preview).toHaveBeenCalledTimes(2));
  await act(async () => confirmation.resolve(confirmResponse));
  expect({ staleCallback: onSent.mock.calls.length, navigation: network.push.mock.calls.length }).toEqual({ staleCallback: 0, navigation: 0 });
  expect(network.toast).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("n’a pas été ouvert") }));
});

it("lets the member recover a blocked breakdown after leaving the sole item out", async () => {
  const point = { ...entry, key: `breakdown:${item}`, kind: "breakdown_mixed" as const, facts: null,
    options: [{ kind: "leave_out" as const }] };
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.breakdown !== "by_level" ? response()
      : response({ breakdown: "by_level", lines: [], confirmable: false, plan_digest: null,
        ...(request.resolutions?.length
          ? { blocked: { reason: "no_line", message: "Aucun poste à envoyer", href: null },
            not_sent: [{ item_id: item, label: "Lavabo", reason: "left_out", message: "Laissé de côté." }] }
          : { to_resolve: [point] }) }));
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: "Par niveau" }));
  fireEvent.click(await screen.findByRole("radio", { name: /^Laisser ce poste de côté/ }));
  await screen.findByText("Aucun poste à envoyer");
  expect(screen.getByRole("radio", { name: "Ensemble" })).toBeEnabled();
});

it("releases a lease granted to an acquisition whose response was lost, at once", async () => {
  let serverLease = false;
  let lost = true;
  network.renew.mockImplementation(async () => {
    if (serverLease) return { renewed: true, lock: { isOwnedByCurrentUser: true } };
    throw new EstimateApiError("Aucun bail.", 404, null, null);
  });
  network.acquire.mockImplementation(async () => {
    serverLease = true;
    if (lost) { lost = false; throw new TypeError("Failed to fetch"); }
    return { acquired: true, lock: { isOwnedByCurrentUser: true } };
  });
  network.release.mockImplementation(async () => { serverLease = false; return { released: true }; });
  network.confirm.mockRejectedValue(stale());
  render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await screen.findByText(/Impossible d'acquérir le verrou de brouillon/);
  expect({ confirmed: network.confirm.mock.calls.length, serverLease }).toEqual({ confirmed: 0, serverLease: false });
  fireEvent.click(sendButton());
  await screen.findByText(/Aperçu périmé/);
  expect({ confirmed: network.confirm.mock.calls.length, serverLease }).toEqual({ confirmed: 1, serverLease: false });
});

it("releases after the next confirmation a lease it took when that release itself was lost", async () => {
  let serverLease = false;
  let releaseLost = true;
  network.renew.mockImplementation(async () => {
    if (serverLease) return { renewed: true, lock: { isOwnedByCurrentUser: true } };
    throw new EstimateApiError("Aucun bail.", 404, null, null);
  });
  network.acquire.mockImplementation(async () => { serverLease = true; throw new TypeError("Failed to fetch"); });
  network.release.mockImplementation(async () => {
    if (releaseLost) { releaseLost = false; throw new TypeError("Failed to fetch"); }
    serverLease = false;
    return { released: true };
  });
  network.confirm.mockRejectedValue(stale());
  render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await screen.findByText(/Impossible d'acquérir le verrou de brouillon/);
  expect(serverLease).toBe(true);
  // The lease found again is this send's own: renewed, used, then released.
  fireEvent.click(sendButton());
  await screen.findByText(/Aperçu périmé/);
  expect({ confirmed: network.confirm.mock.calls.length, serverLease }).toEqual({ confirmed: 1, serverLease: false });
});

it("keeps a lease the member already held: it is renewed, never released", async () => {
  network.confirm.mockRejectedValue(stale());
  render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await screen.findByText(/Aperçu périmé/);
  expect(network.release).not.toHaveBeenCalled();
});

it("posts once when two confirmation events arrive before a render", async () => {
  network.preview.mockResolvedValue(response({ destination: firstDraft }));
  network.confirm.mockReturnValue(new Promise(() => undefined));
  render(view());
  const button = await screen.findByRole("button", { name: /^Créer le devis et y envoyer \d+ postes?$/ });
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => {
    button.click();
    button.click();
  });
  expect(network.confirm).toHaveBeenCalledTimes(1);
});

const heldPage = { ...entry, key: "page:2", kind: "page_decision", label: null, item_id: null, facts: null, page: 2,
  earlier_lines: [{ estimate_item_id: lineA, title: "Ancien apport", quantity: 3 }],
  held_item_ids: [item], options: [{ kind: "leave_out" }] } satisfies Preview["to_resolve"][number];

it("reads a decided page's holders under the vertical contract too", async () => {
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.page_decisions?.length
      ? response({ lines: [{ ...line(), quantity_before: 3 }] })
      : response({ lines: [], to_resolve: [heldPage], confirmable: false, plan_digest: null }));
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Remplacer/ }));
  await waitFor(() => expect(network.preview.mock.calls.some(([, request]) => request.page_decisions?.length)).toBe(true));
  // A draft holding a sent vertical refuses any preview without contract 2: the holders' read must carry it.
  expect(network.preview.mock.calls.map(([, request]) => request.contract_version)).not.toContain(undefined);
});

it("asks for a new page decision when another contribution has become the replacement target", async () => {
  let latest = false;
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.page_decisions?.length
      ? response({
        lines: [line(lineA, 2)].map((value) => ({ ...value, quantity_before: latest ? 8 : 3, retained: 2, replaced: latest ? 8 : 3 })),
        plan_digest: (latest ? "c" : "a").repeat(64),
      })
      : response({
        lines: [], to_resolve: [{ ...heldPage, earlier_lines: latest
          ? [{ estimate_item_id: lineA, title: "Nouvel apport", quantity: 8 }] : heldPage.earlier_lines }],
        confirmable: false, plan_digest: null,
      }));
  network.confirm.mockImplementation(async () => { latest = true; throw stale(); });
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Remplacer/ }));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.preview.mock.calls.length).toBeGreaterThanOrEqual(3));
  await screen.findByRole("radio", { name: /^Remplacer/ });
  expect({ checked: radio(/^Remplacer/).checked, confirmable: !sendButton().disabled,
    freshHolder: screen.getByTestId("item-send-page-2").textContent?.includes("Nouvel apport") })
    .toEqual({ checked: false, confirmable: false, freshHolder: true });
});

it("keeps the edited page note through another gesture before the debounce fires", async () => {
  const noteBefore = "The original fictional note";
  const noteAfter = "The corrected fictional note";
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.page_decisions?.length ? response({ breakdown: request.breakdown ?? "together", lines: [{ ...line(), quantity_before: 3 }] })
      : response({ lines: [], confirmable: false, plan_digest: null, to_resolve: [heldPage] }));
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Garder les deux/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Périmètre complémentaire" }));
  const noteField = () => screen.getByRole("textbox", { name: "Ce que ce plan ajoute (obligatoire)" }) as HTMLTextAreaElement;
  fireEvent.change(noteField(), { target: { value: noteBefore } });
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.change(noteField(), { target: { value: noteAfter } });
  fireEvent.click(screen.getByRole("radio", { name: "Par niveau" }));
  await screen.findByRole("textbox", { name: "Ce que ce plan ajoute (obligatoire)" });
  expect(noteField().value).toBe(noteAfter);
});

it("reuses the lost confirmation's intention key after leaving and reopening the same send", async () => {
  network.preview.mockResolvedValue(response({ destination: firstDraft }));
  network.confirm.mockRejectedValue(new TypeError("Failed to fetch"));
  const first = render(view());
  const createButton = () => screen.getByRole("button", { name: /^Créer le devis et y envoyer \d+ postes?$/ });
  await waitFor(() => expect(createButton()).toBeEnabled());
  fireEvent.click(createButton());
  await screen.findByText("Connexion interrompue. Réessayez.");
  first.unmount();
  render(view());
  await waitFor(() => expect(createButton()).toBeEnabled());
  fireEvent.click(createButton());
  await screen.findByText("Connexion interrompue. Réessayez.");
  expect(network.confirm.mock.calls[1][1]).toEqual(network.confirm.mock.calls[0][1]);
});

vi.mock("@/components/takeoff/useTakeoffRequestActivity", () => ({
  isTakeoffReadRefusal: () => false,
  useTakeoffRequestActivity: () => ({ data: network.history(), refused: false, mutate: () => undefined }),
}));
vi.mock("@/components/takeoff/TakeoffPlanLocationDialog", () => ({ TakeoffPlanLocationDialog: () => null }));
vi.mock("@/app/dashboard/affaires/_actions/takeoff", () => ({ assumeTakeoffLaunchRequestAction: vi.fn() }));

import { TakeoffRequestActivity } from "@/components/takeoff/TakeoffRequestActivity";
import { FIXTURE_PROJECT, fixtureActivityResponse, fixtureThreePlans } from "@/lib/takeoff/request-activity.test-fixtures";
import { useTakeoffRequestHistory } from "@/components/takeoff/TakeoffRequestActivityHistory";

/** As the page renders it: the page holds the pages of history and hands them to the panel (TakeoffActivityCenter). */
function RequestPanel(props: Omit<ComponentProps<typeof TakeoffRequestActivity>, "history">) {
  const history = useTakeoffRequestHistory({ viewerKey: props.viewerKey, projectId: props.projectId, linked: props.linked !== null,
    includeStandaloneHistory: false });
  return <TakeoffRequestActivity {...props} history={history} />;
}

it("withdraws the open preview when a fresh activity read removes the plan's write right", async () => {
  const activity = (writes: boolean) => {
    const request = fixtureThreePlans({ reader: !writes });
    request.order = "item_list";
    request.jobs[0].canSendItems = writes;
    return <RequestPanel projectId={FIXTURE_PROJECT} viewerKey="tenant:actor"
      live={{ data: fixtureActivityResponse(request), error: undefined, refused: false, refreshMs: 0, refresh: vi.fn(), isLoading: false }}
      linked={null} onChanged={vi.fn()} onShowLatest={vi.fn()} />;
  };
  const rendered = render(activity(true));
  const entrant = () => screen.queryByRole("button", { name: /Envoyer ce plan au devis : « Plan A/ });
  fireEvent.click(entrant()!);
  await waitFor(() => expect(sendButton()).toBeEnabled());
  rendered.rerender(activity(false));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("never navigates or posts a newly leased confirmation after the member has left that screen", async () => {
  const lock = deferred<{ renewed: true; lock: { isOwnedByCurrentUser: true } }>();
  network.renew.mockReturnValueOnce(lock.promise);
  network.confirm.mockResolvedValue(confirmResponse);
  const rendered = render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.renew).toHaveBeenCalledTimes(1));
  rendered.unmount();
  await act(async () => lock.resolve({ renewed: true, lock: { isOwnedByCurrentUser: true } }));
  expect({ sentAfterLeaving: network.confirm.mock.calls.length, navigation: network.push.mock.calls.length })
    .toEqual({ sentAfterLeaving: 0, navigation: 0 });
});

vi.mock("@/lib/takeoff/item-table-client", async (original) => ({
  ...await original<typeof import("@/lib/takeoff/item-table-client")>(),
  fetchItemTable: network.table,
}));
import { SWRConfig } from "swr";
import { TakeoffItemTable } from "@/components/takeoff/item-table/TakeoffItemTable";
import { FIXTURE_ITEM_PROJECT, fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading } from "@/lib/takeoff/item-table.test-fixtures";

it("keeps the table on plan B when an earlier confirmation for plan A resolves after browser history changed scope", async () => {
  const plans = ["plan-rdc", "plan-r1"] as const;
  const readings = [
    fixtureReading(0, plans[0], fixtureAnswer("measured", 3, { jobId: job })),
    fixtureReading(0, plans[1], fixtureAnswer("measured", 2, { jobId: replacementJob })),
  ];
  network.table.mockImplementation(async (_project: string, address: Parameters<typeof fixtureItemTable>[0]) =>
    fixtureItemTable({ items: [fixturePoste(0, "Lavabo")], readings, scope: address.scope }));
  const confirmation = deferred<typeof confirmResponse>();
  network.confirm.mockReturnValue(confirmation.promise);
  const table = () => <SWRConfig value={{ provider: () => new Map() }}>
    <TakeoffItemTable projectId={FIXTURE_ITEM_PROJECT} viewerKey="tenant:actor" />
  </SWRConfig>;
  searchParams = new URLSearchParams({ postePlan: plans[0] });
  const rendered = render(table());
  fireEvent.click(await screen.findByRole("button", { name: "Envoyer ce plan au devis" }));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.confirm).toHaveBeenCalledTimes(1));
  searchParams = new URLSearchParams({ postePlan: plans[1] });
  rendered.rerender(table());
  await waitFor(() => expect(network.table.mock.calls.at(-1)?.[1].scope.planKey).toBe(plans[1]));
  await act(async () => confirmation.resolve(confirmResponse));
  expect(network.push).not.toHaveBeenCalled();
});

// Review of #499, round two: finer cases, each reproduced on `c8455a3e` first.

const lineAt = (id: string, title: string) => [{ estimate_item_id: id, title, quantity: 4 }];

it("binds a choice to the line its question named: another line asking the same is asked again", async () => {
  let shownOn = lineA;
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) => {
    if (!request.resolutions?.length) return response({ lines: [], confirmable: false, plan_digest: null,
      to_resolve: [{ ...entry, earlier_lines: lineAt(shownOn, shownOn === lineA ? "Ligne A" : "Ligne B") }] });
    // Line A was replaced by a proven line B, typed and retained alike, before the first preview carrying the choice.
    shownOn = lineB;
    return response({ lines: [line(lineB)], focus_item_id: lineB });
  });
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Retenir le métré/ }));
  await waitFor(() => expect(screen.getByTestId("item-send-point-entered_quantity")).toHaveTextContent("Ligne B"));
  expect({ checked: radio(/^Retenir le métré/).checked, confirmable: !sendButton().disabled }).toEqual({ checked: false, confirmable: false });
  // Chosen again on the line now named: it applies.
  fireEvent.click(radio(/^Retenir le métré/));
  await waitFor(() => expect(sendButton()).toBeEnabled());
});

it("never confirms on two reads that describe different holders of a decided page", async () => {
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.page_decisions?.length
      ? response({ lines: [{ ...line(lineA, 2), quantity_before: 8, replaced: 8 }], plan_digest: "c".repeat(64) })
      : response({ lines: [], confirmable: false, plan_digest: null,
        to_resolve: [{ ...heldPage, earlier_lines: [{ estimate_item_id: lineA, title: "Ancien apport", quantity: 3 }] }] }));
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Remplacer/ }));
  await screen.findByTestId("item-send-read-disagree");
  expect(screen.getByTestId("item-send-page-2")).toHaveTextContent("Ancien apport");
  expect(sendButton()).toBeDisabled();
  // Read again twice, never in a loop: one read of the points, then three attempts of two reads each.
  expect(network.preview).toHaveBeenCalledTimes(7);
  await act(async () => {});
  expect(network.preview).toHaveBeenCalledTimes(7);
});

it("never lets an unfinished « garder les deux » note overwrite a switch to « Remplacer »", async () => {
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    // Both reads describe line A as the draft holds it (3): the read with the decision and the one without agree.
    request.page_decisions?.length ? response({ lines: [{ ...line(), quantity_before: 3 }] })
      : response({ lines: [], confirmable: false, plan_digest: null, to_resolve: [heldPage] }));
  render(view());
  fireEvent.click(await screen.findByRole("radio", { name: /^Garder les deux/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Périmètre complémentaire" }));
  fireEvent.change(await screen.findByRole("textbox"), { target: { value: "A distinct fictional scope" } });
  fireEvent.click(radio(/^Remplacer/));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  expect(network.preview.mock.calls.filter(([, request]) => request.page_decisions?.length).at(-1)?.[1].page_decisions)
    .toEqual([{ page: 2, decision: "replace" }]);
});

it("keeps the lease until the confirmation settles, then releases it and says a refusal where the member is", async () => {
  const arrived = deferred<true>();
  let serverLease = false;
  network.renew.mockRejectedValue(new EstimateApiError("Aucun bail.", 404, null, null));
  network.acquire.mockImplementation(async () => { serverLease = true; return { acquired: true, lock: { isOwnedByCurrentUser: true } }; });
  network.release.mockImplementation(async () => { serverLease = false; return { released: true }; });
  const leaseAtCommit = vi.fn();
  network.confirm.mockImplementation(async () => {
    await arrived.promise;
    leaseAtCommit(serverLease);
    throw stale();
  });
  const rendered = render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.confirm).toHaveBeenCalledTimes(1));
  rendered.unmount();
  expect(serverLease).toBe(true);
  await act(async () => arrived.resolve(true));
  await waitFor(() => expect(serverLease).toBe(false));
  expect(leaseAtCommit).toHaveBeenCalledWith(true);
  expect(network.toastError).toHaveBeenCalledWith(expect.objectContaining({ description: expect.stringContaining("Aperçu périmé") }));
});

it("withdraws the table's send when a fresh read of the table shows its plan sent", async () => {
  let sent = false;
  const plan = "plan-rdc";
  network.table.mockImplementation(async (_project: string, address: Parameters<typeof fixtureItemTable>[0]) =>
    fixtureItemTable({ items: [fixturePoste(0, "Lavabo")], scope: address.scope,
      readings: [{ ...fixtureReading(0, plan, fixtureAnswer("measured", 3, { jobId: job })), sent }] }));
  const table = (signature: string) => <SWRConfig value={{ provider: () => new Map() }}>
    <TakeoffItemTable projectId={FIXTURE_ITEM_PROJECT} viewerKey="tenant:actor" signature={signature} />
  </SWRConfig>;
  searchParams = new URLSearchParams({ postePlan: plan });
  const rendered = render(table("first"));
  fireEvent.click(await screen.findByRole("button", { name: "Envoyer ce plan au devis" }));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  sent = true;
  rendered.rerender(table("second"));
  await screen.findByTestId("poste-plan-sent");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("withdraws an earlier request's send when the freshest read says the member no longer sends", async () => {
  const old = fixtureThreePlans({ bDone: true });
  old.order = "item_list";
  old.jobs[0].canSendItems = true;
  const latest = (allowed: boolean) => {
    const now = fixtureThreePlans({ reader: !allowed, bDone: true });
    now.id = replacementJob;
    now.order = "item_list";
    now.jobs[0].jobId = replacementJob;
    now.jobs[0].canSendItems = allowed;
    now.units!.units[0].jobId = replacementJob;
    now.units!.units[0].name = "Current plan";
    return <RequestPanel projectId={FIXTURE_PROJECT} viewerKey="tenant:actor"
      live={{ data: { ...fixtureActivityResponse(now), observedAt: allowed ? "2026-11-22T10:00:00.000Z" : "2026-11-22T10:05:00.000Z" },
        error: undefined, refused: false, refreshMs: 0, refresh: vi.fn(), isLoading: false }}
      linked={null} onChanged={vi.fn()} onShowLatest={vi.fn()} />;
  };
  network.history.mockReturnValue({ ...fixtureActivityResponse(null, { view: "history", history: [old] }), observedAt: "2026-11-22T10:00:00.000Z" });
  const rendered = render(latest(true));
  const history = screen.getByTestId("takeoff-request-history");
  fireEvent.click(within(history).getAllByRole("button", { expanded: false })[0]);
  fireEvent.click(await screen.findByRole("button", { name: /Envoyer ce plan au devis : « Plan A/ }));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  rendered.rerender(latest(false));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("reopens a plan sent while its answer was lost as sent, with the way to the line it wrote", async () => {
  const jobId = "00000000-0000-4000-8000-000000000031";
  const landing = `/dashboard/estimates/${version}/edit?focusItemId=${lineA}`;
  let committed = false;
  network.preview.mockImplementation(async () => !committed ? response({ destination: firstDraft }) : response({
    blocked: { reason: "already_sent", message: "Les postes de ce plan ont déjà été envoyés au devis.", href: landing },
    lines: [], confirmable: false, plan_digest: null,
  }));
  network.confirm.mockImplementationOnce(async () => { committed = true; throw new TypeError("Response lost"); });
  const first = render(view(vi.fn(), jobId));
  const create = await screen.findByRole("button", { name: /^Créer le devis et y envoyer \d+ postes?$/ });
  await waitFor(() => expect(create).toBeEnabled());
  fireEvent.click(create);
  await screen.findByText("Response lost");
  first.unmount();
  render(view(vi.fn(), jobId));
  await screen.findByText("Les postes de ce plan ont déjà été envoyés au devis.");
  expect(screen.getByRole("link", { name: "Ouvrir le devis sur la ligne écrite" })).toHaveAttribute("href", landing);
});

it("says what was written where the confirmation stood, its one way on being the estimate", async () => {
  network.confirm.mockResolvedValue({ ...confirmResponse, version_created: false, parts_written: 1, parts_replaced: 0 });
  const onSent = vi.fn();
  render(view(onSent));
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  const landing = `/dashboard/estimates/${version}/edit?focusItemId=${lineA}`;
  await waitFor(() => expect(network.push).toHaveBeenCalledWith(landing));
  expect(onSent).toHaveBeenCalledTimes(1);
  const outcome = screen.getByRole("region", { name: "Résultat de l’envoi" });
  expect(outcome).toHaveTextContent(/1\s*ligne écrite/);
  expect(outcome).toHaveTextContent(/DevisV1/);
  expect(screen.getByRole("link", { name: "Ouvrir le devis" })).toHaveAttribute("href", landing);
  expect(screen.queryByRole("button", { name: /^(Envoyer|Annuler)/ })).toBeNull();
});

it("gives a send that ends after the member left the way to the line it wrote", async () => {
  const confirmation = deferred<typeof confirmResponse>();
  network.confirm.mockReturnValue(confirmation.promise);
  const rendered = render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.confirm).toHaveBeenCalledTimes(1));
  rendered.unmount();
  await act(async () => confirmation.resolve(confirmResponse));
  expect(network.toast).toHaveBeenCalledWith(expect.objectContaining({ action: { label: "Ouvrir le devis sur la ligne écrite",
    href: `/dashboard/estimates/${version}/edit?focusItemId=${lineA}` } }));
  expect(network.push).not.toHaveBeenCalled();
});

it("keeps one intention key for the same choices made in another order", async () => {
  const secondItem = replacementJob;
  const secondEntry = { ...entry, key: `entry:${secondItem}|together`, item_id: secondItem, label: "Douche" };
  const secondLine = { ...line(lineB), key: `${secondItem}|together`, item_id: secondItem, label: "Douche" };
  const jobId = "00000000-0000-4000-8000-000000000032";
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) => {
    const picked = new Set(request.resolutions?.map(({ key }) => key));
    const to_resolve = [entry, secondEntry].filter(({ key }) => !picked.has(key));
    return response({ lines: [line(), secondLine].filter(({ key }) => picked.has(`entry:${key}`)), to_resolve,
      confirmable: to_resolve.length === 0, plan_digest: to_resolve.length ? null : "d".repeat(64) });
  });
  network.confirm.mockRejectedValue(new TypeError("Response lost"));
  const chooseInOrder = async (labels: string[]) => {
    for (const label of labels) {
      const group = await screen.findByRole("group", { name: new RegExp(label) });
      fireEvent.click(Array.from(group.querySelectorAll("input")).at(1)!);
    }
    await waitFor(() => expect(sendButton()).toBeEnabled());
    fireEvent.click(sendButton());
    await screen.findByText("Response lost");
  };
  const first = render(view(vi.fn(), jobId));
  await chooseInOrder(["Lavabo", "Douche"]);
  first.unmount();
  render(view(vi.fn(), jobId));
  await chooseInOrder(["Douche", "Lavabo"]);
  expect(network.confirm.mock.calls[1][1].request_id).toBe(network.confirm.mock.calls[0][1].request_id);
});

// Review of the redrawn send dialogs (2026-12-05): what the frame lost, written before each fix.

it("keeps saying why nothing can be confirmed beside a refusal, once the preview read again holds it back", async () => {
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) => request.breakdown === "by_level"
    ? response({ breakdown: "by_level", lines: [], confirmable: false, plan_digest: null,
      blocked: { reason: "no_line", message: "Aucun poste à envoyer.", href: null },
      not_sent: [{ item_id: item, label: "Lavabo", reason: "left_out", message: "Laissé de côté." }] })
    : response());
  network.confirm.mockRejectedValue(new TypeError("Réponse perdue : vérifiez le devis avant de renvoyer."));
  render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  fireEvent.click(sendButton());
  expect(await screen.findByTestId("item-send-error")).toHaveTextContent("Réponse perdue");
  // The refusal stands where the confirmation was pressed; the reassurance it may contradict gives way to it.
  expect(screen.queryByText("Rien n’est écrit dans un devis avant votre confirmation.")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Par niveau" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Aucun poste à envoyer."));
  expect(screen.getByTestId("item-send-error")).toHaveTextContent("Réponse perdue");
  expect(sendButton()).toBeDisabled();
  expect(sendButton()).toHaveAccessibleDescription(/Réponse perdue.*Aucun poste à envoyer\./);
});

it("offers the way forward of a blocked send as its one action, and takes focus there from the confirmation it replaces", async () => {
  const landing = `/dashboard/estimates/${version}/edit?focusItemId=${lineA}`;
  let sentElsewhere = false;
  network.preview.mockImplementation(async () => !sentElsewhere ? response() : response({
    blocked: { reason: "already_sent", message: "Les postes de ce plan ont déjà été envoyés au devis.", href: landing },
    lines: [], confirmable: false, plan_digest: null,
  }));
  network.confirm.mockImplementation(async () => {
    sentElsewhere = true;
    throw new TakeoffApiError("Ce plan a déjà été envoyé. Rien n’a été écrit.", 409, { guard: "item_send_already_sent" }, "CONFLICT");
  });
  render(view());
  await waitFor(() => expect(sendButton()).toBeEnabled());
  act(() => sendButton().focus());
  fireEvent.click(sendButton());
  const link = await screen.findByRole("link", { name: "Ouvrir le devis sur la ligne écrite" });
  expect(link).toHaveAttribute("href", landing);
  expect(screen.queryByRole("button", { name: /^Envoyer \d+ postes? dans V1$/ })).toBeNull();
  expect(link).toHaveFocus();
  expect(screen.getAllByRole("status").some((status) => status.textContent?.includes("Les postes de ce plan ont déjà été envoyés au devis."))).toBe(true);
});

it("names every poste that stays under its reason, folding the names only beyond eight", async () => {
  const staying = (count: number, prefix: string, reason: Preview["not_sent"][number]["reason"], message: string) =>
    Array.from({ length: count }, (_, index) => ({ item_id: `00000000-0000-4000-8000-${prefix}${String(index).padStart(10, "0")}`,
      label: `Poste ${prefix}-${index + 1}`, reason, message }));
  const notAccepted = staying(3, "10", "not_accepted", "Mesure à accepter dans le tableau des postes.");
  const notFound = staying(9, "20", "not_found", "Non trouvé sur ce plan.");
  network.preview.mockResolvedValue(response({ not_sent: [...notAccepted, ...notFound] }));
  render(view());
  const groups = await screen.findByRole("list", { name: "Postes non envoyés" });
  // Three names are read under their reason, each found by its test id, the reason on the group that holds it.
  for (const entry of notAccepted) expect(screen.getByTestId(`item-send-not-sent-${entry.item_id}`)).toBeVisible();
  const holding = screen.getByTestId(`item-send-not-sent-${notAccepted[0].item_id}`).parentElement!.closest("li");
  expect(holding?.parentElement).toBe(groups);
  expect(holding).toHaveTextContent(/3 postes · Mesure à accepter/);
  // Nine fold under their reason.
  expect(screen.getByTestId(`item-send-not-sent-${notFound[0].item_id}`)).not.toBeVisible();
  expect(screen.getByRole("button", { name: /9 postes/ })).toHaveAttribute("aria-expanded", "false");
});

it("tags a page « Tranché » only once its decision is complete, as the confirmation reads it", async () => {
  network.preview.mockImplementation(async (_job: string, request: ItemSendPreviewRequest) =>
    request.page_decisions?.length ? response({ lines: [{ ...line(), quantity_before: 3 }] })
      : response({ lines: [], confirmable: false, plan_digest: null, to_resolve: [heldPage] }));
  render(view());
  const pageName = "Page 2 : déjà au devis par une autre analyse";
  const page = () => screen.getByRole("group", { name: pageName });
  await screen.findByRole("group", { name: pageName });
  // The page’s title and its sentence are read with its choices, as one point.
  expect(page()).toHaveTextContent("Une page n’entre qu’une fois au devis.");
  fireEvent.click(within(page()).getByRole("radio", { name: /^Garder les deux/ }));
  fireEvent.click(await screen.findByRole("radio", { name: "Périmètre complémentaire" }));
  const note = () => screen.getByRole("textbox", { name: "Ce que ce plan ajoute (obligatoire)" });
  fireEvent.change(note(), { target: { value: "Court" } });
  // The note reaches the decision once typing pauses (500 ms): too short, the page still waits. Nothing on screen marks
  // the flush of a note that changes nothing, so the pause itself is waited.
  // eslint-disable-next-line mergeone/no-fixed-delay -- the debounce is the subject: a too-short note, flushed, settles nothing
  await act(async () => { await new Promise((done) => setTimeout(done, 600)); });
  expect(within(page()).getByText("À trancher")).toBeVisible();
  expect(within(page()).queryByText("Tranché")).toBeNull();
  expect(sendButton()).toBeDisabled();
  fireEvent.change(note(), { target: { value: "Sanitaires du local fictif" } });
  await waitFor(() => expect(within(page()).getByText("Tranché")).toBeVisible());
  await waitFor(() => expect(sendButton()).toBeEnabled());
});

it("asks for the postes' vertical parts and says, under « Ce qui ne part pas », that they leave with no plan (lot 2c)", async () => {
  network.preview.mockResolvedValue(response({ vertical_parts: [{ item_id: item, label: "Lavabo", quantity: 6, unit: "u",
    message: "Liaisons verticales · 6 u · envoi séparé depuis la rubrique." }] }));
  network.confirm.mockResolvedValue(confirmResponse);
  render(view());
  const staying = await screen.findByRole("region", { name: /Ce qui ne part pas/ });
  expect(within(staying).getByText("Liaisons verticales · 6 u · envoi séparé depuis la rubrique.")).toBeVisible();
  expect(within(staying).getByText("Lavabo")).toBeVisible();
  expect(network.preview).toHaveBeenCalledWith(job, expect.objectContaining({ vertical_parts: true }), expect.anything());
  // The confirmation is the plan's: the parts are not asked for there.
  fireEvent.click(sendButton());
  await waitFor(() => expect(network.confirm).toHaveBeenCalled());
  expect(network.confirm.mock.calls[0]![1]).not.toHaveProperty("vertical_parts");
});
