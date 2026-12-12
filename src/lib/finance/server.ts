import "server-only";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { notFound } from "next/navigation";

import {
  getAuthenticatedTenantContext,
  getFreshAuthenticatedTenantContext,
  type AuthenticatedTenantContext,
} from "@/lib/auth/tenant-context";
import { readFreshV3CostSubtotalCents } from "@/lib/estimates/effective-margin";
import { readAllRows } from "@/lib/supabase/read-all";
import { documentNumbersSchema, emptyPlan, planSchema, type ProjectSource } from "./plan";

function checkRole(context: AuthenticatedTenantContext) {
  if (context.tenantRole !== "director" && context.tenantRole !== "admin") notFound();
}

// Only projections visible through the caller's own RLS. A purchase order
// is an engagement, never an expense or an assumed bank withdrawal.
async function readSources({ supabase, tenantId }: AuthenticatedTenantContext) {
  const [projects, estimates, external, orders] = await Promise.all([
    readAllRows(() =>
      supabase
        .from("estimate_projects")
        .select("id,name,reference", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("is_archived", false),
    ),
    readAllRows(() =>
      supabase
        .from("estimate_versions")
        .select(
          "id,project_id,version_number,currency,total_ht_cents,calc_engine_version,calc_snapshot_content_revision,content_revision,snapshot_engine:calc_snapshot_context->engine,snapshot_cost:calc_snapshot_context->cost_subtotal_cents",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("status", "accepted"),
    ),
    readAllRows(() =>
      supabase
        .from("affaire_accepted_quotes")
        .select("id,project_id,currency,total_ht_cents", { count: "exact" })
        .eq("tenant_id", tenantId),
    ),
    readAllRows(() =>
      supabase
        .from("purchase_orders")
        .select("id,project_id,total_ht_cents", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("currency", "EUR")
        .in("status", ["confirmed", "received"])
        .not("project_id", "is", null),
    ),
  ]);
  if (!projects.data || !estimates.data || !external.data || !orders.data) throw new Error("Sources incomplètes.");
  const accepted = new Map<string, (typeof estimates.data)[number]>();
  for (const row of estimates.data) {
    if ((accepted.get(row.project_id)?.version_number ?? -1) < row.version_number)
      accepted.set(row.project_id, row);
  }
  const quotes = new Map<string, (typeof external.data)[number] | null>();
  for (const row of external.data) quotes.set(row.project_id, quotes.has(row.project_id) ? null : row);
  const purchases = new Map<string, { count: number; total: number }>();
  for (const o of orders.data) {
    if (!o.project_id) continue;
    const prev = purchases.get(o.project_id) ?? { count: 0, total: 0 };
    purchases.set(o.project_id, { count: prev.count + 1, total: prev.total + o.total_ht_cents });
  }

  return projects.data
    .map((p): ProjectSource => {
      const version = accepted.get(p.id);
      const quote = quotes.get(p.id);
      const ref = version ?? quote;
      const purchase = purchases.get(p.id);
      const origin = version
        ? "Devis accepté V" + version.version_number
        : quote
          ? "Devis repris"
          : quote === null
            ? "Plusieurs devis repris"
            : "Sans devis accepté";
      const engine = resolveEstimateEngineVersionForDisplay(version);
      const sales = ref?.currency === "EUR" ? ref.total_ht_cents : null;
      return {
        id: p.id,
        name: [p.name, p.reference].filter(Boolean).join(" · "),
        sales,
        origin: ref && sales === null ? origin + " · hors EUR" : origin,
        cost:
          sales !== null && version && engine && usesSaleCoefficients(engine)
            ? readFreshV3CostSubtotalCents({
                ...version,
                calc_snapshot_context: {
                  engine: version.snapshot_engine,
                  cost_subtotal_cents: version.snapshot_cost,
                },
              })
            : null,
        orders: purchase?.total ?? null,
        orderCount: purchase?.count ?? 0,
      };
    })
    .sort((a, b) => Number(b.sales !== null) - Number(a.sales !== null) || a.name.localeCompare(b.name, "fr"));
}

export async function financeData() {
  const context = await getAuthenticatedTenantContext();
  checkRole(context);
  const { tenantId, supabase } = context;
  const [sources, { data, error }, naming] = await Promise.all([
    readSources(context).catch(() => null),
    supabase.from("finance_plans").select("*").eq("tenant_id", tenantId).maybeSingle(),
    supabase.rpc("document_naming_enabled"),
  ]);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Paris" }).format(new Date());
  const parsed = planSchema.safeParse(data ? data.plan : emptyPlan(today));
  return {
    tenantId,
    name: context.tenantName,
    today,
    sources,
    numbering: naming.data === true && (!data || "document_numbers" in data),
    numbers: documentNumbersSchema.parse(data?.document_numbers ?? {}),
    initial: !error && parsed.success ? parsed.data : null,
    revision: data?.revision ?? null,
    updated: data?.updated_at ?? null,
  };
}

export type FinanceData = Awaited<ReturnType<typeof financeData>>;

export async function writeFinancePlan(tenantId: string, revision: string | null, input: unknown) {
  const context = await getFreshAuthenticatedTenantContext();
  checkRole(context);
  if (context.tenantId !== tenantId) return { error: "Société différente. Rechargez la page." };
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) return { error: "Vérifiez les données saisies et les références en double." };
  const plan = parsed.data;
  if (new TextEncoder().encode(JSON.stringify(plan)).length > 620000) {
    return { error: "La feuille est trop volumineuse. Réduisez le nombre de lignes." };
  }
  const { data, error } = await createServiceRoleClient()
    .rpc("save_finance_plan", {
      p_tenant: context.tenantId,
      p_actor: context.userId,
      p_plan: plan,
      ...(revision === null ? {} : { p_expected: revision }),
    })
    .maybeSingle();
  if (error?.message === "FINANCE_PROJECT_INVALID")
    return { error: "Affaire indisponible ou rattachement modifié. Rechargez la page." };
  if (error?.message === "FINANCE_DOCUMENT_FROZEN")
    return { error: "Le numéro est déjà attribué. Conservez la facture et son rattachement." };
  if (error?.code === "23514" && error.message.includes("document_counters"))
    return { error: "Série annuelle épuisée. Consultez la nomenclature." };
  if (error) return { error: "Enregistrement impossible. Réessayez." };
  if (!data)
    return { error: "Une autre version existe. Rechargez la page avant de reprendre cette modification." };
  const { data: record, error: readError } = await context.supabase
    .from("finance_plans")
    .select("document_numbers")
    .eq("tenant_id", tenantId)
    .eq("revision", data.saved_revision)
    .maybeSingle();
  // During a rolling upgrade the original worksheet may still lack its number index.
  const result = documentNumbersSchema.safeParse(readError?.code === "42703" ? {} : record?.document_numbers);
  return { revision: data.saved_revision, updated: data.saved_at, numbers: result.success ? result.data : null };
}
