import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import type { SupabaseClient } from "@supabase/supabase-js";
import { finalizeAssemblyCalculation } from "@/lib/estimates/assembly-calculation";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import {
  loadEstimateAssemblyItems,
  loadEstimateAssemblyMembers,
  loadEstimateAssemblyOrThrow,
  loadValidLaborRoleIdsForOwner,
} from "@/lib/estimates/estimate-assembly-helpers";
import {
  assertDraftLockOwnedByCurrentUser,
  assertDraftStatus,
  getAuthenticatedContext,
  getVersionAccessOrThrow,
  errorMessageContains,
} from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";
import { badRequest, conflict, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import type { Database, Json } from "@/types/database";
import type { KitPriceChoice } from "@/lib/estimates/kit-price-sources";
import { readInsertionReceipt, throwNamedV3EntryRefusal } from "./library-insertion";

type Supabase = SupabaseClient<Database>;

/** Parcourt l'arbre d'un ouvrage (sous-ouvrages inclus). */
async function collectEstimateAssemblyTreeIds(input: {
  supabase: Supabase;
  tenantId: string;
  rootAssemblyId: string;
}): Promise<string[]> {
  const visited = new Set<string>();
  const queue: string[] = [input.rootAssemblyId];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    const members = await loadEstimateAssemblyMembers({
      supabase: input.supabase,
      tenantId: input.tenantId,
      assemblyId: current,
    });

    for (const member of members) {
      const childId = (member as { child_assembly_id?: string | null })
        .child_assembly_id;
      if (childId && !visited.has(childId)) {
        queue.push(childId);
      }
    }
  }

  return Array.from(visited);
}

/**
 * Un composant de main-d'oeuvre SANS role porte son taux horaire dans
 * unit_cost_ht_cents (cf. refresh_estimate_assembly_rollup). Or une ligne de
 * devis ne sait calculer la MO que via labor_role_id -> taux horaire : sans
 * role, tout le cout de main-d'oeuvre serait silencieusement perdu a
 * l'insertion (ligne a 0 EUR alors que la bibliotheque annonce un montant).
 *
 * On refuse donc l'insertion, sous-ouvrages compris, plutot que de sous-chiffrer
 * le devis sans prevenir.
 */
async function assertAssemblyLaborRolesResolved(input: {
  supabase: Supabase;
  tenantId: string;
  rootAssemblyId: string;
  projectUserId: string;
}) {
  const assemblyIds = await collectEstimateAssemblyTreeIds(input);

  const { data, error } = await readAllRowsInChunks(assemblyIds, (pageIds) => input.supabase
    .from("estimate_assembly_items")
    .select("id, title, cost_type, h_mo, labor_role_id", { count: "exact" })
    .eq("tenant_id", input.tenantId)
    .in("assembly_id", pageIds));

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de vérifier la main-d'œuvre de l'ouvrage."
    );
  }

  const laborItems = (data ?? []) as Array<{ id: string; title: string | null; cost_type: string; h_mo: number | null; labor_role_id: string | null }>;
  const validRoles = await loadValidLaborRoleIdsForOwner({
    supabase: input.supabase, tenantId: input.tenantId, ownerUserId: input.projectUserId,
    laborRoleIds: laborItems.flatMap((item) => item.labor_role_id ? [item.labor_role_id] : []),
  });
  const offending = laborItems.filter((item) => item.labor_role_id
    ? !validRoles.has(item.labor_role_id)
    : item.cost_type === "labor" || (item.h_mo ?? 0) > 0);
  if (offending.length === 0) return;

  throw badRequest(
    "Associez les composants de main-d'œuvre à un rôle du propriétaire du devis avant insertion. Leur taux et leurs heures doivent être conservés.",
    {
      items: offending.map((item) => ({
        id: item.id,
        title: item.title ?? "Composant sans titre",
      })),
    },
    "ESTIMATE_ASSEMBLY_LABOR_ROLE_REQUIRED"
  );
}

/** Kits lot B: a tariff chosen at insertion is no longer one the line may take (checked by the database). */
export const KIT_PRICE_CHOICE_INVALID_MESSAGE =
  "Un tarif choisi n'est plus valable pour sa ligne. Rechargez les prix des articles et recommencez.";

export async function insertAssemblyIntoVersion(input: {
  assemblyId: string;
  versionId: string;
  afterItemId?: string | null;
  priceChoices?: KitPriceChoice[];
}) {
  const context = await getAuthenticatedContext();
  const { supabase, tenantId, userId } = context;
  assertCanWriteEstimateWorkflows(context.tenantRole);
  const { version, project } = await getVersionAccessOrThrow(
    supabase,
    input.versionId,
    context
  );

  assertDraftStatus(version.status);
  const draftLock = await assertDraftLockOwnedByCurrentUser({
    supabase,
    tenantId,
    versionId: input.versionId,
    userId,
  });
  if (!draftLock.session_id) throw conflict("Un verrou actif de cette page est requis pour insérer un ouvrage.", undefined, "LOCK_REQUIRED");

  const assembly = await loadEstimateAssemblyOrThrow({
    supabase,
    tenantId,
    assemblyId: input.assemblyId,
  });
  if (assembly.review_state === "draft" || assembly.review_state === "review") {
    throw conflict("Validez cet ouvrage et ses sous-kits dans la bibliothèque avant de les utiliser en devis.");
  }
  const assemblyItems = await loadEstimateAssemblyItems({
    supabase,
    tenantId,
    assemblyId: assembly.id,
  });
  const assemblyMembers = await loadEstimateAssemblyMembers({
    supabase,
    tenantId,
    assemblyId: assembly.id,
  });

  if (assemblyItems.length === 0 && assemblyMembers.length === 0) {
    throw badRequest("Cet ouvrage ne contient aucun contenu.");
  }

  await assertAssemblyLaborRolesResolved({
    supabase,
    tenantId,
    rootAssemblyId: assembly.id,
    projectUserId: project.user_id,
  });


  const { data, error } = await supabase.rpc(
    "insert_estimate_assembly_with_receipt",
    {
      p_version_id: input.versionId,
      p_assembly_id: input.assemblyId,
      p_after_item_id: input.afterItemId ?? null,
      p_price_choices: (input.priceChoices ?? []) as unknown as Json,
    }
  );

  if (error) {
    if (errorMessageContains(error, "ASSEMBLY_NOT_VALIDATED")) {
      throw conflict("Cet ouvrage ou un sous-kit doit être contrôlé à nouveau avant insertion.");
    }
    if (errorMessageContains(error, "KIT_PRICE_CHOICE_INVALID")) {
      throw badRequest(KIT_PRICE_CHOICE_INVALID_MESSAGE, error, "KIT_PRICE_CHOICE_INVALID");
    }
    if (errorMessageContains(error, "estimate assembly not found")) {
      throw notFound(
        "Ouvrage introuvable.",
        error,
        "ESTIMATE_ASSEMBLY_NOT_FOUND"
      );
    }
    if (errorMessageContains(error, "estimate version not found")) {
      throw notFound("Version de chiffrage introuvable.", error);
    }
    if (errorMessageContains(error, "after_item_id invalide")) {
      throw badRequest("afterItemId invalide.", error);
    }
    throwNamedV3EntryRefusal(error);
    throw mapSupabaseError(error, "Impossible d'insérer l'ouvrage.");
  }

  const insertedItems = readInsertionReceipt(data);
  const insertedItemIds = insertedItems.map((item) => item.id);

  if (insertedItemIds.length === 0) {
    throw internalError(
      "Impossible d'insérer l'ouvrage.",
      { data },
      "ESTIMATE_ASSEMBLY_INSERT_FAILED"
    );
  }

  // Lot 2, 2.8 (M6): a v3 receives the v3 engine amounts in the insertion transaction itself.
  if (resolveEstimateEngineVersion(version) === 3) {
    const { data: inserted, error: insertedError } = await supabase
      .from("estimate_versions")
      .select("id, updated_at, total_ht_cents, total_tax_cents, total_ttc_cents")
      .eq("tenant_id", tenantId)
      .eq("id", input.versionId)
      .single();
    if (insertedError || !inserted) {
      throw mapSupabaseError(insertedError, "Impossible de relire le devis après l'insertion de l'ouvrage.");
    }
    return {
      items: insertedItems,
      version: { id: inserted.id, updated_at: inserted.updated_at },
      totals: {
        total_ht_cents: inserted.total_ht_cents,
        total_tax_cents: inserted.total_tax_cents,
        total_ttc_cents: inserted.total_ttc_cents,
      },
    };
  }

  return finalizeAssemblyCalculation({
    supabase,
    tenantId,
    projectUserId: project.user_id,
    versionId: input.versionId,
    draftLockSessionId: draftLock.session_id,
    insertedItemIds,
  });
}
