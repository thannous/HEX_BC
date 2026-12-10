import { badRequest, mapSupabaseError } from "@/lib/http/api-response";
import { readFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import type { UpdateEstimateItemInput } from "@/lib/estimates/schemas";
import { getFeatureFlagValueForTenant } from "@/lib/feature-flags";
import {
  ESTIMATE_ITEM_AID_REGEX_FEATURE_FLAG_KEY,
  parseEstimateItemAidRegexPattern,
} from "@/lib/estimates/schemas";
import { canAccessOwnerResource, type AuthenticatedContext } from "@/lib/estimates/server-context";
import type { Supabase } from "@/lib/estimates/item-write-types";

export async function resolveEstimateItemAidRegex(input: {
  tenantId: string;
  supabase: Supabase;
}) {
  const configuredPattern = await getFeatureFlagValueForTenant(
    input.tenantId,
    ESTIMATE_ITEM_AID_REGEX_FEATURE_FLAG_KEY,
    { supabase: input.supabase }
  );

  return parseEstimateItemAidRegexPattern(configuredPattern);
}

/**
 * The token of the version after a write, with its content revision read from the same row: an editor that
 * receives no revision reads the whole estimate again to learn it.
 */
export async function fetchEstimateVersionToken(input: {
  supabase: Supabase;
  tenantId: string;
  versionId: string;
}) {
  const { data, error } = await input.supabase
    .from("estimate_versions")
    .select("id, updated_at, content_revision")
    .eq("id", input.versionId)
    .eq("tenant_id", input.tenantId)
    .single();

  if (error || !data) {
    if (error) {
      throw mapSupabaseError(
        error,
        "Impossible de récupérer le jeton de version."
      );
    }

    throw badRequest("Impossible de récupérer le jeton de version.");
  }

  return data;
}

export async function getNextItemPosition(
  supabase: Supabase,
  versionId: string,
  parentId: string | null
) {
  let query = supabase
    .from("estimate_items")
    .select("position")
    .eq("version_id", versionId)
    .order("position", { ascending: false })
    .limit(1);

  query = parentId === null ? query.is("parent_id", null) : query.eq("parent_id", parentId);

  const { data, error } = await query;

  if (error) {
    throw mapSupabaseError(error, "Impossible de déterminer la prochaine position.");
  }

  return (data?.[0]?.position ?? 0) + 1;
}

export async function ensureSupplyTypeIsValid(
  supabase: Supabase,
  supplyTypeId: string | null,
  context: Pick<AuthenticatedContext, "tenantId">
) {
  if (supplyTypeId === null) return;

  const { data, error } = await supabase
    .from("supply_types")
    .select("id, tenant_id")
    .eq("id", supplyTypeId)
    .eq("tenant_id", context.tenantId)
    .single();

  if (error || !data) {
    throw badRequest("supply_type_id invalide.");
  }
}

export async function ensureSupplierPriceIsValid(
  supabase: Supabase,
  supplierPriceId: string | null,
  context: Pick<AuthenticatedContext, "tenantId">
) {
  if (supplierPriceId === null) return;

  const { data, error } = await supabase
    .from("supplier_pricebook")
    .select("id, tenant_id")
    .eq("id", supplierPriceId)
    .eq("tenant_id", context.tenantId)
    .single();

  if (error || !data) {
    throw badRequest("selected_supplier_price_id invalide.");
  }
}

export function selectedKitLineTariff(
  current: { source_provider: string | null; selected_supplier_price_id: string | null; fo_price_origin: unknown },
  patch: Pick<UpdateEstimateItemInput, "selected_supplier_price_id" | "fo_price_origin">
) {
  if (current.source_provider !== "assembly_library") return null;
  if (patch.selected_supplier_price_id !== undefined) return patch.selected_supplier_price_id?.toLowerCase() ?? null;
  // A sparse v3 write may carry only the fresh selection token when the tariff id is unchanged.
  if (patch.fo_price_origin?.kind === "supplier" &&
      patch.fo_price_origin.selection_id !== readFoPriceOrigin(current.fo_price_origin)?.selection_id) {
    return current.selected_supplier_price_id;
  }
  return null;
}

export async function resolveKitLineTariffPrice(input: {
  supabase: Supabase;
  tenantId: string;
  supplierPriceId: string;
  productId: string | null;
  lineUnit: string | null;
  currency: string | null;
}) {
  if (input.productId) {
    const { data, error } = await input.supabase.rpc("kit_line_valid_tariffs", {
      p_tenant_id: input.tenantId,
      p_product_id: input.productId,
      p_line_unit: input.lineUnit ?? "",
      p_currency: input.currency ?? "EUR",
      p_on: new Date().toISOString().slice(0, 10),
    }).eq("supplier_price_id", input.supplierPriceId).maybeSingle();
    if (error) throw mapSupabaseError(error, "Impossible de vérifier le tarif fournisseur de la ligne.");
    if (data) return data.line_price_cents;
  }
  throw badRequest("Ce tarif fournisseur n’est plus valable pour cette ligne.", undefined, "ESTIMATE_KIT_LINE_TARIFF_INVALID");
}

export async function ensureProductIsValid(
  supabase: Supabase,
  productId: string | null,
  context: Pick<AuthenticatedContext, "tenantId">
) {
  if (productId === null) return;

  const { data, error } = await supabase
    .from("products")
    .select("id, tenant_id")
    .eq("id", productId)
    .eq("tenant_id", context.tenantId)
    .single();

  if (error || !data) {
    throw badRequest("product_id invalide.");
  }
}

export async function resolveLaborRateCents(
  supabase: Supabase,
  laborRoleId: string | null,
  context: Pick<AuthenticatedContext, "tenantId" | "tenantRole" | "userId">,
  ownerUserId: string = context.userId
) {
  if (laborRoleId === null) return 0;
  if (
    !canAccessOwnerResource({
      context,
      resourceUserId: ownerUserId,
    })
  ) {
    throw badRequest("labor_role_id invalide.");
  }

  const { data, error } = await supabase
    .from("labor_roles")
    .select("id, tenant_id, user_id, hourly_rate_cents")
    .eq("id", laborRoleId)
    .eq("tenant_id", context.tenantId)
    .eq("user_id", ownerUserId)
    .single();

  if (
    error ||
    !data ||
    !canAccessOwnerResource({
      context,
      resourceUserId: data.user_id,
    })
  ) {
    throw badRequest("labor_role_id invalide.");
  }

  return data.hourly_rate_cents;
}
