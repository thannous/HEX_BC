import { beforeEach, describe, expect, it, vi } from "vitest";

import { prepareCompanyTerms } from "./actions";

const { auth, render } = vi.hoisted(() => ({ auth: vi.fn(), render: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/estimates/offer-company-server", () => ({ loadOfferCompany: vi.fn().mockResolvedValue({ name: "Atelier" }) }));
vi.mock("@/components/estimate-document/CommercialEstimateDocument", () => ({
  renderTermsPreview: render, EstimateSheetOverflow: class extends Error {},
}));

const tenantId = "a9370000-0000-4000-8000-000000000101";
const input = { tenantId, body: "1. ESSAIS - Article fictif.", confirmed: true, action: "activate", revision: null };
const active = { id: "terms", title: "Conditions générales de vente", version: 3, body: "Clause initiale.",
  is_active: true, updated_at: "2026-01-01T12:00:00Z", legal_reviewed_at: "2026-01-01T12:00:00Z", policy: "required" };

function setup(admin = true, current: typeof active | null = null, slug = "hydro-express") {
  const terms = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(),
    insert: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockResolvedValueOnce({ data: current })
      .mockResolvedValue({ data: { ...active, body: input.body } }),
  };
  const tenant = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data: { slug } }) };
  const from = vi.fn((name: string) => name === "tenants" ? tenant : terms);
  auth.mockResolvedValue({ tenantId, isTenantAdmin: admin, userId: "actor", supabase: { from } });
  return { terms, tenant, from };
}

describe("CGV de l'entreprise", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    render.mockResolvedValue(Buffer.from("pdf"));
  });

  it("rejects a different tenant, a non-admin or an unconfirmed text before reading", async () => {
    const { from } = setup();
    await expect(prepareCompanyTerms({ ...input, tenantId: crypto.randomUUID() })).resolves.toHaveProperty("error");
    await expect(prepareCompanyTerms({ ...input, confirmed: false })).resolves.toHaveProperty("error");
    await expect(prepareCompanyTerms({ ...input, version: 8 })).resolves.toHaveProperty("error");
    expect(from).not.toHaveBeenCalled();
    const member = setup(false);
    await expect(prepareCompanyTerms(input)).resolves.toHaveProperty("error");
    expect(member.from).not.toHaveBeenCalled();
  });

  it("only previews the active version to a reader and never writes it", async () => {
    const { terms } = setup(false, active);
    const preview = { ...input, action: "preview", revision: active.updated_at, body: active.body };
    expect(await prepareCompanyTerms(preview)).toHaveProperty("pdf");
    expect(terms.eq).toHaveBeenCalledWith("tenant_id", tenantId);
    expect(terms.eq).toHaveBeenCalledWith("is_active", true);
    expect(terms.update).not.toHaveBeenCalled();
    setup(false, active);
    expect(await prepareCompanyTerms({ ...preview, body: "changed" })).toHaveProperty("error");
    expect(render).toHaveBeenCalledTimes(1);
  });

  it.each([["hydro-express", "required"], ["autre", "optional"]])("inserts only a confirmed first version for %s", async (slug, policy) => {
    const { terms, tenant } = setup(true, null, slug);
    expect(await prepareCompanyTerms(input)).toHaveProperty("saved");
    expect(tenant.eq).toHaveBeenCalledWith("id", tenantId);
    expect(terms.insert).toHaveBeenCalledWith(expect.objectContaining({
      tenant_id: tenantId, legal_reviewed_by: "actor", legal_reviewed_at: expect.any(String),
      version: 1, body: input.body, policy, is_active: true,
    }));
  });

  it("rejects an unsupported symbol for standard templates before activation", async () => {
    const { terms } = setup(true, null, "autre");
    expect((await prepareCompanyTerms({ ...input, body: "L\u02bcheure de visite." })).error).toContain("caractère");
    expect(render).not.toHaveBeenCalled();
    expect(terms.insert).not.toHaveBeenCalled();
  });

  it("checks the exact revision again on update and reports a concurrent write", async () => {
    const { terms } = setup(true, active);
    terms.maybeSingle.mockResolvedValue({ data: null });
    expect((await prepareCompanyTerms({ ...input, revision: active.updated_at })).error).toContain("changé");
    expect(terms.update).toHaveBeenCalledWith(expect.objectContaining({ version: 4, policy: "required" }));
    for (const [key, value] of Object.entries({ id: active.id, version: 3, updated_at: active.updated_at, tenant_id: tenantId })) {
      expect(terms.eq).toHaveBeenCalledWith(key, value);
    }
  });

  it("handles conflicting first saves and never overwrites stale or oversized text", async () => {
    const creating = setup();
    creating.terms.maybeSingle.mockResolvedValue({ error: { code: "23505" } });
    expect((await prepareCompanyTerms(input)).error).toContain("changé");
    expect(creating.terms.update).not.toHaveBeenCalled();
    const stale = setup(true, active);
    expect((await prepareCompanyTerms(input)).error).toContain("changé");
    expect(stale.terms.update).not.toHaveBeenCalled();
    const { EstimateSheetOverflow } = await import("@/components/estimate-document/CommercialEstimateDocument");
    const large = setup();
    render.mockRejectedValueOnce(new EstimateSheetOverflow("terms"));
    expect((await prepareCompanyTerms(input)).error).toContain("A4");
    expect(large.terms.insert).not.toHaveBeenCalled();
  });
});
