import "server-only";

import { computeEstimateV3LinesAlone } from "@/lib/estimates/engine-v3";
import { planReusedPriceInputs, soldPuToImpose, type PriceReuseRole } from "@/lib/estimates/price-reuse-plan";
import { buildEstimateV3Input } from "@/lib/estimates/v3-persistence";
import { resolveEstimateV3LineContext } from "@/lib/estimates/version-totals";
import type { getAuthenticatedContext, getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import type { Database } from "@/types/database";

// Reprise des prix, même client, même prix (décision du 08/12/2026) : le PU que les saisies d'un article de référence
// donnent dans ce devis (ses coefficients de vente, les taux horaires de son propriétaire), pour décider s'il faut
// imposer le PU vendu. Lecture seule : rien n'est écrit.

type ItemRow = Database["public"]["Tables"]["estimate_items"]["Row"];
type Context = Awaited<ReturnType<typeof getAuthenticatedContext>>;
type Access = Awaited<ReturnType<typeof getVersionAccessOrThrow>>;

/**
 * PU calculé des saisies reprises de chaque article dans ce devis ; absent si un rôle manque. Chaque article est calculé
 * seul, par le calcul de ligne du moteur 3 (même PU, même arrondi que la ligne écrite), sans pied ni limite de totaux :
 * une comparaison de mille articles ne déborde pas d'un total qui n'existe pas. Un PU qui déborde à lui seul (ou des
 * saisies illisibles) donne null : rien n'est imposé pour cet article, et ni la comparaison ni la reprise n'échouent.
 */
export async function computeReusedPus(input: {
  context: Context;
  target: Access;
  references: readonly ItemRow[];
  targetRoles: readonly PriceReuseRole[];
  referenceRoles: readonly PriceReuseRole[];
}): Promise<Map<string, number | null>> {
  const referenceById = new Map(input.references.map((item) => [item.id, item]));
  const reused = planReusedPriceInputs({
    references: input.references, targetRoles: input.targetRoles, referenceRoles: input.referenceRoles,
  });
  if (reused.length === 0) return new Map();
  const version = input.target.version;
  // Le PU ne dépend pas de la quantité : Q 0, ni brut ni déboursé ne peuvent déborder avant lui.
  const lineItems = reused.map(({ referenceId, data }) => ({
    ...referenceById.get(referenceId)!, ...data, parent_id: null, quantity: 0, fo_provision: 1, tax_rate_bp: version.tax_rate_bp,
  }));
  // Le PU ne dépend ni de la remise ni de l'arrondi du pied : la version est lue sans eux.
  const config = {
    ...version, margin_multiplier: 1, margin_mode: "fixed" as const, discount_bp: 0, discount_amount_cents: null,
    discount_mode: "simple" as const, discount_steps: [], global_coefficient: 1, rounding_mode: "none" as const,
    rounding_step_cents: 1, contractor_role: "principal",
  };
  const { laborRatesById, laborSplitEnabled } = await resolveEstimateV3LineContext({
    supabase: input.context.supabase, tenantId: input.context.tenantId, projectUserId: input.target.project.user_id,
    version: config, lineItems,
  });
  const lines = computeEstimateV3LinesAlone(
    buildEstimateV3Input({ version: config, lines: lineItems, laborRatesById, laborSplitEnabled })
  );
  return new Map([...lines].map(([id, line]) => [id, line?.computed_pu_ht_cents ?? null]));
}

/** PU imposé de chaque article repris (`soldPuToImpose`), pour l'écriture. */
export function imposedPuByReference(
  references: readonly ItemRow[],
  reusedPus: ReadonlyMap<string, number | null>,
  reuseSoldPu: boolean
): Map<string, number | null> {
  return new Map(references.map((reference) => [
    reference.id, soldPuToImpose(reference, reusedPus.get(reference.id) ?? null, reuseSoldPu),
  ]));
}
