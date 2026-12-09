import { beforeEach, describe, expect, it, vi } from "vitest";

import { readVerticalLineSources } from "@/lib/takeoff/vertical-line-source-server";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { resolveItemDetailPlan } from "@/lib/takeoff/item-detail-plan-server";
import { loadItemLines } from "@/lib/takeoff/item-table-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

import { AssistantDocumentLedger } from "./document-citations";
import { readAssistantTakeoffDecision } from "./takeoff-decision-server";

vi.mock("@/lib/takeoff/vertical-line-source-server", () => ({ readVerticalLineSources: vi.fn(async () => new Map()) }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({ assertEstimateVersionUnchanged: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/takeoff/item-detail-plan-server", () => ({ resolveItemDetailPlan: vi.fn() }));
vi.mock("@/lib/takeoff/item-table-server", () => ({ loadItemLines: vi.fn() }));
vi.mock("@/lib/takeoff/rules/plan-revisions-server", () => ({ readPlanRevisionSelection: vi.fn() }));

const ids = ["tenant", "project", "version", "line", "item", "target", "send", "revision", "copy", "move", "plan", "job", "file", "answer"] as const;
const { tenant, project, version, line, item, target, send, revision, copy, move, plan, job, file, answer } =
  Object.fromEntries(ids.map((name, index) => [name, "ba560000-0000-4000-8000-" + String(index + 1).padStart(12, "0")])) as Record<typeof ids[number], string>;
const scope = { tenant_id: tenant, project_id: project, version_id: version };
const sent = { id: send, command_kind: "send", created_at: "2026-11-25T10:00:00Z",
  result: { lines: [{ estimate_item_id: line, item_id: item, target_key: "ensemble" }] },
  write_plan: { targets: [{ key: "ensemble", item_id: item, quantity_after: 38, unit_code: "u",
    quantity: { reference: 24, measured: 38, retained: 38, kept_entry: false } }] } };
const revised = { id: revision, command_kind: "revise", created_at: "2026-11-26T10:00:00Z",
  result: { lines: [{ estimate_item_id: line, item_id: item, quantity_after: 28, unit_code: "u" }] } };
const copied = { id: copy, command_kind: "copy", created_at: "2026-11-27T10:00:00Z",
  result: { copied_from_receipt_id: send } };
const moved = { id: move, command_kind: "redistribute", created_at: "2026-11-28T10:00:00Z",
  result: { destinations: [{ target_id: target, line_id: line, quantity: 31 }] } };

function fixture(receiptId: string, receipts: Array<typeof sent | typeof revised | typeof copied | typeof moved>) {
  const api = createInMemoryRestApi({
    estimate_versions: [{ ...scope, id: version }],
    estimate_items: [{ id: line, tenant_id: tenant, version_id: version, item_type: "line", quantity: 32, unit_code: "ens" }],
    takeoff_item_send_targets: [{ ...scope, id: target, estimate_item_id: line, item_id: item, unit_code: "u" }],
    takeoff_item_send_parts: [{ ...scope, receipt_id: receiptId, job_id: job, answer_id: answer, plan_logical_id: plan, pages: [6],
      kind: "measured", decision_revision: 1, entry_revision: null, quantity: 28, unit: "u" }],
    takeoff_item_send_receipts: receipts.map((receipt) => ({ ...scope, ...receipt })),
    "rpc/read_takeoff_plan_location_source": [{ current_copy: true }],
  }, {
    takeoff_item_send_parts: (url, rows) => url.searchParams.get("answer_id") === "neq." + answer ? [] : rows,
    takeoff_item_send_receipts: (url, rows) => rows.filter((receipt) => {
      const id = url.searchParams.get("id");
      const kind = url.searchParams.get("command_kind");
      return id ? id === "eq." + receipt.id : kind === "eq." + receipt.command_kind;
    }),
  });
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    project: { id: project }, context: { tenantId: tenant, supabase: api.client },
  } as unknown as Awaited<ReturnType<typeof requireAffaireAccess>>);
  const documents = new AssistantDocumentLedger();
  return { ...api, ask: (output?: "voice") => readAssistantTakeoffDecision(project, { versionId: version, lineId: line }, documents, output) };
}

describe("source d’un report de métré après modification du devis", () => {
  beforeEach(() => {
    vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
    vi.mocked(loadItemLines).mockResolvedValue({
      lines: [{ readings: [{ planKey: plan, answer: { answerId: answer }, decision: { kind: "accepted", revision: 1 } }] }],
    } as unknown as Awaited<ReturnType<typeof loadItemLines>>);
    vi.mocked(readPlanRevisionSelection).mockResolvedValue(() => []);
    vi.mocked(resolveItemDetailPlan).mockResolvedValue({
      plan: { key: plan, name: "Ventilation B.pdf", planFileId: file, generation: null, contentSha256: null, pageCount: 6, pagesRead: [6] },
      reading: { jobId: job, status: "completed", finishedAt: null, answer: { answerId: answer, scopePages: [6] } },
      document: { kind: "attested", href: "/api/takeoff/fixture" },
    });
  });

  it.each([revision, send])("lit la correction même quand l’apport qui reste dépend du reçu %s", async (receiptId) => {
    const { ask, requests } = fixture(receiptId, [sent, revised]);
    expect(await ask()).toMatchObject({
      report: { operation: "correction", quantite_ecrite: 28, unite: "u", apport: { quantite: 28, unite: "u", nature: "measured" } },
      devis: { quantite_actuelle: 32, unite: "ens" },
      source: { page: 6, citation: expect.stringContaining("[[plan:") },
    });
    const correction = requests.find(({ table, url }) => table === "takeoff_item_send_receipts" && url.searchParams.get("command_kind") === "eq.revise");
    expect(correction?.url.searchParams.get("result")).toBe("cs." + JSON.stringify({ lines: [{ estimate_item_id: line, item_id: item }] }));
    expect(correction?.url.searchParams.get("tenant_id")).toBe("eq." + tenant);
    expect(correction?.url.searchParams.get("version_id")).toBe("eq." + version);
  });

  it("retrouve le plan depuis une copie et donne la page à la voix", async () => {
    const { ask } = fixture(copy, [copied]);
    expect(await ask("voice")).toMatchObject({
      report: { operation: "copie", quantite_ecrite: null, apport: { quantite: 28 } },
      source: { plan: "Ventilation B.pdf", page: 6, etat: "actuelle", citation: null },
    });
  });

  it("lit la redistribution la plus récente même si l’apport reste lié au premier envoi", async () => {
    const { ask, requests } = fixture(send, [sent, revised, moved]);
    expect(await ask()).toMatchObject({
      report: { operation: "redistribution", quantite_ecrite: 31, unite: "u", apport: { quantite: 28 } },
      devis: { quantite_actuelle: 32, unite: "ens" },
    });
    const redistribution = requests.find(({ url }) => url.searchParams.get("command_kind") === "eq.redistribute");
    expect(redistribution?.url.searchParams.get("result")).toBe("cs." + JSON.stringify({ destinations: [{ target_id: target, line_id: line }] }));
  });
});

it.each(["m",null])("lit la verticale envoyée en mètres avec l’unité actuelle %s", async unit => {
  const api = fixture(send,[sent]);
  vi.mocked(readVerticalLineSources).mockResolvedValueOnce(new Map([[line, {
    project_id:project, item_id:item, version_id:version, receipt_id:send, quantity:38,unit,
    vertical:{id:revision, revision:1,active:true,quantity:25.3,unit:"m",measure:"length",scope_kind:"all",shaft_number:null,
      shaft_label:null, verticals_count:1,left_out_count:0,lines:[]},
    plans:[{job_id:job,kind:"measured",quantity:12.2,unit:"m"}],
  }]]));
  expect(await api.ask()).toMatchObject({report:{total_ligne:38,unite:unit,verticale:{quantite:25.3,unite:"m"},plans:[{quantite:12.2}]},
    devis:{quantite_actuelle:38,unite:unit}});
});
