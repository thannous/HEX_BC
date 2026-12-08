/**
 * PU imposé : chaque ligne d'une entrée v3 calculée seule, par le calcul de ligne du moteur (même PU, même brut, même
 * déboursé, même arrondi que la ligne d'une version), sans pied : ni remise, ni arrondi commercial, ni TVA, ni limite
 * des totaux. Sert aux lectures qui ne demandent que des valeurs de ligne (PU repris, contrôle d'envoi des PU imposés).
 * Une ligne dont les saisies sont illisibles ou dont une valeur déborde à elle seule donne null ; elle ne fait jamais
 * échouer les autres.
 */
import { EstimateV3Error } from "@/lib/estimates/engine-v3/errors";
import { type Bag, normalizeV3LineBag, normalizeV3Params } from "@/lib/estimates/engine-v3/input";
import { computeV3LineGross } from "@/lib/estimates/engine-v3/line";
import type { EstimateV3Input } from "@/lib/estimates/engine-v3/types";

export type EstimateV3LineAlone = {
  pu_ht_cents: number | null;
  computed_pu_ht_cents: number | null;
  gross_ht_cents: number;
  cost_ht_cents: number;
  pu_imposed: boolean;
};

export function computeEstimateV3LinesAlone(input: EstimateV3Input): Map<string, EstimateV3LineAlone | null> {
  const lines = new Map<string, EstimateV3LineAlone | null>();
  const items = input.items.filter((item) => item.item_type === "line");
  let params: ReturnType<typeof normalizeV3Params>;
  try {
    params = normalizeV3Params(input.params, "editor");
  } catch (error) {
    if (!(error instanceof EstimateV3Error)) throw error;
    for (const item of items) lines.set(item.id, null);
    return lines;
  }
  items.forEach((item, index) => {
    try {
      const gross = computeV3LineGross(normalizeV3LineBag(item as unknown as Bag, index, item.id.toLowerCase(), "editor"), params);
      lines.set(item.id, {
        pu_ht_cents: gross.pu === null ? null : Number(gross.pu),
        computed_pu_ht_cents: gross.computedPu === null ? null : Number(gross.computedPu),
        gross_ht_cents: Number(gross.gross),
        cost_ht_cents: Number(gross.cost),
        pu_imposed: gross.imposed,
      });
    } catch (error) {
      if (!(error instanceof EstimateV3Error)) throw error;
      lines.set(item.id, null);
    }
  });
  return lines;
}
