import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The address as the browser holds it: the filters are written to it in place (TI-701).
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() }) }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { tenant_role: "member" }, tenantId: "tenant" }) }));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false, value: null }) }));
vi.mock("@/lib/takeoff/client", () => ({
  fetchTakeoffReview: vi.fn(),
  fetchTakeoffDpgfSummary: vi.fn(),
  patchTakeoffItems: vi.fn(),
  applyTakeoffJob: vi.fn(),
  isTakeoffApiError: () => false,
}));
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: vi.fn(),
  fetchLaunchPageContributions: vi.fn(),
}));
// The activity of this analysis's request: none by default, a plan read against the list of items when a test says so.
const requestActivity = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/components/takeoff/useTakeoffRequestActivity", () => ({
  useTakeoffRequestActivity: () => ({ data: requestActivity.current === null ? undefined : { current: requestActivity.current } }),
}));

import { TakeoffTargetedReview } from "@/components/takeoff/review/TakeoffTargetedReview";
import { fetchTakeoffDpgfSummary, fetchTakeoffReview, patchTakeoffItems } from "@/lib/takeoff/client";
import { fetchTakeoffJobPageContributions } from "@/lib/takeoff/page-contributions-client";
import type { TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import type { TakeoffJobItem } from "@/lib/takeoff/types";
import { TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS } from "@/lib/takeoff/hypothesis";
import { beforePassiveEffectsOf } from "@/test/before-passive-effects";

// TI-664 L5c, the targeted review's decisions as the browser drives them. Ways it fails, written before the screen:
// - F6: a quantity the plan cannot show, already right, cannot be settled: confirming it never sends its attestation;
// - F5: V offered on it, though verifying never settles it;
// - F3: E typed while the quantity is being entered opens the exclusion instead of staying in the field;
// - F7: after a pair is settled from one line, its partner of the same job still shows failed (only the saved line
//   was read back);
// - review of L5c: a decision on a partner while the first one is saved acts on its pre-save guidance (the length
//   removed twice); a quantity field reached by Tab keeps an entry that swallows Enter on any later button (and
//   attests a quantity to enter); F2 with the decision panel folded starts an entry nobody sees.

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";
const ids = { toEnter: "33333333-3333-4333-8333-333333333331", z1: "33333333-3333-4333-8333-333333333332", z2: "33333333-3333-4333-8333-333333333333" };

function item(id: string, designation: string, quantity: number, rule_results: TakeoffRuleResult[]): TakeoffJobItem {
  return { id, designation, quantity, unit: id === ids.toEnter ? "u" : "ml", confidence: 0.9, evidence: "Plan", source_file_name: "plan.pdf",
    source_page: 1, metadata: {}, is_excluded: false, exclusion_reason: null, is_verified: false, verified_at: null, verified_by: null,
    created_at: "2026-11-04T10:00:00.000Z", updated_at: "2026-11-04T10:00:00.000Z", rule_results, rules_stale: false,
    rules_evaluated_at: "2026-11-04T10:00:01.000Z" };
}
const partner = (id: string, zone: string, resolved = false) => ({ item_id: id, job_id: JOB_ID, zone, designation: `EF ${zone}`, overlap_m: 1, resolved });
const duplicateTarget = (id: string) => ({ reason: "duplicate", partner_item_id: id, geometry_key: "a".repeat(64) } as const);
const coverageTarget = { reason: "coverage", detail_page_id: "33333333-3333-4333-8333-333333333339", geometry_key: "b".repeat(64) } as const;
const duplicate = (other: string, zone: string): TakeoffRuleResult => ({ rule: "zone_overlap", status: "fail", code: "ZONE_OVERLAP_DUPLICATE", version: 101,
  acceptable: true, reason: `Tronçon compté aussi sur ${zone}.`, details: { overlap_m: 1, partners: [partner(other, zone)], reduction_target: duplicateTarget(other) } });
const resolved = (other: string, zone: string): TakeoffRuleResult => ({ rule: "zone_overlap", status: "pass", code: "ZONE_OVERLAP_RESOLVED", version: 101,
  acceptable: true, reason: "Réglé.", details: { partners: [partner(other, zone, true)] } });

const ITEMS = [
  item(ids.toEnter, "Soudures des réseaux", 12, [{ rule: "non_observable", status: "fail", code: "NON_OBSERVABLE_TO_ENTER", version: 1,
    acceptable: false, reason: "Soudures : le plan ne les montre pas, quantité à saisir." }]),
  item(ids.z1, "EF Z1", 5, [duplicate(ids.z2, "Z2")]),
  item(ids.z2, "EF Z2", 3, [duplicate(ids.z1, "Z1")]),
];

// A floor of 19.5 m² measured, 20 m² printed, priced on the net floor basis (TI-686 D9, D17, D21).
const AREA_LINE = { ...item(ids.z1, "Revêtement de sol", 19.5, [{ rule: "area_printed", status: "fail", code: "AREA_PRINTED_MISMATCH",
  version: 3, acceptable: true, reason: "Surface écrite différente.", details: { printed_m2: 20, measured_m2: 19.5,
    expected_basis: "net_floor" } }]), unit: "m2" };
const D17_REFUSAL = "Même base que la prestation : les deux surfaces se comparent et la plus élevée est retenue. Retenez 20 m² avant d’accepter.";

/** Opens the acceptance of an area line alone (AREA_LINE by default), its reason, the net floor basis and a note filled in. */
async function justifyPrintedArea(user: ReturnType<typeof userEvent.setup>, reason: string, line: TakeoffJobItem = AREA_LINE) {
  vi.mocked(fetchTakeoffReview).mockResolvedValue({
    job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
    items: { data: [line], pagination: { total: 1, offset: 0, limit: 200 } },
  } as never);
  render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
  const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
  await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(1));
  choose(list, "Revêtement de sol");
  await user.click(screen.getByRole("button", { name: /^Accepter/ }));
  const dialog = await screen.findByRole("dialog", { name: "Justifier l’acceptation" });
  await user.selectOptions(within(dialog).getByLabelText("Motif de surface"), reason);
  await user.click(within(dialog).getByRole("radio", { name: "Sol net" }));
  await user.type(within(dialog).getByLabelText("Note"), "Tableau des surfaces du plan, indice B.");
  return dialog;
}

async function open() {
  render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
  const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
  await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(3));
  return list;
}

/** The amounts cannot be read here: that failure shows first over the plan, the rest one touch away. */
const unfoldNotes = () => fireEvent.click(screen.getByRole("button", { name: /autres? points?$/ }));

function choose(list: HTMLElement, designation: string) {
  fireEvent.click(within(list).getByText(designation));
}

beforeEach(() => {
  vi.mocked(fetchTakeoffReview).mockResolvedValue({
    job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
    items: { data: ITEMS, pagination: { total: 3, offset: 0, limit: 200 } },
  } as never);
  vi.mocked(fetchTakeoffDpgfSummary).mockResolvedValue({ summary: { total_lines: 0, to_confirm: 0, significant_gaps: 0,
    lines_without_proof: 0, forced_manual: 0, unused_takeoff_items: 0 } } as never);
  vi.mocked(fetchTakeoffJobPageContributions).mockResolvedValue({ version_id: VERSION_ID, pages: [], jobs: [],
    unidentified_item_ids: [], other_takeoff_line_count: 0 });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
  requestActivity.current = null;
});

describe("TakeoffTargetedReview", () => {

  it("uses one confirmation for more than 100 lines and reports a refusal from the last batch", async () => {
    const reason = "Mesure lue par le modèle, à confirmer.";
    const lines = Array.from({ length: 101 }, (_, index) => {
      const offset = String(index + 1).padStart(12, "0");
      return { ...item(`33333333-3333-4333-8333-${offset}`, `Longueur proposée ${index + 1}`, 7, []),
        is_excluded: true, exclusion_reason: reason, metadata: { arrival_review: { category: "model_measure", reason } } };
    });
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", version_number: 1 },
      items: { data: lines, pagination: { total: lines.length, offset: 0, limit: 200 } },
    } as never);
    const byId = new Map(lines.map((line) => [line.id, line]));
    let refusedId: string | undefined;
    vi.mocked(patchTakeoffItems).mockImplementation(async (_jobId, body) => {
      if (body.items.length === 1) refusedId = body.items[0].item_id;
      return { results: body.items.map(({ item_id }) => item_id === refusedId
        ? { item_id, success: false, error: "Plan à confirmer." }
        : { item_id, success: true, item: { ...byId.get(item_id)!, is_excluded: false, exclusion_reason: null } }),
      succeeded: refusedId ? 0 : body.items.length, failed: refusedId ? 1 : 0 };
    });
    const user = userEvent.setup();
    render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    await user.click(await screen.findByRole("button", { name: "Inclure les 101 lignes affichées" }));
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Confirmer l’inclusion" }));
    const result = await screen.findByRole("dialog", { name: "Résultat de l’inclusion" });
    expect(within(result).getByText(/100 sur 101/)).toBeVisible();
    expect(within(result).getByRole("list", { name: "Lignes refusées" })).toHaveTextContent(byId.get(refusedId!)!.designation);
    const batches = vi.mocked(patchTakeoffItems).mock.calls.map(([, body]) => body.items.map((entry) => entry.item_id));
    expect(batches.map(batch => batch.length)).toEqual([100, 1]);
    expect(new Set(batches.flat())).toEqual(new Set(lines.map((line) => line.id)));
  });

  it("confirms only the pending lines from the current category and names a refused line", async () => {
    const modelReason = "Mesure lue par le modèle, à confirmer.";
    const modelFirst = { ...item(ids.z1, "Longueur EF proposée", 18, []), is_excluded: true, exclusion_reason: modelReason,
      metadata: { arrival_review: { category: "model_measure", reason: modelReason } } };
    const modelSecond = { ...modelFirst, id: ids.z2, designation: "Surface du local proposée", quantity: 36, unit: "m2" };
    const countReason = "Comptage à vérifier.";
    const outside = { ...item(ids.toEnter, "Vannes comptées", 3, []), is_excluded: true, exclusion_reason: countReason,
      metadata: { arrival_review: { category: "count", reason: countReason } } };
    window.history.replaceState(null, "", `?category=model_measure&line=${outside.id}`);
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [modelFirst, modelSecond, outside], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    vi.mocked(patchTakeoffItems).mockResolvedValue({
      results: [
        { item_id: modelFirst.id, success: true, item: { ...modelFirst, is_excluded: false, exclusion_reason: null } },
        { item_id: modelSecond.id, success: false, error: "Les contrôles ont changé." },
      ],
      succeeded: 1, failed: 1,
    });
    const user = userEvent.setup();
    const list = await open();
    expect(within(list).getByRole("option", { name: /Vannes comptées.*Hors filtres/ })).toBeVisible();
    expect(within(list).getByRole("option", { name: /Longueur EF proposée.*À inclure.*Mesure lue par le modèle/ })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Inclure les 2 lignes affichées" }));
    const confirmation = await screen.findByRole("dialog", { name: "Inclure les 2 lignes affichées" });
    expect(within(confirmation).getAllByRole("listitem").map((entry) => entry.textContent))
      .toEqual([modelFirst.designation, modelSecond.designation]);
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    await user.click(within(confirmation).getByRole("button", { name: "Confirmer l’inclusion" }));

    expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, {
      selection: "displayed",
      items: [modelFirst, modelSecond].map((line) => ({ item_id: line.id, updated_at: line.updated_at,
        fields: { is_excluded: false, exclusion_reason: null } })),
    });
    const result = await screen.findByRole("dialog", { name: "Résultat de l’inclusion" });
    expect(within(result).getByRole("list", { name: "Lignes refusées" })).toHaveTextContent("Surface du local proposée · Les contrôles ont changé.");
    await user.click(within(result).getByRole("button", { name: "Fermer" }));
    expect(within(list).queryByText(modelFirst.designation)).not.toBeInTheDocument();
    expect(within(list).getByText(modelSecond.designation)).toBeVisible();
  });

  it("promotes only the lines named by the detail warning and keeps sending enabled", async () => {
    const overview = { ...item(ids.z1, "Tuyau de l'ensemble", 46, []),
      metadata: { source_document: { kind: "job_upload", job_id: JOB_ID } } };
    const other = { ...item(ids.z2, "Tuyau de l'autre page", 14, []), metadata: overview.metadata, source_page: 2, confidence: 0.6 };
    const outside = { ...item("33333333-3333-4333-8333-333333333334", "Tuyau hors emprise", 3, []), metadata: overview.metadata };
    const count = { ...item(ids.toEnter, "Comptage sur la même feuille", 1, []), metadata: overview.metadata };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "C", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [overview, other, outside, count], pagination: { total: 4, offset: 0, limit: 200 } },
    } as never);
    vi.stubGlobal("fetch", async (url: string) => {
      if (url !== `/api/takeoff/jobs/${JOB_ID}/review-context`) throw new Error("Unexpected request");
      return Response.json({ ok: true, data: { version_id: VERSION_ID, posts: [], unlinked_item_ids: [], item_pricing: [],
        detail_scale_warnings: [{
          overview: { plan_file_id: null, file_name: "plan.pdf", page: 1 },
          details: [
            // The context can still name lines whose page or unit has since been edited.
            { file_name: "detail-a.pdf", page: 1, reason: "no_scale", item_ids: [overview.id, other.id, count.id] },
            { file_name: "detail-b.pdf", page: 2, reason: "ambiguous_scale", item_ids: [overview.id] },
          ],
        }] } });
    });
    // Loading the job selects level C. Let React commit it before waiting for its lazy vector frame.
    await act(async () => {
      render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    });
    await act(async () => { await vi.dynamicImportSettled(); });
    const frame = await screen.findByRole("region", { name: "Lecture vectorielle du plan" });
    const list = within(frame).getByRole("listbox", { name: "Lignes à trancher" });
    expect(within(frame).getByRole("region", { name: "Décision sur la ligne" })).toBeInTheDocument();
    await within(list).findByText(overview.designation);
    choose(list, overview.designation);
    expect(await screen.findByText("detail-a.pdf (p. 1) · Échelle manquante")).toBeVisible();
    expect(screen.getByText("detail-b.pdf (p. 2) · Échelle ambiguë (plusieurs échelles lues)")).toBeVisible();
    expect(within(list).queryByText(outside.designation)).not.toBeInTheDocument();
    expect(within(list).queryByText(count.designation)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Envoyer au tableau de chiffrage" })).toBeEnabled();

    choose(list, other.designation);
    expect(within(screen.getByRole("region", { name: "Décision sur la ligne" }))
      .queryByText("Échelle du plan de détail")).not.toBeInTheDocument();
  });

  // TI-682 D11: an hypothesis arrives excluded. Ways the screen fails: the weld leaves the list with its exclusion and
  // is never entered; its entry is saved but the line stays excluded, out of the estimate; V or Inclure counts a
  // quantity to enter nobody entered; an estimate cannot be included from the list.
  it("keeps an hypothesis that arrived excluded in the list, and includes it with its entered quantity", async () => {
    const weld = { ...ITEMS[0], is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [weld, ITEMS[1], ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: ids.toEnter, success: true, item: { ...weld, is_excluded: false,
      exclusion_reason: null, quantity_entry_category: "site_survey", quantity_entry_note: null,
      rule_results: [{ rule: "non_observable", status: "pass", code: "NON_OBSERVABLE_ENTERED", version: 1, acceptable: false, reason: "Saisie." }],
      updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const list = await open();
    const option = within(list).getByRole("option", { name: /Soudures des réseaux/ });
    expect(option).toHaveTextContent(/Hypothèse/);
    choose(list, "Soudures des réseaux");

    expect(within(screen.getByRole("region", { name: "Décision sur la ligne" }))
      .getByText(TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable)).toBeInTheDocument();
    // Nothing to accept on a line still to include.
    expect(screen.queryByRole("button", { name: /^Accepter/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Inclure/ })).not.toBeInTheDocument();
    fireEvent.keyDown(list, { key: "i" });
    expect(patchTakeoffItems).not.toHaveBeenCalled();

    fireEvent.keyDown(list, { key: "F2" });
    const quantity = await screen.findByLabelText("Quantité à saisir");
    await waitFor(() => expect(quantity).toHaveFocus());
    fireEvent.keyDown(quantity, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Justifier la quantité saisie" });
    await user.selectOptions(within(dialog).getByLabelText("Justification"), "site_survey");
    await user.click(within(dialog).getByRole("button", { name: "Enregistrer la quantité" }));

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.toEnter, updated_at: weld.updated_at,
      fields: { quantity: 12, quantity_entry: expect.objectContaining({ category: "site_survey" }), is_excluded: false, exclusion_reason: null } }] }));
    await waitFor(() => expect(within(list).queryByText("Soudures des réseaux")).not.toBeInTheDocument());
  });

  it("asks what a weld rests on even before its rules were computed, and never offers Inclure for it", async () => {
    const weld = { ...item(ids.toEnter, "Soudures des réseaux", 12, []), unit: "u", rules_evaluated_at: null, is_excluded: true,
      exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.non_observable };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [weld, ITEMS[1], ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "Soudures des réseaux");

    expect(screen.queryByRole("button", { name: /^Inclure/ })).not.toBeInTheDocument();
    fireEvent.keyDown(list, { key: "i" });
    fireEvent.keyDown(list, { key: "F2" });
    const quantity = await screen.findByLabelText("Quantité à saisir");
    await waitFor(() => expect(quantity).toHaveFocus());
    fireEvent.keyDown(quantity, { key: "Enter" });
    expect(await screen.findByRole("dialog", { name: "Justifier la quantité saisie" })).toBeInTheDocument();
    expect(patchTakeoffItems).not.toHaveBeenCalled();
  });

  it("leaves an hypothesis of an applied job as it is: nothing includes it", async () => {
    const estimate = { ...item(ids.toEnter, "Réseau EF estimé", 40, []), unit: "ml", is_excluded: true,
      exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "applied", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [estimate, ITEMS[1], ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "Réseau EF estimé");

    expect(screen.getByRole("button", { name: /^Inclure/ })).toBeDisabled();
    fireEvent.keyDown(list, { key: "i" });
    expect(patchTakeoffItems).not.toHaveBeenCalled();
  });

  it("includes an estimate that arrived excluded with Inclure, and never accepts it with V", async () => {
    const estimate = { ...item(ids.toEnter, "Réseau EF estimé", 40, []), unit: "ml", metadata: { quantity_nature: "estimated" },
      is_excluded: true, exclusion_reason: TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [estimate, ITEMS[1], ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: ids.toEnter, success: true,
      item: { ...estimate, is_excluded: false, exclusion_reason: null, updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    const list = await open();
    choose(list, "Réseau EF estimé");

    expect(within(screen.getByRole("region", { name: "Décision sur la ligne" }))
      .getByText(TAKEOFF_HYPOTHESIS_EXCLUSION_REASONS.estimated)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Accepter/ })).toBeNull();
    fireEvent.keyDown(list, { key: "v" });
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    expect(within(screen.getByRole("toolbar", { name: "Décisions" })).getByRole("button", { name: /^Inclure/ })).toBeEnabled();
    fireEvent.keyDown(list, { key: "i" });

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.toEnter, updated_at: estimate.updated_at,
      fields: { is_excluded: false, exclusion_reason: null } }] }));
    await waitFor(() => expect(within(list).queryByText("Réseau EF estimé")).not.toBeInTheDocument());
  });

  // TI-686 D12: Enter on a quantity to enter opens « Justifier la quantité saisie »; the quantity is saved with what it
  // rests on, and the line then shows it.
  it("attests a quantity to enter confirmed as it is with its category, and never offers V for it", async () => {
    const entered = { ...ITEMS[0], quantity_entered_at: "2026-11-04T10:01:00.000Z", quantity_entered_by: "55555555-5555-4555-8555-555555555555",
      quantity_entry_category: "written_confirmation", quantity_entry_note: "Fiche atelier A-07", rules_stale: true,
      updated_at: "2026-11-04T10:01:00.000Z" };
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: ids.toEnter, success: true, item: entered }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const list = await open();
    choose(list, "Soudures des réseaux");

    expect(screen.getByRole("button", { name: /^Accepter/ })).toBeDisabled();
    expect(screen.getByText(/Une quantité à saisir ne s’accepte pas/)).toBeInTheDocument();
    fireEvent.keyDown(list, { key: "F2" });
    const quantity = await screen.findByLabelText("Quantité à saisir");
    await waitFor(() => expect(quantity).toHaveFocus());
    fireEvent.keyDown(quantity, { key: "Enter" });

    const dialog = await screen.findByRole("dialog", { name: "Justifier la quantité saisie" });
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    const save = within(dialog).getByRole("button", { name: "Enregistrer la quantité" });
    expect(save).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText("Justification"), "hypothesis");
    expect(save).toBeDisabled();
    await user.selectOptions(within(dialog).getByLabelText("Justification"), "written_confirmation");
    await user.type(within(dialog).getByLabelText("Ce qui fonde la quantité"), "Fiche atelier A-07");
    await user.click(save);

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.toEnter,
      updated_at: ITEMS[0].updated_at, fields: { quantity: 12, quantity_entry: { category: "written_confirmation", note: "Fiche atelier A-07" } } }] }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(await screen.findByText("Saisie : Confirmation écrite — Fiche atelier A-07")).toBeInTheDocument();
  });

  it("cancels the entry's justification with Escape, without saving", async () => {
    const user = userEvent.setup();
    const list = await open();
    choose(list, "Soudures des réseaux");
    fireEvent.keyDown(list, { key: "F2" });
    const quantity = await screen.findByLabelText("Quantité à saisir");
    await waitFor(() => expect(quantity).toHaveFocus());
    fireEvent.keyDown(quantity, { key: "Enter" });
    await screen.findByRole("dialog", { name: "Justifier la quantité saisie" });
    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(patchTakeoffItems).not.toHaveBeenCalled();
  });

  it("keeps a letter typed in the quantity in the field, and opens the exclusion from the list", async () => {
    const list = await open();
    choose(list, "EF Z1");
    fireEvent.keyDown(list, { key: "4" });
    const quantity = await screen.findByLabelText("Quantité");
    await waitFor(() => expect(quantity).toHaveValue("4"));
    fireEvent.keyDown(quantity, { key: "e" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.keyDown(quantity, { key: "Escape" });
    await waitFor(() => expect(list).toHaveFocus());
    fireEvent.keyDown(list, { key: "e" });
    expect(await screen.findByRole("dialog", { name: "Exclure 1 ligne" })).toBeInTheDocument();
    expect(patchTakeoffItems).not.toHaveBeenCalled();
  });

  // TI-684, written before the code: a copy read with another DN showed like any duplicate, « counted twice » for sure.
  it("says what a copy drawn at the same place reads differently, and that it may be another pipe", async () => {
    const contradicting: TakeoffRuleResult = { ...duplicate(ids.z2, "Z2"),
      details: { overlap_m: 1, partner_count: 1, reduction_target: duplicateTarget(ids.z2), partners: [{ ...partner(ids.z2, "Z2"), differs: ["network", "dn"] }] } };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], item(ids.z1, "EF Z1", 5, [contradicting]), ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Doublon entre zones" });
    expect(within(section).getByText(/Longueur dessinée au même endroit/)).toHaveTextContent("1,00 m");
    expect(within(section).queryByText(/Longueur comptée deux fois/)).toBeNull();
    expect(within(within(section).getByRole("list", { name: "Lignes des autres zones" })).getByText("Lu autrement : réseau, diamètre")).toBeInTheDocument();
    expect(within(section).getByText(/erreur de lecture, ou deux tuyaux distincts/)).toBeInTheDocument();
    // The same correction settles it when it is one run.
    expect(within(section).getByRole("button", { name: /^Retirer 1,00 m/ })).toBeInTheDocument();
    // A copy of the same reading keeps the plain wording.
    choose(list, "EF Z2");
    expect(screen.getByText(/Longueur comptée deux fois/)).toHaveTextContent("1,00 m");
    expect(screen.queryByText(/Lu autrement/)).toBeNull();
  });

  // TI-684, enlarged plans (written before the code): nothing said that the enlarged plan prevails and whose line to correct.
  it("says that the enlarged plan prevails on an overview's line, and leaves it the correction", async () => {
    const yielding: TakeoffRuleResult = { ...duplicate(ids.z2, "Z2"),
      details: { overlap_m: 1, partner_count: 1, partners: [{ ...partner(ids.z2, "Z2"), plan: "enlarged" }],
        reduction_target: duplicateTarget(ids.z2) } };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], item(ids.z1, "EF Z1", 5, [yielding]), ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Doublon entre zones" });
    expect(within(section).getByText("Le plan agrandi fait foi : retirez ici la longueur commune.")).toBeInTheDocument();
    expect(within(within(section).getByRole("list", { name: "Lignes des autres zones" })).getByText("Plan agrandi")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: /^Retirer 1,00 m/ })).toBeInTheDocument();
    choose(list, "EF Z2");
    expect(screen.queryByText(/le plan agrandi fait foi/i)).toBeNull();
  });

  it("offers no reduction on the enlarged plan's line and sends to the overview's line", async () => {
    const prevailing: TakeoffRuleResult = { ...duplicate(ids.z2, "Z2"),
      details: { overlap_m: 1, partner_count: 1, partners: [{ ...partner(ids.z2, "Z2"), plan: "overview" }] } };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], item(ids.z1, "EF Z1", 5, [prevailing]), ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Doublon entre zones" });
    expect(within(section).getByText(/corrigez celle du plan d’ensemble/)).toBeInTheDocument();
    expect(within(within(section).getByRole("list", { name: "Lignes des autres zones" })).getByText("Plan d’ensemble")).toBeInTheDocument();
    expect(within(section).queryByRole("button", { name: /^Retirer/ })).toBeNull();
  });

  it("names the plan a vector reading not retained faces, without asking a correction of an excluded line", async () => {
    const facing: TakeoffRuleResult = { ...duplicate(ids.z2, "Z2"),
      details: { overlap_m: 1, partner_count: 1, partners: [{ ...partner(ids.z2, "Z2"), plan: "enlarged" }],
        reduction_target: duplicateTarget(ids.z2) } };
    const candidate = { ...item(ids.z1, "EF Z1", 5, [facing]), is_excluded: true, metadata: { vector: { kind: "network" } },
      exclusion_reason: "Lecture vectorielle : à comparer à la lecture du plan, non appliquée par défaut." };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], candidate, ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Doublon entre zones" });
    expect(within(section).getByText(/Longueur commune à comparer/)).toHaveTextContent("1,00 m");
    expect(within(within(section).getByRole("list", { name: "Lignes des autres zones" })).getByText("Plan agrandi")).toBeInTheDocument();
    expect(within(section).queryByText(/se retire de cette ligne/)).toBeNull();
    expect(within(section).queryByRole("button", { name: /^Retirer/ })).toBeNull();
  });

  // TI-684, coverage by the overview (written before the code): the failure was listed with its reason only, nothing
  // said how much to remove nor offered it.
  it("offers to remove what the enlarged plan does not draw of an overview's line, or to accept it", async () => {
    const uncovered: TakeoffRuleResult = { rule: "zone_coverage", status: "fail", code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", version: 101,
      acceptable: true, reason: "Tronçon du plan d’ensemble que le plan agrandi (Z2) ne dessine pas.", details: { level: "R+1", uncovered_m: 2, reduction_target: coverageTarget } };
    const overviewLine = item(ids.z1, "EF Z1", 5, [uncovered]);
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], overviewLine, ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Couverture des plans agrandis" });
    expect(within(section).getByText(/Longueur encore comptée que le plan agrandi ne dessine pas/)).toHaveTextContent("2,00 m");
    expect(within(section).getByText(/sinon acceptez la ligne \(V\)/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Doublon entre zones" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(section).getByRole("button", { name: /^Retirer 2,00 m/ }));
    });
    expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.z1, updated_at: overviewLine.updated_at,
      expected_rules_evaluated_at: overviewLine.rules_evaluated_at, fields: { quantity: 3, reduction_target: coverageTarget } }] });
  });

  it.each(["zone_overlap", "zone_coverage"] as const)("offers to recalculate a saved %s without a withdrawal target", async (rule) => {
    const old: TakeoffRuleResult = rule === "zone_overlap"
      ? { ...duplicate(ids.z2, "Z2"), details: { overlap_m: 1, partners: [partner(ids.z2, "Z2")] } }
      : { rule, status: "fail", code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", version: 201, acceptable: true,
        reason: "Tronçon absent du détail.", details: { uncovered_m: 2 } };
    const line = { ...item(ids.z1, "EF Z1", 5, [old]), rules_stale: false, quantity_reductions: [] };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], line, ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    choose(await open(), "EF Z1");
    unfoldNotes();
    expect(screen.getByRole("button", { name: "Recalculer les règles" })).toBeEnabled();
    expect(screen.queryByText("Règles à recalculer")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Retirer [0-9]/ })).toBeNull();
  });

  it("offers both identified removals when the overview carries both failures", async () => {
    const uncovered: TakeoffRuleResult = { rule: "zone_coverage", status: "fail", code: "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN", version: 101,
      acceptable: true, reason: "Tronçon du plan d’ensemble que le plan agrandi (Z2) ne dessine pas.", details: { level: "R+1", uncovered_m: 2, reduction_target: coverageTarget } };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], item(ids.z1, "EF Z1", 5, [duplicate(ids.z2, "Z2"), uncovered]), ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    const list = await open();
    choose(list, "EF Z1");
    const section = screen.getByRole("region", { name: "Couverture des plans agrandis" });
    expect(within(section).getByRole("button", { name: /^Retirer 2,00 m/ })).toBeEnabled();
    expect(within(screen.getByRole("region", { name: "Doublon entre zones" })).getByRole("button", { name: /^Retirer 1,00 m/ })).toBeInTheDocument();
    vi.mocked(patchTakeoffItems).mockResolvedValueOnce({ results: [{ item_id: ids.z1, success: false,
      error: "Conflit de concurrence" }], succeeded: 0, failed: 1 });
    await act(async () => { fireEvent.click(within(section).getByRole("button", { name: /^Retirer 2,00 m/ })); });
    unfoldNotes();
    expect(screen.getByRole("button", { name: "Recalculer les règles" })).toBeEnabled();
    expect(within(section).queryByRole("button", { name: /^Retirer/ })).toBeNull();
  });

  // TI-719, written before the fix: the screen chose its line in an effect, which runs after the lines are shown. A
  // click landing in between (a user quick on a list just shown, open() returning there under CI load) was replaced by
  // the first line, and a click right after a decision by the line that followed the decided one.
  // beforePassiveEffectsOf replays that ordering on every run.
  it("keeps the line clicked as soon as the lines are shown instead of the first line", async () => {
    let load: (value: unknown) => void = () => undefined;
    vi.mocked(fetchTakeoffReview).mockReturnValue(new Promise((resolve) => { load = resolve; }) as never);
    render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    const list = screen.getByRole("listbox", { name: "Lignes à trancher" });

    const clicked = beforePassiveEffectsOf(() => within(list).queryByText("EF Z1") !== null, () => choose(list, "EF Z1"));
    load({ job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: ITEMS, pagination: { total: 3, offset: 0, limit: 200 } } });
    await clicked.done();

    expect(within(list).getByRole("option", { name: /EF Z1/ })).toHaveAttribute("aria-selected", "true");
    expect(within(list).getByRole("option", { name: /Soudures des réseaux/ })).toHaveAttribute("aria-selected", "false");
    expect(within(screen.getByRole("region", { name: "Décision sur la ligne" })).getByRole("heading", { level: 3 })).toHaveTextContent("EF Z1");
  });

  it("keeps the line clicked right after a decision took the decided line out of the list", async () => {
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(patchTakeoffItems).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    const list = await open();
    choose(list, "EF Z1");
    fireEvent.click(screen.getByRole("button", { name: /^Retirer 1,00 m/ }));
    expect(patchTakeoffItems).toHaveBeenCalledTimes(1);

    // Z1 settled and Z2 not read back: Z1 leaves the list, the line that followed it (Z2) would take the focus.
    const clicked = beforePassiveEffectsOf(() => within(list).queryByText("EF Z1") === null, () => choose(list, "Soudures des réseaux"));
    answer({ results: [{ item_id: ids.z1, success: true, item: { ...ITEMS[1], quantity: 4, rule_results: [resolved(ids.z2, "Z2")],
      updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    await clicked.done();

    expect(within(list).getByRole("option", { name: /Soudures des réseaux/ })).toHaveAttribute("aria-selected", "true");
    expect(within(list).getByRole("option", { name: /EF Z2/ })).toHaveAttribute("aria-selected", "false");
    expect(within(screen.getByRole("region", { name: "Décision sur la ligne" })).getByRole("heading", { level: 3 })).toHaveTextContent("Soudures des réseaux");
  });

  it("reads the partner of a settled pair back with the saved line", async () => {
    const settledZ1 = { ...ITEMS[1], quantity: 4, rule_results: [resolved(ids.z2, "Z2")], updated_at: "2026-11-04T10:01:00.000Z" };
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: ids.z1, success: true, item: settledZ1 }], succeeded: 1, failed: 0,
      rule_states: [
        { item_id: ids.z1, rule_results: [resolved(ids.z2, "Z2")], rules_evaluated_at: "2026-11-04T10:01:01.000Z", rules_stale: false },
        { item_id: ids.z2, rule_results: [resolved(ids.z1, "Z1")], rules_evaluated_at: "2026-11-04T10:01:01.000Z", rules_stale: false },
      ] });
    const list = await open();
    choose(list, "EF Z1");
    expect(screen.getByText(/Longueur comptée deux fois/)).toHaveTextContent("1,00 m");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Retirer 1,00 m/ }));
    });

    expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.z1, updated_at: ITEMS[1].updated_at,
      expected_rules_evaluated_at: ITEMS[1].rules_evaluated_at, fields: { quantity: 4, reduction_target: duplicateTarget(ids.z2) } }] });
    await waitFor(() => expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual([
      expect.stringContaining("Soudures des réseaux"),
    ]));
  });

  it("takes one decision at a time: the partner waits for the first one's answer", async () => {
    let answer: (value: unknown) => void = () => undefined;
    vi.mocked(patchTakeoffItems).mockReturnValue(new Promise((resolve) => { answer = resolve; }) as never);
    const list = await open();
    choose(list, "EF Z1");
    fireEvent.click(screen.getByRole("button", { name: /^Retirer 1,00 m/ }));
    choose(list, "EF Z2");
    fireEvent.keyDown(list, { key: "v" });
    fireEvent.keyDown(list, { key: "e" });

    expect(screen.getByRole("button", { name: /^Retirer 1,00 m/ })).toBeDisabled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(patchTakeoffItems).toHaveBeenCalledTimes(1);
    await act(async () => answer({ results: [{ item_id: ids.z1, success: true, item: ITEMS[1] }], succeeded: 1, failed: 0 }));
  });

  it("lets Enter act on a button after the quantity field was only passed through", async () => {
    const list = await open();
    choose(list, "Soudures des réseaux");
    const quantity = screen.getByLabelText("Quantité à saisir");
    act(() => quantity.focus());
    const exclude = screen.getByRole("button", { name: /^Exclure/ });
    act(() => exclude.focus());
    fireEvent.keyDown(exclude, { key: "Enter" });

    // A quantity to enter is never patched straight away: an entry committed by this Enter would open its
    // justification step. Neither happens.
    expect(screen.queryByRole("dialog", { name: "Justifier la quantité saisie" })).not.toBeInTheDocument();
    expect(patchTakeoffItems).not.toHaveBeenCalled();
    // The field passed through left no entry behind: nothing is offered to save.
    expect(screen.queryByRole("button", { name: /^Enregistrer/ })).not.toBeInTheDocument();
  });

  it("opens the folded decision panel to show an entry started with F2", async () => {
    const list = await open();
    choose(list, "EF Z1");
    fireEvent.click(screen.getByRole("button", { name: "Décision" }));
    expect(screen.getByLabelText("Quantité")).not.toBeVisible();
    act(() => list.focus());
    fireEvent.keyDown(list, { key: "F2" });

    const quantity = await screen.findByLabelText("Quantité");
    await waitFor(() => expect(quantity).toHaveFocus());
    expect(quantity).toHaveValue("5");
  });

  // An iPad's keyboard has no F2, and a Mac's sends brightness without fn: Q starts the same entry.
  it("starts an entry with Q as with F2", async () => {
    const list = await open();
    choose(list, "EF Z1");
    act(() => list.focus());
    fireEvent.keyDown(list, { key: "q" });

    const quantity = await screen.findByLabelText("Quantité");
    await waitFor(() => expect(quantity).toHaveFocus());
    expect(quantity).toHaveValue("5");
  });

  // TI-686 D9: « Retenir 20 m² » saves the printed surface, but the computation that follows failed: the line is stale,
  // so the acceptance stays closed. The dialog says why, where the user acts, instead of a silent disabled button.
  it("says why the acceptance stays closed when the line is stale after the printed surface is retained", async () => {
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: AREA_LINE.id, success: true, item: { ...AREA_LINE, quantity: 20,
      rules_stale: true, updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const dialog = await justifyPrintedArea(user, "printed_area_basis_identified");
    const confirm = within(dialog).getByRole("button", { name: "Confirmer l’acceptation" });
    expect(confirm).toBeDisabled();
    // The quantity below the printed surface is explained by the button that retains it, not by a second message.
    expect(within(dialog).queryByText(D17_REFUSAL)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Retenir 20 m²" }));

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: AREA_LINE.id,
      updated_at: AREA_LINE.updated_at, expected_rules_evaluated_at: AREA_LINE.rules_evaluated_at, fields: { quantity: 20 } }] }));
    await waitFor(() => expect(within(dialog).queryByRole("button", { name: "Retenir 20 m²" })).not.toBeInTheDocument());
    expect(confirm).toBeDisabled();
    expect(within(dialog).getByText("Recalculez les règles avant d’accepter la ligne.")).toBeInTheDocument();
  });

  // TI-686 D21: « contour mesuré retenu » says the printed surface covers another outline. On the price line's basis
  // too, nothing compares: the quantity stays the line's, nothing to retain, V is offered at 19.5 m².
  const OUTLINE_SENTENCE = "Même base, autre périmètre : la quantité reste celle de la ligne ; la surface écrite reste visible "
    + "dans le contrôle.";
  it("accepts a measured outline on the price line's basis at the line's quantity", async () => {
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: AREA_LINE.id, success: true, item: { ...AREA_LINE,
      is_verified: true, updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const dialog = await justifyPrintedArea(user, "measured_outline_retained");
    expect(within(dialog).getByText(OUTLINE_SENTENCE)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /^Retenir/ })).not.toBeInTheDocument();
    expect(within(dialog).queryByText(D17_REFUSAL)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Confirmer l’acceptation" }));

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: AREA_LINE.id,
      updated_at: AREA_LINE.updated_at, expected_rules_evaluated_at: AREA_LINE.rules_evaluated_at, fields: { is_verified: true,
        verification_justification: { area_printed: { reason_code: "measured_outline_retained", retained_basis: "net_floor",
          note: "Tableau des surfaces du plan, indice B." } } } }] }));
  });

  // A vector room labelled « sol net » is stored at max(polygon, printed) when the line is created (vectors/items.ts):
  // here 20 m² for 19.5 measured. The dialog must not say the quantity stays the measurement: it stays the line's,
  // 20 m², and V sends no quantity.
  it("never calls the stored maximum of a vector net-floor room its measurement", async () => {
    const stored = { ...AREA_LINE, quantity: 20 };
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: stored.id, success: true, item: { ...stored,
      is_verified: true, updated_at: "2026-11-04T10:01:00.000Z" } }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const dialog = await justifyPrintedArea(user, "measured_outline_retained", stored);
    expect(within(dialog).getByText(OUTLINE_SENTENCE)).toBeInTheDocument();
    expect(within(dialog).queryByText(/reste la mesure/)).not.toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Confirmer l’acceptation" }));

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: stored.id,
      updated_at: stored.updated_at, expected_rules_evaluated_at: stored.rules_evaluated_at, fields: { is_verified: true,
        verification_justification: { area_printed: { reason_code: "measured_outline_retained", retained_basis: "net_floor",
          note: "Tableau des surfaces du plan, indice B." } } } }] }));
  });

  // Codex #162: the field's blur ended an unchanged entry before the click on « Enregistrer » landed.
  it("confirms an unchanged quantity to enter with a click on Enregistrer, then Enter in its justification", async () => {
    vi.mocked(patchTakeoffItems).mockResolvedValue({ results: [{ item_id: ids.toEnter, success: true, item: ITEMS[0] }], succeeded: 1, failed: 0 });
    const user = userEvent.setup();
    const list = await open();
    choose(list, "Soudures des réseaux");
    await user.click(screen.getByRole("button", { name: /^Saisir/ }));
    await waitFor(() => expect(screen.getByLabelText("Quantité à saisir")).toHaveFocus());
    await user.click(screen.getByRole("button", { name: /^Enregistrer/ }));
    const dialog = await screen.findByRole("dialog", { name: "Justifier la quantité saisie" });
    await user.selectOptions(within(dialog).getByLabelText("Justification"), "site_survey");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledWith(JOB_ID, { items: [{ item_id: ids.toEnter,
      updated_at: ITEMS[0].updated_at, fields: { quantity: 12, quantity_entry: { category: "site_survey" } } }] }));
  });
  // TI-749: the line's confidence is read by lineConfidence, so the doubts of a vector reading lower it and are listed
  // beside it; a failed rule keeps its own card. Ways it fails: the level ignores the doubts, or they are not shown.
  it("lists the doubts of a vector line beside its level, without repeating its failed rule", async () => {
    const doubtful = { ...ITEMS[1], confidence: 0.5,
      metadata: { vector: { kind: "network" }, confidence: { rule_version: 1, doubts: ["DN_NOT_READ", "SCALE_NOT_CHECKED"] } } };
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [ITEMS[0], doubtful, ITEMS[2]], pagination: { total: 3, offset: 0, limit: 200 } },
    } as never);
    choose(await open(), "EF Z1");
    const decision = screen.getByRole("region", { name: "Décision sur la ligne" });
    expect(within(decision).getByText("Confiance moyenne")).toBeVisible();
    const reasons = within(decision).getByRole("list", { name: "Raisons du niveau de confiance" });
    expect(within(reasons).getAllByRole("listitem").map((entry) => entry.textContent)).toEqual(["Diamètre non lu sur le plan."]);
    expect(within(decision).getByText("Tronçon compté aussi sur Z2.")).toBeVisible();
    expect(decision.textContent).not.toMatch(/confiance[^.]*\d\s*%/i);
  });

  // The strip offers one way forward: a plan read against the list of items is sent item by item, any other job to the
  // estimate table. Ways it fails: both offered at once; the table's send offered for a plan it refuses; a disabled send
  // that does not say why.
  it("offers the one sending that suits the job, and says why it waits", async () => {
    const { unmount } = render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444"
      canEdit={false} />);
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    const table = await screen.findByRole("button", { name: "Envoyer au tableau de chiffrage" });
    expect(table).toBeDisabled();
    expect(table).toHaveAccessibleDescription(/Ce métré est accessible en lecture seule\./);
    // Why it waits is read over the plan, wherever the button is, not only in the lines' panel.
    expect(screen.getAllByText("Ce métré est accessible en lecture seule.").some((text) => text.closest("[role='status']"))).toBe(true);
    expect(screen.queryByRole("button", { name: "Envoyer ce plan au devis" })).not.toBeInTheDocument();
    unmount();

    const activity = (canSendItems: boolean) => ({ order: "item_list", units: { units: [{ jobId: JOB_ID, name: "Plan fictif R+1" }] },
      jobs: [{ jobId: JOB_ID, canSendItems, applied: false }] });
    requestActivity.current = activity(true);
    const sendable = render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    expect(screen.getByTestId("item-send-review-notice")).toHaveTextContent(
      "Ce plan s’envoie au devis poste par poste, ici ou depuis le tableau des postes.");
    expect(screen.getByRole("button", { name: "Envoyer ce plan au devis" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Envoyer au tableau de chiffrage" })).not.toBeInTheDocument();
    sendable.unmount();

    requestActivity.current = activity(false);
    const unsendable = render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    expect(screen.getByTestId("item-send-review-notice")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Envoyer/ })).not.toBeInTheDocument();
    unsendable.unmount();

    // Round 3 of the lot's review: a plan sent item by item showed the table send's blocker (« Incluez au moins une
    // ligne… ») as a warning beside its enabled « Envoyer ce plan au devis ». Its send is another gesture: no table blocker.
    requestActivity.current = activity(true);
    vi.mocked(fetchTakeoffReview).mockResolvedValue({
      job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
      items: { data: [], pagination: { total: 0, offset: 0, limit: 200 } },
    } as never);
    const editable = render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    expect(screen.getByTestId("item-send-review-notice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Envoyer ce plan au devis" })).toBeEnabled();
    // Nothing of the table's send is said beside it, in any status of the page.
    for (const status of screen.queryAllByRole("status")) {
      expect(status).not.toHaveTextContent(/Incluez au moins une ligne|lecture seule|à trancher avant|anomalies bloquantes/);
    }
    // The complete review stays one link away at every width (the strip's link leaves a phone).
    expect(screen.getAllByRole("link", { name: /^(Ouvrir la revue complète|Revue complète)$/ }).length).toBeGreaterThan(0);
    editable.unmount();

    // The frame's third review, E: a member who only reads lost the sentence that says why nothing is offered.
    requestActivity.current = activity(false);
    render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" canEdit={false} />);
    await screen.findByRole("listbox", { name: "Lignes à trancher" });
    expect(screen.queryByRole("button", { name: /^Envoyer/ })).not.toBeInTheDocument();
    expect(screen.getByText("Ce métré est accessible en lecture seule.").closest("[role='status']")).not.toBeNull();
    unfoldNotes();
    expect(screen.getByRole("link", { name: "Ouvrir la revue complète" })).toBeInTheDocument();
  });

  // TI-682 lot D, PR 1: the page this takeoff re-reads is already in the estimate through an earlier takeoff. The
  // targeted review names it at its head with that takeoff (and opens it) before the application. Written before the banner.
  // The atelier says it in a note over the plan; its detail lies in « Couverture », which the note's « Voir » opens.
  it("names a page already in the estimate through another takeoff, and opens that takeoff", async () => {
    const earlier = "66666666-6666-4666-8666-666666666666";
    const earlierVersion = "77777777-7777-4777-8777-777777777777";
    vi.mocked(fetchTakeoffJobPageContributions).mockResolvedValue({ version_id: VERSION_ID, other_takeoff_line_count: 2, unidentified_item_ids: [],
      jobs: [{ id: earlier, estimate_version_id: earlierVersion, created_at: "2026-11-10T09:30:00.000Z", source_file_name: "plan.pdf" }],
      pages: [{ file_name: "plan.pdf", page: 1, item_ids: [ids.z1, ids.z2], earlier: [{ job_id: earlier, line_count: 2, takeoff_item_ids: [] }], own_line_count: 0 }] });
    await open();
    const note = (await screen.findByText("1 page de ce métré est déjà au devis.")).closest<HTMLElement>("[role='status']")!;
    expect(screen.getByRole("region", { name: "Pages déjà au devis", hidden: true })).not.toBeVisible();
    unfoldNotes();
    fireEvent.click(within(note).getByRole("button", { name: "Voir la couverture" }));
    const banner = screen.getByRole("region", { name: "Pages déjà au devis" });
    expect(banner).toBeVisible();
    // « Couverture » opens, its heading holds the focus, and counts what it holds to see.
    await waitFor(() => expect(screen.getByRole("button", { name: "Couverture" })).toHaveFocus());
    expect(screen.getByRole("button", { name: "Couverture" })).toHaveAccessibleDescription("1 à voir");
    expect(within(banner).getByRole("heading", { level: 3, name: "Pages déjà au devis" })).toBeInTheDocument();
    expect(banner).toHaveTextContent("plan.pdf, page 1 : déjà au devis par le métré du 10/11/2026 (plan.pdf), 2 lignes");
    expect(within(banner).getByRole("link", { name: "Ouvrir le métré" })).toHaveAttribute("href",
      `/dashboard/affaires/44444444-4444-4444-8444-444444444444/takeoff/${earlier}/review?versionId=${earlierVersion}`);
    // Their Z1/Z2 duplicates pair two lines of this takeoff, not a line of the earlier one: the banner leaves them alone.
    expect(banner).not.toHaveTextContent("ne retirez pas la ligne");
    expect(fetchTakeoffJobPageContributions).toHaveBeenCalledWith(JOB_ID, VERSION_ID, expect.anything());
  });

  // TI-701 (D13), the filters as the reviewer drives them. Ways the screen fails, written before it: a reload or a shared
  // link loses them (or their counts) because they live in the page only; the line whose quantity is being typed
  // vanishes when a filter drops it, with what was typed; « Effacer les filtres » leaves one on; a filter whose data the
  // job lacks is offered empty.
  describe("filters", () => {
    const NET = { ef1: "55555555-5555-4555-8555-555555555551", ef2: "55555555-5555-4555-8555-555555555552",
      eu: "55555555-5555-4555-8555-555555555553", none: "55555555-5555-4555-8555-555555555554" };
    const LINE = (index: number) => `66666666-6666-4666-8666-66666666666${index}`;
    const run = (id: string, designation: string, quantity: number, network: string | null) => ({ ...item(id, designation, quantity, []),
      metadata: network ? { rule_inputs: { version: 2, source: "designation", kind: "network", network, material: "cuivre", dn: null,
        non_observable: null, model_quantity: quantity } } : {} });
    const LINES = [run(NET.ef1, "EF cuivre DN 22", 10, "EF"), run(NET.ef2, "EF cuivre DN 28", 2, "EF"),
      run(NET.eu, "EU PVC DN 100", 8, "EU"), run(NET.none, "Tube sans réseau", 3, null)];
    // Each line of a post the review recommends (level B lists them for that), the first three priced: 500 €, 20 €,
    // 320 € of 840 €. 500 € and 320 € make 97 % of it: they are the large amounts.
    const CONTEXT = { version_id: VERSION_ID, unlinked_item_ids: [NET.none],
      posts: LINES.map((line, index) => ({ line_id: LINE(index), title: line.designation, lot_id: null, amount_cents: null,
        lot_amount_cents: null, impact_cents: null, recommend_review: true, item_ids: [line.id] })),
      item_pricing: [[NET.ef1, 5000], [NET.ef2, 1000], [NET.eu, 4000]].map(([item_id, unit_price_cents], index) => ({ item_id,
        line_id: LINE(index), pricing_status: "priced", unit_price_cents, lot: null })) };

    function serve(context: unknown = CONTEXT) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, data: context }), { status: 200 })));
      vi.mocked(fetchTakeoffReview).mockResolvedValue({
        job: { id: JOB_ID, status: "completed", level: "B", source_file_name: "plan.pdf", plan_set_id: null, version_number: 1 },
        items: { data: LINES, pagination: { total: LINES.length, offset: 0, limit: 200 } },
      } as never);
    }
    async function openFiltered(lines: number) {
      render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
      const list = await screen.findByRole("listbox", { name: "Lignes à trancher" });
      await waitFor(() => expect(within(list).queryAllByRole("option")).toHaveLength(lines));
      return list;
    }
    // A row reads its designation first.
    const names = (list: HTMLElement) => within(list).queryAllByRole("option").map((option) => option.firstElementChild?.textContent);
    const group = () => screen.getByRole("group", { name: "Filtrer les lignes" });
    /** The amounts and the values fold under « Filtres »; the view stays in sight. */
    const unfold = async () => fireEvent.click(await within(group()).findByRole("button", { name: /^Filtres/ }));

    it("keeps « gros montants » and a network through a reload, with the same lines and counts", async () => {
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&line=${NET.ef2}`);
      serve();
      const user = userEvent.setup();
      let list = await openFiltered(4);
      await unfold();
      await user.click(await within(group()).findByRole("button", { name: "Gros montants 2" }));
      expect(names(list)).toEqual(["EF cuivre DN 22", "EF cuivre DN 28", "EU PVC DN 100"]);
      // The line the address opened stays listed while in focus; another one chosen, it leaves.
      expect(screen.getByText("« EF cuivre DN 28 » est hors filtres, affichée tant qu’elle est ouverte.")).toBeInTheDocument();
      choose(list, "EU PVC DN 100");
      await waitFor(() => expect(names(list)).toEqual(["EF cuivre DN 22", "EU PVC DN 100"]));
      // An estimate to rank the lines, never an HT total (owner review): no euro figure.
      expect(within(group()).getByText("Gros montants : 2 lignes du métré, 97 % du montant estimé (quantité × prix unitaire), dont 2 à revoir."))
        .toBeInTheDocument();
      expect(group().textContent).not.toMatch(/€|\bHT\b/);
      await user.click(within(within(group()).getByRole("group", { name: "Réseau ou lot" })).getByRole("checkbox", { name: "EF · Eau froide 1" }));
      expect(names(list)).toEqual(["EF cuivre DN 22"]);
      const search = new URLSearchParams(window.location.search);
      expect([search.get("versionId"), search.get("large"), search.getAll("network")]).toEqual([VERSION_ID, "1", ["EF"]]);
      const counts = group().textContent;
      expect(within(group()).getByRole("button", { name: "Gros montants 1" })).toHaveAttribute("aria-pressed", "true");
      // Reload immediately after the network filter moves focus from EU to EF.
      expect(search.get("line")).toBe(NET.ef1);

      cleanup();
      list = await openFiltered(1);
      expect(names(list)).toEqual(["EF cuivre DN 22"]);
      // Folded, the filters say how many apply.
      expect(within(group()).getByRole("button", { name: "Filtres 2" })).toHaveAttribute("aria-expanded", "false");
      await unfold();
      expect(within(group()).getByRole("button", { name: "Gros montants 1" })).toHaveAttribute("aria-pressed", "true");
      expect(within(group()).getByRole("checkbox", { name: "EF · Eau froide 1" })).toBeChecked();
      expect(group().textContent).toBe(counts);
    });

    it.each(["zone", "surface"])("keeps a %s link until the reviewer chooses another line", async (kind) => {
      const zoneQuery = kind === "zone" ? `&line=${NET.ef1}&zoneDeduite=${LINE(5)}` : "";
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&surface=${NET.ef2}${zoneQuery}`);
      serve();
      let list = await openFiltered(4);
      expect(within(list).getByRole("option", { name: /EF cuivre DN 28/ })).toHaveAttribute("aria-selected", "true");

      choose(list, "EU PVC DN 100");
      await waitFor(() => expect(new URLSearchParams(window.location.search).get("line")).toBe(NET.eu));
      const address = new URLSearchParams(window.location.search);
      expect([address.get("surface"), address.get("zoneDeduite")]).toEqual([null, null]);

      cleanup();
      list = await openFiltered(4);
      expect(within(list).getByRole("option", { name: /EU PVC DN 100/ })).toHaveAttribute("aria-selected", "true");
    });

    it("keeps the line whose quantity is being typed when a filter drops it, then lets it go", async () => {
      serve();
      const user = userEvent.setup();
      const list = await openFiltered(4);
      choose(list, "EF cuivre DN 28");
      fireEvent.keyDown(list, { key: "4" });
      const quantity = await screen.findByLabelText("Quantité");
      await waitFor(() => expect(quantity).toHaveFocus());
      await unfold();
      await user.click(await within(group()).findByRole("button", { name: "Gros montants 2" }));
      expect(names(list)).toEqual(["EF cuivre DN 22", "EF cuivre DN 28", "EU PVC DN 100"]);
      expect(within(within(list).getByRole("option", { name: /EF cuivre DN 28/ })).getByText("Hors filtres")).toBeInTheDocument();
      expect(screen.getByText("« EF cuivre DN 28 » est hors filtres, affichée pendant sa modification.")).toBeInTheDocument();
      expect(screen.getByLabelText("Quantité")).toHaveValue("4");
      fireEvent.keyDown(screen.getByLabelText("Quantité"), { key: "Escape" });
      await waitFor(() => expect(names(list)).toEqual(["EF cuivre DN 22", "EU PVC DN 100"]));
      expect(patchTakeoffItems).not.toHaveBeenCalled();
    });

    it("clears every filter at once, and offers no filter whose data the job lacks", async () => {
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&view=uncertain&unpriced=1&plan=plan.pdf%7C`);
      serve();
      const user = userEvent.setup();
      const list = await openFiltered(1);
      expect(names(list)).toEqual(["Tube sans réseau"]);
      await unfold();
      expect(within(group()).getByRole("button", { name: "Non chiffré 1" })).toHaveAttribute("aria-pressed", "true");
      // No line names a level or a zone: that filter is not offered.
      expect(within(group()).queryAllByText("Niveau ou zone")).toHaveLength(0);
      await user.click(within(group()).getByRole("button", { name: "Effacer les filtres" }));
      expect(names(list)).toHaveLength(4);
      // No filter left in the address, only the version (and the line in focus, once written).
      expect([...new URLSearchParams(window.location.search).keys()].filter((key) => key !== "line")).toEqual(["versionId"]);
      expect(within(group()).queryByRole("button", { name: "Effacer les filtres" })).not.toBeInTheDocument();
    });

    it("records a filter while loading and resolves the incoming line when the rows arrive", async () => {
      const missing = LINE(9);
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&line=${missing}`);
      serve();
      const gate = Promise.withResolvers<void>();
      const load = vi.mocked(fetchTakeoffReview).getMockImplementation()!;
      vi.mocked(fetchTakeoffReview).mockImplementationOnce(async (...args) => {
        await gate.promise;
        return load(...args);
      });
      render(<TakeoffTargetedReview jobId={JOB_ID} versionId={VERSION_ID} projectId="44444444-4444-4444-8444-444444444444" />);
      fireEvent.click(within(group()).getByRole("button", { name: /^Incertaines/ }));
      const loading = new URLSearchParams(window.location.search);
      expect([loading.get("view"), loading.get("line")]).toEqual(["uncertain", missing]);
      await act(async () => gate.resolve());
      const selected = await screen.findByRole("option", { selected: true });
      const ready = new URLSearchParams(window.location.search);
      expect(ready.get("view")).toBe("uncertain");
      expect(selected.id).toBe(`targeted-line-${ready.get("line")}`);
      expect(ready.get("line")).not.toBe(missing);
    });

    // Review of TI-701: written with another state, the address made the router restore the page, dropping a
    // navigation under way (a click on « Revue complète » while a decision's answer moved the focus).
    it("writes the address under the router's own history state", async () => {
      const routerState = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: "tree" };
      window.history.replaceState(routerState, "", `/review/targeted?versionId=${VERSION_ID}`);
      serve();
      const user = userEvent.setup();
      await openFiltered(4);
      await unfold();
      await user.click(await within(group()).findByRole("button", { name: "Gros montants 2" }));
      expect(new URLSearchParams(window.location.search).get("large")).toBe("1");
      expect(window.history.state).toEqual(routerState);
    });

    it("hides « gros montants » and « non chiffré » without amounts, and ignores them in the address, saying so", async () => {
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&large=1`);
      serve({ version_id: VERSION_ID, unlinked_item_ids: [], posts: CONTEXT.posts, item_pricing: [] });
      const list = await openFiltered(4);
      await unfold();
      expect(within(group()).queryByRole("button", { name: /^Gros montants/ })).not.toBeInTheDocument();
      expect(within(group()).queryByRole("button", { name: /^Non chiffré/ })).not.toBeInTheDocument();
      expect(within(group()).getByText("Montants indisponibles pour ce métré : « Gros montants » est ignoré.")).toBeInTheDocument();
      expect(names(list)).toHaveLength(4);
    });

    it("ignores a kind of value no line holds, rather than listing nothing", async () => {
      window.history.replaceState(null, "", `/review/targeted?versionId=${VERSION_ID}&location=RDC%7CZ1`);
      serve();
      const list = await openFiltered(4);
      expect(within(group()).getByText("Aucune ligne ne porte « Niveau ou zone » : ce filtre est ignoré.")).toBeInTheDocument();
      expect(names(list)).toHaveLength(4);
    });
  });
});
