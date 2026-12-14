import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));
vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/tenant-context")>()),
  getAuthenticatedContext: vi.fn(),
}));
vi.mock("@/lib/affaires/intake-workspace-server", () => ({
  fetchAffaireIntakeWorkspace: vi.fn(async () => null),
  fetchAffaireIntakeManagerSignals: vi.fn(),
}));
vi.mock("@/lib/estimates/v3-margin-evidence-server", () => ({ loadV3MarginEvidence: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { fetchAffaireRegisterScopeOptions } from "./register-scope-server";
import {
  fetchAffaireHubCoreData,
  fetchAffaireHubCurrentVersion,
  fetchAffaireHubCurrentVersionAfterApproval,
  fetchAffaireHubPlansSummary,
  fetchAffaireHubSummary,
  fetchAffaireQuantityReviewHeader,
  fetchProjectVersionList,
} from "@/lib/affaires/server";
import { createInMemoryRestApi, type InMemoryRestHandler, type InMemoryRestRequest } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

// Reads of the affaire page that asked the database a question another read already answered.

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "11111111-1111-4111-8111-111111111111";
const AFFAIRE = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001";
const OTHER_AFFAIRE = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const versionId = (affaire: string, number: number) => `${affaire.slice(0, -4)}${String(number).padStart(4, "0")}`.replace(/^a{8}/, "bbbbbbbb");

function project(id: string) {
  return {
    id, tenant_id: TENANT_ID, user_id: OWNER_ID, name: "Affaire fictive", reference: null, client_name: null,
    site_address: null, site_contacts: null, is_archived: false,
  };
}

function version(affaire: string, number: number) {
  return {
    id: versionId(affaire, number), tenant_id: TENANT_ID, project_id: affaire, version_number: number, status: "draft",
    total_ht_cents: 100000, margin_multiplier: 1, updated_at: `2026-03-0${number}T09:00:00.000Z`,
    calc_engine_version: 1, content_revision: 1, calc_snapshot_content_revision: null, calc_snapshot_context: null,
  };
}

function item(id: string, versionOf: string, itemType: "line" | "section") {
  return {
    id, version_id: versionOf, item_type: itemType, position: Number(id.at(-1)), parent_id: null,
    title: `Poste ${id.at(-1)}`, source_provider: id.endsWith("2") ? "dpgf" : null,
  };
}

function planSet(id: string, affaire: string, estimateVersionId: string, createdAt: string) {
  return { id, tenant_id: TENANT_ID, project_id: affaire, name: `Plans ${id.slice(-1)}`, metadata: {}, estimate_version_id: estimateVersionId, created_at: createdAt };
}

function affaireApi(extra: {
  versions?: Array<Record<string, unknown>>;
  failFirstCurrentVersionRead?: boolean;
  readVersions?: InMemoryRestHandler;
} = {}) {
  const items = [
    item("cccccccc-cccc-4ccc-8ccc-000000000001", versionId(AFFAIRE, 2), "section"),
    item("cccccccc-cccc-4ccc-8ccc-000000000002", versionId(AFFAIRE, 2), "line"),
    item("cccccccc-cccc-4ccc-8ccc-000000000003", versionId(AFFAIRE, 2), "line"),
    item("cccccccc-cccc-4ccc-8ccc-000000000004", versionId(AFFAIRE, 1), "line"),
  ];
  const api = createInMemoryRestApi({
    estimate_projects: [project(AFFAIRE), project(OTHER_AFFAIRE)],
    estimate_versions: extra.versions ?? [version(AFFAIRE, 1), version(AFFAIRE, 2), version(OTHER_AFFAIRE, 1)],
    // The plans of the current version come first; a newer set belongs to an older version.
    plan_sets: [
      planSet("dddddddd-dddd-4ddd-8ddd-000000000001", AFFAIRE, versionId(AFFAIRE, 2), "2026-03-02T10:00:00.000Z"),
      planSet("dddddddd-dddd-4ddd-8ddd-000000000002", AFFAIRE, versionId(AFFAIRE, 1), "2026-03-04T10:00:00.000Z"),
      planSet("dddddddd-dddd-4ddd-8ddd-000000000003", OTHER_AFFAIRE, versionId(OTHER_AFFAIRE, 1), "2026-03-01T10:00:00.000Z"),
      planSet("dddddddd-dddd-4ddd-8ddd-000000000004", OTHER_AFFAIRE, versionId(AFFAIRE, 2), "2026-03-05T10:00:00.000Z"),
    ],
  }, {
    ...(extra.failFirstCurrentVersionRead ? { estimate_versions: failingFirstCurrentVersionRead() } : {}),
    ...(extra.readVersions ? { estimate_versions: extra.readVersions } : {}),
    "rpc/read_role_policy": () => Response.json(null),
    "rpc/read_estimate_version_items": (url) => {
      const versionOf = url.searchParams.get("p_version_id");
      const itemType = url.searchParams.get("item_type")?.replace(/^eq\./, "");
      return items.filter((row) => row.version_id === versionOf && (!itemType || itemType === "in.(section,line)" || row.item_type === itemType));
    },
  });
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    supabase: api.client, userId: OWNER_ID, tenantId: TENANT_ID, tenantRole: "engineer", isTenantAdmin: false,
  } as never);
  return api;
}

/** Answers the current-version read of an affaire, after a first read that times out (an error value, not a throw). */
function failingFirstCurrentVersionRead() {
  let reads = 0;
  return (url: URL, rows: Array<Record<string, unknown>>) => {
    reads += 1;
    if (reads === 1) {
      const refusal = new Error("statement timeout");
      refusal.name = "AbortError";
      throw refusal;
    }
    return rows
      .filter((row) => `eq.${row.project_id}` === url.searchParams.get("project_id"))
      .sort((left, right) => Number(right.version_number) - Number(left.version_number))
      .slice(0, 1);
  };
}

const currentVersionReads = (requests: InMemoryRestRequest[]) => requests.filter((request) =>
  request.table === "estimate_versions" && request.url.searchParams.get("order")?.startsWith("version_number.desc") &&
  !request.url.searchParams.has("status"));

beforeEach(() => {
  vi.clearAllMocks();
});

describe("affaire hub reads asked once", () => {
  it.each([false, true])("uses only the complete approval read for both outlines unless the version changed (%s)", async changed => {
    const current = version(AFFAIRE, 2);
    const { requests } = affaireApi({ versions: [current] });
    await runInRequestScope(async () => {
      const { supabase, tenantId } = await getAuthenticatedContext();
      const before = await fetchAffaireHubCurrentVersion(AFFAIRE);
      const projectId = AFFAIRE;
      const after = readAllEstimateItems({ supabase, tenantId, versionId: current.id, revision: current }).then(() => {
        if (changed) current.content_revision++;
        return fetchAffaireHubCurrentVersionAfterApproval(projectId, current.id);
      });
      const [{ summary }, options, checked] = await Promise.all([
        fetchAffaireHubCoreData(projectId, after),
        fetchAffaireRegisterScopeOptions({ projectId, versionId: current.id, check: { before, after } }),
        after,
      ]);
      expect(summary.lineCount).toBe(2);
      expect(summary.structureMode).toMatchObject({ importedLineCount: 1, manualLineCount: 1 });
      expect(options.lots.map(row => row.label)).toEqual(["01 - Poste 1"]);
      expect(options.lines.map(row => row.label)).toEqual(["02 - Poste 2", "03 - Poste 3"]);
      expect(currentVersionReads(requests)).toHaveLength(2);
      const reads = requests.filter(r => r.table === "rpc/read_estimate_version_items");
      expect(reads).toHaveLength(changed ? 3 : 1);
      expect(checked?.summary).toEqual(summary.currentVersion);
      expect(checked?.summary).not.toHaveProperty("tenant_id");
    });
  });

  it("falls back when the last page arrives after the independent version check began", async () => {
    const current = version(AFFAIRE, 2);
    // Hold the response body of the fresh SELECT. The load completes while that SELECT is in flight.
    const response = Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
    let reads = 0;
    const { requests } = affaireApi({
      readVersions: url => {
        if (url.searchParams.get("order")?.startsWith("version_number.desc") && ++reads === 2) {
          return new Response(new ReadableStream<Uint8Array>({
            start(controller) { response.resolve(controller); },
          }), { headers: { "content-type": "application/json", "content-range": "0-0/1" } });
        }
        return [current];
      },
    });
    await runInRequestScope(async () => {
      const { supabase, tenantId } = await getAuthenticatedContext();
      const before = await fetchAffaireHubCurrentVersion(AFFAIRE);
      const after = fetchAffaireHubCurrentVersionAfterApproval(AFFAIRE, current.id);
      const controller = await response.promise;
      const both = Promise.all([
        fetchAffaireHubCoreData(AFFAIRE, after),
        fetchAffaireRegisterScopeOptions({ projectId: AFFAIRE, versionId: current.id, check: { before, after } }),
      ]);
      try {
        await readAllEstimateItems({ supabase, tenantId, versionId: current.id, revision: current });
      } finally {
        controller.enqueue(new TextEncoder().encode(JSON.stringify([current])));
        controller.close();
      }
      const [{ summary }, options] = await both;
      expect([summary.lineCount, options.lines.length]).toEqual([2, 2]);
      expect(requests.filter(r => r.table === "rpc/read_estimate_version_items")).toHaveLength(3);
    });
  });

  it("rejects a replaced current version even when the previous items are available", async () => {
    const current = version(AFFAIRE, 2);
    affaireApi({ versions: [current] });
    await runInRequestScope(async () => {
      const { supabase, tenantId } = await getAuthenticatedContext();
      const before = await fetchAffaireHubCurrentVersion(AFFAIRE);
      await readAllEstimateItems({ supabase, tenantId, versionId: current.id, revision: current });
      current.id = versionId(AFFAIRE, 3);
      await expect(fetchAffaireHubCurrentVersionAfterApproval(AFFAIRE, before!.id))
        .rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    });
  });

  it("shows the amount in the currency of this project's latest accepted version", async () => {
    affaireApi({ versions: [
      { ...version(AFFAIRE, 1), status: "accepted", currency: "GBP" },
      { ...version(AFFAIRE, 2), status: "accepted", currency: "USD", total_ht_cents: 12345 },
      { ...version(AFFAIRE, 3), currency: "EUR" },
      { ...version(OTHER_AFFAIRE, 4), status: "accepted", currency: "GBP" },
    ] });
    const header = await runInRequestScope(() => fetchAffaireQuantityReviewHeader(AFFAIRE));
    expect(header.acceptedAmount).toBe("$123.45");
  });

  it("counts the current version's lines from the lines it reads, without a separate count", async () => {
    const { requests } = affaireApi();

    const summary = await fetchAffaireHubSummary(AFFAIRE, { liveV3Margin: false });

    expect(summary.lineCount).toBe(2);
    expect(summary.currentVersion?.id).toBe(versionId(AFFAIRE, 2));
    expect(requests.filter((request) => request.table === "rpc/read_estimate_version_items")
      .map((request) => request.method)).toEqual(["GET"]);
  });

  it("does not present a version archived between the list and the detail read as accepted", async () => {
    const accepted = { ...version(AFFAIRE, 1), status: "accepted" };
    const draft = version(AFFAIRE, 2);
    affaireApi({
      readVersions: (url) => {
        const filters = url.searchParams;
        const id = filters.get("id");
        const response = id
          ? [{ ...accepted, status: "archived" }]
          : filters.get("order")?.startsWith("version_number.desc") ? [draft] : [accepted, draft];
        return response.filter((row) =>
          filters.get("tenant_id") === `eq.${row.tenant_id}` &&
          filters.get("project_id") === `eq.${row.project_id}` &&
          (id === null || id === `eq.${row.id}`) &&
          (!filters.has("status") || filters.get("status") === `eq.${row.status}`));
      },
    });

    const summary = await fetchAffaireHubSummary(AFFAIRE, { liveV3Margin: false });

    expect(summary.currentVersion?.id).toBe(draft.id);
    expect(summary.acceptedVersion).toBeNull();
  });

  it("gives the plans summary the hub's current version, read once per affaire in a request", async () => {
    const { requests } = affaireApi();

    const [current, plans, otherPlans] = await runInRequestScope(() => Promise.all([
      fetchAffaireHubCurrentVersion(AFFAIRE),
      fetchAffaireHubPlansSummary(AFFAIRE),
      fetchAffaireHubPlansSummary(OTHER_AFFAIRE),
    ]));

    expect(current?.id).toBe(versionId(AFFAIRE, 2));
    // Each affaire proposes the plans of its own current version, not the newest set.
    expect(plans.defaultPlanSetId).toBe("dddddddd-dddd-4ddd-8ddd-000000000001");
    expect(otherPlans.defaultPlanSetId).toBe("dddddddd-dddd-4ddd-8ddd-000000000003");
    expect(currentVersionReads(requests).map((request) => request.url.searchParams.get("project_id")).sort())
      .toEqual([`eq.${AFFAIRE}`, `eq.${OTHER_AFFAIRE}`]);
  });

  it("does not hold a failed current-version read: the hub and the plans summary share one further attempt", async () => {
    const { requests } = affaireApi({ failFirstCurrentVersionRead: true });

    const [current, plans] = await runInRequestScope(() => Promise.all([
      fetchAffaireHubCurrentVersion(AFFAIRE),
      fetchAffaireHubPlansSummary(AFFAIRE),
    ]));

    expect(current?.id).toBe(versionId(AFFAIRE, 2));
    expect(plans.defaultPlanSetId).toBe("dddddddd-dddd-4ddd-8ddd-000000000001");
    expect(currentVersionReads(requests)).toHaveLength(2);
  });

  it("lists the versions without asking for a page after the last one", async () => {
    const { requests } = affaireApi();

    const versions = await fetchProjectVersionList(AFFAIRE);

    // The fixture answers whole rows: compare the listed columns.
    expect(versions.map(({ id, version_number, calc_engine_version }) => ({ id, version_number, calc_engine_version }))).toEqual([
      { id: versionId(AFFAIRE, 1), version_number: 1, calc_engine_version: 1 },
      { id: versionId(AFFAIRE, 2), version_number: 2, calc_engine_version: 1 },
    ]);
    expect(requests.filter((request) => request.table === "estimate_versions")).toHaveLength(1);
  });

  it("still reads every page of an affaire with more versions than a page holds", async () => {
    const many = Array.from({ length: 1001 }, (_, index) => ({
      ...version(AFFAIRE, 1),
      id: `eeeeeeee-eeee-4eee-8eee-${String(index).padStart(12, "0")}`,
      version_number: index + 1,
    }));
    const { requests } = affaireApi({ versions: many });

    const versions = await fetchProjectVersionList(AFFAIRE);

    expect(versions.map((row) => row.version_number)).toEqual(many.map((row) => row.version_number));
    expect(requests.filter((request) => request.table === "estimate_versions").map((request) =>
      request.url.searchParams.get("offset") ?? "0")).toEqual(["0", "1000"]);
  });
});
