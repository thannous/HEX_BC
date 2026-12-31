import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/estimates/request-version-access", () => ({ readApprovalVersionAccess: vi.fn() }));
vi.mock("@/lib/estimates/version-lifecycle-server", () => ({ getEstimateSendBlockers: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("not-found");
  }),
}));
vi.mock("@/components/EstimateDocument", () => ({ EstimateDocument: vi.fn(() => null) }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: vi.fn() }));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: vi.fn(),
  assertEstimateVersionUnchanged: vi.fn(),
}));
vi.mock("@/lib/estimates/approval-summary-page", () => ({
  readApprovalSummaryForPage: vi.fn(async () => null),
}));
vi.mock("@/lib/estimates/approval-decision-journal-server", () => ({
  listEstimateApprovalDecisionJournal: vi.fn(async () => null),
}));
vi.mock("@/lib/estimates/version-list-server", () => ({
  listEstimateProjectVersions: vi.fn(async () => ({ items: [], pagination: { page: 1, pageSize: 10, total: 0 } })),
  listEstimateVersionVariants: vi.fn(async () => ({ base_version_id: null, items: [] })),
}));
vi.mock("@/lib/estimates/version-seal-server", () => ({ verifyEstimateSeal: vi.fn() }));
vi.mock("@/lib/affaires/server", () => ({ fetchAffaireHubPlansSummary: vi.fn(async () => null) }));
vi.mock("@/lib/affaires/register-read-server", () => ({ fetchAffaireRegisterSummary: vi.fn(async () => null) }));
vi.mock("@/lib/estimates/pdf-generator", async () => {
  const { DEFAULT_ESTIMATE_PDF_LAYOUT } = await import("@/lib/estimates/pdf-layout");
  return { resolveEstimatePdfPreviewLayout: vi.fn(async () => ({ layout: DEFAULT_ESTIMATE_PDF_LAYOUT })) };
});

import { headers } from "next/headers";
import { InitialEstimateBoundary } from "@/components/navigation/DashboardPageBoundary";
import { getEstimateSendBlockers } from "@/lib/estimates/version-lifecycle-server";
import { readApprovalVersionAccess } from "@/lib/estimates/request-version-access";
import { listEstimateProjectVersions } from "@/lib/estimates/version-list-server";
import { fetchAffaireHubPlansSummary } from "@/lib/affaires/server";
import { EstimateDocument } from "@/components/EstimateDocument";
import { getUserContext } from "@/lib/auth/server";
import { readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  SENT_ESTIMATE_IDS,
  SENT_ENGINE_1_LINE,
  SENT_ESTIMATE_LIVE_HT_CENTS,
  SENT_ESTIMATE_PROJECT,
  SENT_ESTIMATE_STORED,
  SENT_ENGINE_1_VERSION,
  TODAY_LABOR_ROLE,
} from "@/test/fixtures/sent-estimate";

import EstimateDetailPage from "./page";
import PrintEstimatePage from "./print/page";

// The database as the tenant has it today: the role costs 15,00 €/h, 12,00 €/h when the estimate was sent.
function createSupabase(status: string) {
  const tables: Record<string, unknown[]> = {
    estimate_versions: [{ ...SENT_ENGINE_1_VERSION, status, estimate_projects: SENT_ESTIMATE_PROJECT }],
    labor_roles: [TODAY_LABOR_ROLE],
    estimate_emails: [],
  };
  return {
    async rpc(name: string, { p_tenant_id }: { p_tenant_id: string }) {
      expect(status).toBe("draft");
      expect(name).toBe("read_order_template_bank");
      expect(p_tenant_id).toBe(SENT_ESTIMATE_IDS.tenant);
      return { data: { tenantId: p_tenant_id, tenantName: "Atelier fictif", revision: 0, hydro: false, bank: null }, error: null };
    },
    from(table: string) {
      if (!(table in tables)) throw new Error(`Unexpected table: ${table}`);
      const rows = tables[table];
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        order: () => builder,
        limit: () => builder,
        single: async () => ({ data: rows[0], error: null }),
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return builder;
    },
  };
}

function findElement(node: unknown, type: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (node.type === type) return node;
  return findElement(node.props.children, type);
}

const PAGES = [
  ["detail page", (status: string) => render(EstimateDetailPage, status)],
  ["print page", (status: string) => render(PrintEstimatePage, status)],
] as const;

async function render(
  page: (props: { params: Promise<{ versionId: string }> }) => Promise<unknown>,
  status: string
) {
  vi.mocked(createSupabaseServerClient).mockResolvedValue(createSupabase(status) as never);
  const tree = await page({ params: Promise.resolve({ versionId: SENT_ESTIMATE_IDS.version }) });
  const document = findElement(tree, EstimateDocument);
  if (!document) throw new Error("The page renders no estimate document.");
  return document.props;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(headers).mockResolvedValue(new Headers() as never);
  vi.mocked(readApprovalVersionAccess).mockResolvedValue({ version: { content_revision: 10 } } as never);
  vi.mocked(getEstimateSendBlockers).mockResolvedValue({
    draft: true, versionId: SENT_ESTIMATE_IDS.version, versionUpdatedAt: SENT_ENGINE_1_VERSION.updated_at, blockers: [],
  } as never);
  vi.mocked(getUserContext).mockResolvedValue({
    tenantId: SENT_ESTIMATE_IDS.tenant,
    userEmail: "utilisateur@example.com",
    profile: { tenant_role: "engineer", full_name: "Utilisateur fictif", job_title: null, phone: null, work_email: null },
  } as never);
  vi.mocked(readAllEstimateItems).mockResolvedValue([SENT_ENGINE_1_LINE] as never);
});

it.each([["detail page", EstimateDetailPage], ["print page", PrintEstimatePage]])(
  "answers a malformed address with a 404, before any read, on the %s",
  async (_name, page) => {
    await expect(page({ params: Promise.resolve({ versionId: "3f2a" }) })).rejects.toThrow("not-found");
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
    expect(readApprovalVersionAccess).not.toHaveBeenCalled();
  },
);

describe.each(PAGES)("%s amounts", (_name, renderDocument) => {
  it("calculates an engine-1 draft with today's hourly rate", async () => {
    const document = await renderDocument("draft");
    expect(document.preserveStoredSnapshot).toBe(false);
    expect(document.company).toMatchObject({ name: "Atelier fictif", logo: "" });
    expect(document.totalHtCents).toBe(SENT_ESTIMATE_LIVE_HT_CENTS);
  });

  it.each(["sent", "accepted"])("shows a %s engine-1 version with its stored amounts", async (status) => {
    const document = await renderDocument(status);
    expect(document.preserveStoredSnapshot).toBe(true);
    expect([document.totalHtCents, document.totalTaxCents, document.totalTtcCents]).toEqual([
      SENT_ESTIMATE_STORED.htCents,
      SENT_ESTIMATE_STORED.taxCents,
      SENT_ESTIMATE_STORED.ttcCents,
    ]);
  });
});

describe("first response for a direct estimate", () => {
  const page = (status = "draft") => {
    vi.mocked(createSupabaseServerClient).mockResolvedValue(createSupabase(status) as never);
    return EstimateDetailPage({ params: Promise.resolve({ versionId: SENT_ESTIMATE_IDS.version }) });
  };

  it("streams a large quote before the items arrive and preserves the exact stored amounts", async () => {
    vi.mocked(readApprovalVersionAccess).mockResolvedValueOnce({ version: { content_revision: 10000 } } as never);
    const pending = Promise.withResolvers<never>();
    vi.mocked(readAllEstimateItems).mockReturnValueOnce(pending.promise);
    let response: unknown;
    const rendered = page("sent").then(node => { response = node; });
    try {
      await vi.waitFor(() => expect(findElement(response, InitialEstimateBoundary)?.props.children).toBeInstanceOf(Promise));
      expect(getEstimateSendBlockers).not.toHaveBeenCalled();
    } finally {
      pending.resolve([SENT_ENGINE_1_LINE] as never);
      await rendered;
    }
    const content = await findElement(response, InitialEstimateBoundary)?.props.children;
    expect(findElement(content, EstimateDocument)?.props.totalHtCents).toBe(SENT_ESTIMATE_STORED.htCents);
  });

  it("streams a slow first response even when the size hint is low", async () => {
    vi.useFakeTimers();
    const lines = Promise.withResolvers<never>();
    vi.mocked(readAllEstimateItems).mockReturnValueOnce(lines.promise);
    let response: unknown;
    const rendered = page("sent").then(node => { response = node; });
    try {
      await vi.advanceTimersByTimeAsync(199);
      expect(response).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(findElement(response, InitialEstimateBoundary)?.props.children).toBeInstanceOf(Promise);
      expect(findElement(response, InitialEstimateBoundary)?.props.stream).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
      lines.resolve([SENT_ENGINE_1_LINE] as never);
      await rendered;
      await findElement(response, InitialEstimateBoundary)?.props.children;
    }
  });

  it.each([[10, 10000], [10000, 10]])("keeps one root for a PDF refresh across hints %i → %i", async (before, after) => {
    for (const revision of [before, after]) {
      vi.mocked(readApprovalVersionAccess).mockResolvedValueOnce({ version: { content_revision: revision } } as never);
      const response = await page();
      expect(response.type).toBe(InitialEstimateBoundary);
      expect(response.key).toBeNull();
      expect(findElement(response, InitialEstimateBoundary)?.props.stream).toBe(revision === 10000);
      const content = await findElement(response, InitialEstimateBoundary)?.props.children;
      expect(findElement(content, EstimateDocument)?.props.totalHtCents).toBe(SENT_ESTIMATE_LIVE_HT_CENTS);
    }
  });

  it.each([[999, false], [1000, true]])("shares the item reader's size hint: revision %i streams %s", async (revision, stream) => {
    vi.mocked(readApprovalVersionAccess).mockResolvedValueOnce({ version: { content_revision: revision } } as never);
    const response = await page();
    expect(findElement(response, InitialEstimateBoundary)?.props.stream).toBe(stream);
    await findElement(response, InitialEstimateBoundary)?.props.children;
  });

  it("keeps the normal access and document checks when the size hint fails", async () => {
    vi.mocked(readApprovalVersionAccess).mockRejectedValueOnce(new Error("unavailable"));
    const response = await page();
    expect(findElement(response, EstimateDocument)?.props.totalHtCents).toBe(SENT_ESTIMATE_LIVE_HT_CENTS);
    expect(readAllEstimateItems).toHaveBeenCalledOnce();
  });

  it("waits for the authorized items, then checks the draft while the history is still loading", async () => {
    const lines = Promise.withResolvers<never>();
    const timeline = Promise.withResolvers<never>();
    vi.mocked(readAllEstimateItems).mockReturnValueOnce(lines.promise);
    vi.mocked(listEstimateProjectVersions).mockReturnValueOnce(timeline.promise);
    const response = page();
    try {
      await vi.waitFor(() => expect(readAllEstimateItems).toHaveBeenCalledOnce());
      expect(getEstimateSendBlockers).not.toHaveBeenCalled();
      lines.resolve([SENT_ENGINE_1_LINE] as never);
      await vi.waitFor(() => {
        expect(listEstimateProjectVersions).toHaveBeenCalledOnce();
        expect(getEstimateSendBlockers).toHaveBeenCalledWith(SENT_ESTIMATE_IDS.version, { page: true });
        expect(fetchAffaireHubPlansSummary).toHaveBeenCalledOnce();
      });
    } finally {
      lines.resolve([SENT_ENGINE_1_LINE] as never);
      timeline.resolve({ items: [], pagination: { total_count: 0 } } as never);
      await response;
    }
    expect(getEstimateSendBlockers).toHaveBeenCalledOnce();
  });

  it.each([
    ["engineer", "sent", ""],
    ["viewer", "draft", ""],
    ["director", "draft", ""],
    ["admin", "draft", "purpose"],
    ["engineer", "draft", "next-router-prefetch"],
    ["engineer", "draft", "sec-purpose"],
  ])("omits a speculative or ineligible check (%s %s %s)", async (role, status, header) => {
    if (header) vi.mocked(headers).mockResolvedValueOnce(new Headers({ [header]: "prefetch" }) as never);
    vi.mocked(getUserContext).mockResolvedValueOnce({
      tenantId: SENT_ESTIMATE_IDS.tenant, profile: { tenant_role: role },
    } as never);
    const response = await page(status);
    expect(findElement(response, EstimateDocument)).not.toBeNull();
    expect(getEstimateSendBlockers).not.toHaveBeenCalled();
  });
});
