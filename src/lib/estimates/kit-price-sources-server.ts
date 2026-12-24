import {
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  errorMessageContains,
} from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { readArticleFoTypes } from "@/lib/estimates/article-family-server";
import { parseEstimateLinePriceSources, parseKitPriceOptions } from "@/lib/estimates/kit-price-sources";
import { readSelectedReferencePrices } from "./reference-quantity-server";

/**
 * Kits lot B: the insertion form of one or several kits: their article lines (with those of nested kits), each with its
 * article's reference price and the tariffs valid today that the line may take (public.estimate_assembly_price_options,
 * active company only).
 */
export async function getAssemblyPriceOptions(input: { versionId: string; assemblyIds: string[] }) {
  const context = await getAuthenticatedContext();
  const { supabase } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  await getVersionAccessOrThrow(supabase, input.versionId, context);

  const { data, error } = await supabase.rpc("estimate_assembly_price_options", {
    p_version_id: input.versionId,
    p_assembly_ids: [...new Set(input.assemblyIds)],
  });
  if (error) {
    if (errorMessageContains(error, "estimate assembly not found")) {
      throw notFound("Ouvrage introuvable.", error, "ESTIMATE_ASSEMBLY_NOT_FOUND");
    }
    if (errorMessageContains(error, "estimate version not found")) {
      throw notFound("Version de chiffrage introuvable.", error);
    }
    throw mapSupabaseError(error, "Impossible de charger les prix des articles des ouvrages.");
  }
  try {
    return parseKitPriceOptions(data);
  } catch (parseError) {
    throw internalError("Prix des articles illisibles.", parseError, "KIT_PRICE_OPTIONS_UNREADABLE");
  }
}

/**
 * Kits lot C: the price sources of an article line inserted from a kit (reference price, tariffs valid today, state of
 * the tariff it holds), with the FO family of its article. The line must be in this version, of the active company.
 */
export async function getEstimateLinePriceSources(input: { versionId: string; itemId: string }) {
  const context = await getAuthenticatedContext();
  const { supabase } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  await getVersionAccessOrThrow(supabase, input.versionId, context);

  const { data, error } = await supabase.rpc("estimate_line_price_sources", { p_item_id: input.itemId });
  if (error) {
    if (errorMessageContains(error, "estimate line not found")) {
      throw notFound("Ligne introuvable.", error);
    }
    if (errorMessageContains(error, "ESTIMATE_LINE_PRICE_SOURCES_INVALID")) {
      throw badRequest("Cette ligne ne vient pas d'un ouvrage avec article.", error, "ESTIMATE_LINE_PRICE_SOURCES_INVALID");
    }
    throw mapSupabaseError(error, "Impossible de charger les sources de prix de la ligne.");
  }
  let sources;
  try {
    sources = parseEstimateLinePriceSources(data);
  } catch (parseError) {
    throw internalError("Sources de prix illisibles.", parseError, "ESTIMATE_LINE_PRICE_SOURCES_UNREADABLE");
  }
  if (sources.version_id !== input.versionId) throw notFound("Ligne introuvable.");
  const [prices, article] = await Promise.all([
    readSelectedReferencePrices(supabase, context.tenantId, [sources.product_id]),
    supabase.from("products").select("supply_type_id, product_type").eq("tenant_id", context.tenantId).eq("id", sources.product_id).maybeSingle(),
  ]);
  if (article.error) throw mapSupabaseError(article.error, "Impossible de charger l’article de la ligne.");
  const familyOf = await readArticleFoTypes(supabase, context.tenantId, article.data ? [article.data] : []);
  sources = { ...sources, article_supply_type_id: article.data ? familyOf(article.data) : null };
  const reference = prices.get(sources.product_id);
  return reference && reference.unit_price_cents === sources.reference_price_cents
    ? { ...sources, reference_price: reference } : sources;
}
