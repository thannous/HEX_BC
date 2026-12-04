import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";

import type { WebMcpTool } from "@/lib/webmcp/model-context";

import { EstimatePricingRound } from "./EstimatePricingRound";
import { PRICING_ROUND_SUPERSEDED } from "./pricing-round-controller";

const mocks = vi.hoisted(() => ({ simulate: vi.fn() }));
vi.mock("@/lib/estimates/batch-operations-client", () => ({ simulateEstimateBatch: mocks.simulate }));

const VERSION = "7c1d2e3f-4a5b-4c6d-8e7f-000000000001";
const LINE = "7c1d2e3f-4a5b-4c6d-8e7f-000000000002";
const OTHER = "7c1d2e3f-4a5b-4c6d-8e7f-000000000003";
const tools = new Map<string, WebMcpTool>();
const run = (name: string, input: object = {}) => tools.get(name)!.execute(input, { signal: new AbortController().signal });
type Props = ComponentProps<typeof EstimatePricingRound>;

const line = (id: string, position: number) => ({ id, item_type: "line", parent_id: null, position, title: `Ligne fictive ${position}`, quantity: 2,
  unit_code: "u", pricing_status: "priced", k_fo: 1.3, unit_price_ht_cents: null, was_not_priced: false, status_reason: null });
function meta(status: "draft" | "sent" = "draft", archived = false): Props["meta"] {
  const items = [line(LINE, 1), line(OTHER, 2)];
  return {
    v3Grid: {}, getVersionToken: () => "2026-12-04T09:00:00.000000+00:00",
    editorTableProps: { items, qualityFlagsByItemId: { [LINE]: ["missing_price"], [OTHER]: ["missing_price"] }, isReadOnly: status !== "draft",
      projectIsArchived: archived, onOpenSupplierPreselectionDialog: vi.fn() },
    toolbarProps: { status, hasPendingChanges: false, autoSaveStatus: "idle" },
    drawerProps: { hasUnsavedSettings: false, isSavingSettings: false, isSaveBlocked: false },
    summaryBarProps: { currency: "EUR" },
    linePatch: { previewItemPatch: (id: string, patch: object) => ({ data: { ...items.find((item) => item.id === id), ...patch } }), patchItem: vi.fn() },
  } as unknown as Props["meta"];
}
const showLine = vi.fn<(lineId: string, options?: { focus?: boolean }) => boolean>(() => true);
const view = (props: Partial<Props> = {}) => (
  <EstimatePricingRound meta={meta()} versionId={VERSION} role="engineer" retainOffer={{ current: null }} showLine={showLine} webMcpEnabled {...props} />
);

beforeEach(() => {
  Object.defineProperty(document, "modelContext", { configurable: true, value: {
    registerTool(tool: WebMcpTool, { signal }: { signal: AbortSignal }) {
      tools.set(tool.name, tool);
      signal.addEventListener("abort", () => tools.delete(tool.name));
    },
  } });
  mocks.simulate.mockResolvedValue({ before_basis: "computed", lines: [{ item_id: LINE, before: { pu_ht_cents: null, line_total_ht_cents: null, cost_ht_cents: 0 },
    after: { pu_ht_cents: 100, line_total_ht_cents: 200, cost_ht_cents: 150 } }], total_ht_cents: { before: 0, after: 200 } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  tools.clear();
  Reflect.deleteProperty(document, "modelContext");
});

// TI-746, review 1 (finding 13): the preparation is declared only to a member who may write the draft.
it("declares the preparation only while the member may write the draft, and declares it again when that changes", async () => {
  const mount = render(view({ meta: meta("sent") }));
  await waitFor(() => expect([...tools.keys()]).toEqual(["ligne_suivante_a_chiffrer", "lire_offres_ligne"]));
  mount.rerender(view());
  await waitFor(() => expect([...tools.keys()]).toEqual(["ligne_suivante_a_chiffrer", "lire_offres_ligne", "preparer_proposition_ligne"]));
  mount.rerender(view({ role: "viewer" }));
  await waitFor(() => expect([...tools.keys()]).not.toContain("preparer_proposition_ligne"));
  // Test plan, cases 22 and 23 (point 17): a draft of an archived affaire is read-only too.
  mount.rerender(view());
  await waitFor(() => expect([...tools.keys()]).toContain("preparer_proposition_ligne"));
  mount.rerender(view({ meta: meta("draft", true) }));
  await waitFor(() => expect([...tools.keys()]).toEqual(["ligne_suivante_a_chiffrer", "lire_offres_ligne"]));
});

// TI-746, review 1 (findings 5 and 7): the browser's agent moves the round without the keyboard, and hears when its
// proposal was replaced rather than shown.
it("moves the round for the agent without the focus, and reports a proposal another request replaced", async () => {
  render(view());
  await waitFor(() => expect(tools.size).toBe(3));
  await run("ligne_suivante_a_chiffrer");
  await run("ligne_suivante_a_chiffrer");
  expect(showLine).toHaveBeenLastCalledWith(LINE, { focus: false });
  let release!: (value: unknown) => void;
  mocks.simulate.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  const replaced = run("preparer_proposition_ligne", { changement: "k_fo", kFo: 1.2 });
  await waitFor(() => expect(mocks.simulate).toHaveBeenCalledOnce());
  await run("ligne_suivante_a_chiffrer");
  release({ before_basis: "computed", lines: [], total_ht_cents: { before: 0, after: 0 } });
  expect(await replaced).toEqual({ remplacee: true, message: PRICING_ROUND_SUPERSEDED });
});
