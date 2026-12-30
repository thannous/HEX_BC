import { afterEach, expect, it, vi } from "vitest";
import CounterStudyPage from "./page";

const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  guard: vi.fn(),
  context: vi.fn(),
  access: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
  redirect: () => {
    throw new Error("redirect");
  },
}));
vi.mock("@/lib/estimates/server-context", () => ({ getAuthenticatedContext: mocks.context }));
vi.mock("@/lib/estimates/request-version-access", () => ({ readEditorVersionAccess: mocks.access }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: mocks.read,
  assertEstimateVersionUnchanged: mocks.guard,
}));
afterEach(() => vi.resetAllMocks());

const page = () => CounterStudyPage({ params: Promise.resolve({ versionId: "v1" }) });
const scope = { tenantId: "t1", supabase: {}, tenantRole: "engineer" };
const project = { name: "Dossier fictif" };
const version = {
  id: "v1",
  content_revision: 7,
  status: "draft",
  currency: "EUR",
  total_ht_cents: 2600,
  calc_engine_version: 3,
};
it("denies readers and non-owners before fetching lines", async () => {
  mocks.context.mockResolvedValueOnce({ ...scope, tenantRole: "director" }).mockResolvedValueOnce(scope);
  mocks.access.mockRejectedValue(new Error("not allowed"));
  await expect(page()).rejects.toThrow("404");
  expect(mocks.access).not.toHaveBeenCalled();
  await expect(page()).rejects.toThrow("404");
  expect(mocks.read).not.toHaveBeenCalled();
});
it.each([{ status: "sent" }, { calc_engine_version: 1 }])(
  "skips drafts without stored V3 amounts and issued versions",
  async (override) => {
    mocks.context.mockResolvedValue(scope);
    mocks.access.mockResolvedValue({ version: { ...version, ...override }, project });
    await expect(page()).rejects.toThrow("redirect");
    expect(mocks.read).not.toHaveBeenCalled();
  },
);
it("sends a single revision with no private supplier fields", async () => {
  mocks.context.mockResolvedValue(scope);
  mocks.access.mockResolvedValue({ project, version });
  mocks.read.mockResolvedValue([{ id: "item", title: "Poste", selected_supplier_price_id: "private" }]);
  const result = await page();
  expect(mocks.read).toHaveBeenCalledWith({
    supabase: scope.supabase,
    tenantId: "t1",
    versionId: "v1",
    revision: version,
  });
  expect(mocks.guard).toHaveBeenCalledWith({ supabase: scope.supabase, version });
  expect(result.props.estimate).toMatchObject({ total: 2600, revision: 7 });
  expect(result.props.estimate.items[0]).not.toHaveProperty("selected_supplier_price_id");
  mocks.guard.mockRejectedValue(new Error("conflict"));
  await expect(page()).rejects.toThrow("conflict");
});
