"use server";

import { z } from "zod";
import { getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { normalizeEstimateCurrency } from "@/lib/money";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { requireEstimateEngineVersion } from "../engine/capabilities";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "../read-all-items-server";
import { referenceProductId, validatedVolume } from "../reference-quantity";
import { getAuthenticatedContext, getEditorVersionAccessOrThrow, type AuthenticatedContext } from "../server-context";
import { comparisonFields, hydrateSuggestedCatalogueCandidates } from "../supplier-comparison-server";
import { readSupplierOfferConditions } from "../supplier-offer-conditions";
import { assertCanWriteEstimateWorkflows } from "../write-access";
import { readMeasurements } from "./measurements-server";
import { collectSupplies, type Item } from "./needs";
import type { PriceBook, Reference, Tariff } from "./prices";

async function priceBook({ supabase, tenantId }: AuthenticatedContext, items: Item[], currency: string): Promise<PriceBook> {
  const ids = [...new Set(items.flatMap(item => item.selected_supplier_price_id ?? []))];
  const products = [...new Set(items.flatMap(item => referenceProductId(item, 3) ?? []))];
  const [tariffs, articles, staleDays] = await Promise.all([
    selectInChunks(ids, chunk => supabase.from("supplier_pricebook").select(comparisonFields)
      .eq("tenant_id", tenantId).in("id", chunk)),
    selectInChunks(products, chunk => supabase.from("products")
      .select("id,unit,unit_price_cents,reference_price_validation_id,catalogue_status,reference_quantity")
      .eq("tenant_id", tenantId).eq("is_active", true).eq("catalogue_status", "validated").in("id", chunk)),
    getStalePriceDaysForTenant(tenantId, { supabase }),
  ]);
  if (articles.error || tariffs.error) throw new Error("Lecture des tarifs impossible.");
  const validationIds = articles.data.flatMap(a => a.reference_price_validation_id ?? []);
  const validations = await selectInChunks(validationIds, chunk => supabase.from("product_reference_price_validations")
    .select("id,product_id,validated_at,currency").eq("tenant_id", tenantId).in("id", chunk));
  if (validations.error) throw new Error("Lecture des références impossible.");
  const byId = new Map(validations.data.map(v => [v.id, v]));
  const references = new Map<string, Reference>();
  for (const article of articles.data) {
    const validation = article.reference_price_validation_id && byId.get(article.reference_price_validation_id);
    if (validation && validation.product_id === article.id) references.set(article.id, {
      unit: article.unit, cents: article.unit_price_cents, quantity: validatedVolume(article).reference_quantity ?? null,
      date: validation.validated_at.slice(0, 10), currency: validation.currency,
    });
  }
  const revisions = new Map(tariffs.data.map(t => [t.id, t.updated_at]));
  const [conditions, active, hydrated] = await Promise.all([
    readSupplierOfferConditions(supabase, tenantId, [...revisions.keys()], revisions),
    selectInChunks([...new Set(tariffs.data.map(t => t.product_id))], chunk => supabase.from("products").select("id")
      .eq("tenant_id", tenantId).eq("is_active", true).eq("catalogue_status", "validated").in("id", chunk)),
    hydrateSuggestedCatalogueCandidates({ supabase, tenantId, supplierPrices: tariffs.data, stalePriceDays: staleDays,
      query: "", filterByRelevance: false }),
  ]);
  if (active.error) throw new Error("État des articles indisponible.");
  const validated = new Set(active.data.map(p => p.id));
  const selected = new Map<string, Tariff>();
  for (const candidate of hydrated.candidates) {
    const condition = conditions.get(candidate.supplier_price_id);
    if (condition) selected.set(candidate.supplier_price_id, {
      ...condition, product: candidate.product_id, currency: candidate.currency ?? "EUR",
      is_active: condition.is_active && validated.has(candidate.product_id) && hydrated.activeSuppliers.has(candidate.supplier_id),
      adjusted: candidate.adjusted_purchase_unit_price_cents, supplier: candidate.supplier_name,
      date: candidate.updated_at?.slice(0, 10) ?? null,
    });
  }
  return { tariffs: selected, references, currency, staleDays, today: new Date().toISOString().slice(0, 10) };
}

// Only the version id comes from the browser. No project, user, price id or destination is accepted.
export async function readSupplyConsultation(versionId: string) {
  const context = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const { version, project } = await getEditorVersionAccessOrThrow(supabase, z.uuid().parse(versionId), context);
  if (project.is_archived || version.status !== "draft" || requireEstimateEngineVersion(version) !== 3)
    throw new Error("Brouillon V3 requis.");
  const items = await readAllEstimateItems({ supabase, tenantId, versionId, fresh: true });
  const currency = normalizeEstimateCurrency(version.currency ?? "EUR");
  if (!currency) throw new Error("Devise du devis inconnue.");
  const [book, takeoff] = await Promise.all([
    priceBook(context, items, currency),
    readMeasurements(context, project.id, versionId),
  ]);
  await assertEstimateVersionUnchanged({ supabase, version });
  return { scope: [tenantId, userId, versionId].join("/"), currency, today: book.today, note: takeoff.note,
    groups: collectSupplies(items, takeoff.measures, book) };
}

export async function consultationVersions(projectId: string) {
  const { supabase, tenantId, userId, tenantRole } = await getAuthenticatedContext();
  assertCanWriteEstimateWorkflows(tenantRole);
  const query = supabase.from("estimate_versions")
    .select("id, version_number, estimate_projects!inner(user_id,is_archived)")
    .eq("tenant_id", tenantId).eq("project_id", z.uuid().parse(projectId))
    .eq("estimate_projects.is_archived", false).eq("status", "draft").eq("calc_engine_version", 3)
    .order("version_number", { ascending: false });
  if (tenantRole !== "admin") query.eq("estimate_projects.user_id", userId);
  const { data, error } = await query;
  if (error) throw new Error("Lecture des versions impossible.");
  return data.map(v => ({ id: v.id, number: v.version_number }));
}
