import { ESTIMATE_QUALITY_FLAG_KEYS, ESTIMATE_QUALITY_FLAG_META } from "@/lib/estimate-quality";
import type { Database } from "@/types/database";

export const GATING_BLOCKING_FLAGS_KEY = "ESTIMATE_GATING_BLOCKING_FLAGS";
export const GATING_WARNING_FLAGS_KEY = "ESTIMATE_GATING_WARNING_FLAGS";

export const ESTIMATE_GATING_FLAG_KEYS = [
  ...ESTIMATE_QUALITY_FLAG_KEYS,
  "margin_not_configured",
  "total_exceeds_budget",
  "no_pdf_generated",
  "rule_violation",
  "critical_missing_pieces",
  "critical_open_questions",
  "client_missing_documents_required",
  "client_clarification_required",
  "missing_pieces_pending",
  "open_questions_pending",
  "version_zero_review_pending",
  "not_priced_unclassified",
  "priced_line_without_amount",
  "priced_line_placeholder_amount",
  "excluded_without_reason",
  "offer_reserve_declared",
  "offer_limits_required",
  "provisional_quantity_mention_missing",
  "takeoff_hypothesis_without_mention",
  "provisional_quantity_mention_stale",
  "offer_choice_unreadable",
  "exclusion_recall_missing",
  "designation_repeats_unit",
] as const;

/**
 * TI-682 (D25): flags no tenant setting can downgrade and no administrator can force. A « Non chiffrée » line is a
 * line still to classify: it is priced, or given the status the client reads (« Inclus », « Pour mémoire », « Hors
 * lot », « Sans objet »). Lot C (D11): a line so classified after « Non chiffrée » says why, internally. Lot C, PR 4
 * (D10, D28): a line reserved in writing leaves unpriced only if the offer's limits text says something. PR 5: a priced
 * line declared with a provisional quantity leaves only if that text carries its sentence, written from the line as it
 * is now. A choice the application cannot read blocks too: a declaration never leaves as an undeclared line.
 */
export const ESTIMATE_GATING_ALWAYS_BLOCKING_FLAG_KEYS: readonly EstimateGatingFlagKey[] = [
  "not_priced_unclassified",
  "priced_line_placeholder_amount",
  "excluded_without_reason",
  "offer_limits_required",
  "provisional_quantity_mention_missing",
  "offer_choice_unreadable",
];

export type EstimateGatingFlagKey = (typeof ESTIMATE_GATING_FLAG_KEYS)[number];

export type EstimateGatingSeverity = "blocking" | "warning";

export type EstimateGatingFlagMeta = {
  label: string;
  description: string;
};

export const ESTIMATE_GATING_FLAG_META: Record<
  EstimateGatingFlagKey,
  EstimateGatingFlagMeta
> = {
  ...ESTIMATE_QUALITY_FLAG_META,
  margin_not_configured: {
    label: "Marge par tranches non configurée",
    description:
      "Aucune tranche de marge n’est configurée pour l’organisation.",
  },
  total_exceeds_budget: {
    label: "Budget dépassé",
    description:
      "Le total HT dépasse le budget de l’affaire.",
  },
  no_pdf_generated: {
    label: "PDF absent",
    description:
      "Générez le PDF avant l’envoi.",
  },
  rule_violation: {
    label: "Règles métier non respectées",
    description:
      "Marge, remise ou approbation à régler.",
  },
  critical_missing_pieces: {
    label: "Documents critiques manquants",
    description:
      "Des pièces critiques manquent ou n’ont pas été exploitées.",
  },
  critical_open_questions: {
    label: "Questions critiques ouvertes",
    description:
      "Des points critiques sont encore ouverts au registre.",
  },
  client_missing_documents_required: {
    label: "Documents attendus du client",
    description:
      "Le client doit encore fournir des pièces.",
  },
  client_clarification_required: {
    label: "Clarification client requise",
    description:
      "Des points restent à clarifier avec le client.",
  },
  missing_pieces_pending: {
    label: "Documents manquants à traiter",
    description:
      "Des pièces non critiques manquent encore au dossier.",
  },
  open_questions_pending: {
    label: "Questions ouvertes à traiter",
    description:
      "Des points non critiques sont encore ouverts au registre.",
  },
  version_zero_review_pending: {
    label: "Version zéro à revoir",
    description:
      "Une version zéro attend votre revue.",
  },
  not_priced_unclassified: {
    label: "Lignes non chiffrées à classer",
    description:
      "À chiffrer, ou à classer : Inclus, Pour mémoire, Hors lot ou Sans objet.",
  },
  priced_line_without_amount: {
    label: "Lignes chiffrées à 0 €",
    description:
      "Ces lignes partiraient à 0 €. À chiffrer, ou à passer en « Inclus » ou « Pour mémoire ».",
  },
  priced_line_placeholder_amount: {
    label: "Prix nul ou de 0,01 € à corriger",
    description:
      "Saisissez le prix de ces lignes ou changez leur statut.",
  },
  excluded_without_reason: {
    label: "Motif interne d'exclusion à saisir",
    description:
      "Dites pourquoi ces lignes ne sont pas chiffrées. Le client ne lit pas ce motif.",
  },
  offer_reserve_declared: {
    label: "Réserves écrites dans l'offre",
    description:
      "Vérifiez la base de chaque réserve : dans un marché public à prix global et forfaitaire, elle peut rendre l’offre irrégulière.",
  },
  offer_limits_required: {
    label: "Précisions et limites de prestation à rédiger",
    description:
      "L’offre a des réserves ou des quantités provisionnelles : écrivez-les dans les précisions, puis enregistrez.",
  },
  provisional_quantity_mention_missing: {
    label: "Mention « quantité provisionnelle » à écrire",
    description:
      "La phrase de ces lignes manque dans les précisions, ou la ligne a changé depuis. Insérez-la de nouveau.",
  },
  provisional_quantity_mention_stale: {
    label: "Mention « quantité provisionnelle » à relire",
    description:
      "Une phrase « quantité provisionnelle » des précisions ne correspond plus à aucune ligne. Le client la lira : retirez-la ou corrigez-la.",
  },
  offer_choice_unreadable: {
    label: "Choix d'offre illisible",
    description:
      "Déclaration illisible : un administrateur doit la refaire depuis la ligne (bouton « Hypothèse »). Sans ce bouton, signalez-le.",
  },
  exclusion_recall_missing: {
    label: "Lignes PM ou HL à rappeler dans les précisions",
    description:
      "Les précisions ne citent pas ces lignes. Rappelez-les sous « Non compris », ou envoyez sans si la mention sur la ligne suffit.",
  },
  designation_repeats_unit: {
    label: "Unité dans la désignation",
    description:
      "La désignation finit par une unité (« ml », « forfait »…). Retirez-la si la colonne Unité la donne déjà ; si elles diffèrent, corrigez l’une des deux.",
  },
  takeoff_hypothesis_without_mention: {
    label: "Quantités sur hypothèse sans mention",
    description:
      "Le client lira une quantité ferme. Un administrateur peut la déclarer provisionnelle (bouton « Hypothèse »).",
  },
};

const DEFAULT_GATING_SEVERITY_BY_FLAG: Record<
  EstimateGatingFlagKey,
  EstimateGatingSeverity
> = {
  missing_price: "blocking",
  missing_quantity: "blocking",
  missing_labor_time: "warning",
  missing_labor_role: "warning",
  line_nature_mismatch: "blocking",
  price_outlier: "warning",
  quantity_outlier: "warning",
  imposed_pu_below_computed: "warning",
  imposed_pu_below_cost: "warning",
  supplier_price_outdated: "warning",
  labor_split_incomplete: "warning",
  margin_not_configured: "blocking",
  total_exceeds_budget: "blocking",
  no_pdf_generated: "blocking",
  rule_violation: "blocking",
  critical_missing_pieces: "blocking",
  critical_open_questions: "blocking",
  client_missing_documents_required: "blocking",
  client_clarification_required: "blocking",
  missing_pieces_pending: "warning",
  open_questions_pending: "warning",
  version_zero_review_pending: "blocking",
  not_priced_unclassified: "blocking",
  priced_line_without_amount: "blocking",
  priced_line_placeholder_amount: "blocking",
  excluded_without_reason: "blocking",
  offer_reserve_declared: "warning",
  offer_limits_required: "blocking",
  provisional_quantity_mention_missing: "blocking",
  takeoff_hypothesis_without_mention: "warning",
  provisional_quantity_mention_stale: "warning",
  offer_choice_unreadable: "blocking",
  exclusion_recall_missing: "warning",
  designation_repeats_unit: "warning",
};

function parseFlagOverride(value: string | null): Set<string> {
  return new Set(value?.toLowerCase().split(/[,;\s]+/).filter(Boolean));
}

export function resolveSeverityByFlag(input: {
  blockingOverride: string | null;
  warningOverride: string | null;
}): Record<EstimateGatingFlagKey, EstimateGatingSeverity> {
  const blocking = parseFlagOverride(input.blockingOverride);
  const warnings = parseFlagOverride(input.warningOverride);
  const severities = {} as Record<EstimateGatingFlagKey, EstimateGatingSeverity>;
  for (const key of ESTIMATE_GATING_FLAG_KEYS) {
    if (blocking.has(key) || ESTIMATE_GATING_ALWAYS_BLOCKING_FLAG_KEYS.includes(key)) severities[key] = "blocking";
    else if (warnings.has(key)) severities[key] = "warning";
    else severities[key] = DEFAULT_GATING_SEVERITY_BY_FLAG[key];
  }
  return severities;
}

type LaborSplitFields = Pick<
  Database["public"]["Tables"]["estimate_items"]["Row"],
  | "h_mo_atelier"
  | "labor_role_atelier_id"
  | "h_mo_chantier"
  | "labor_role_chantier_id"
  | "k_mo_atelier"
  | "k_mo_chantier"
>;

// The gate treats an explicitly stored zero-hour split differently from an absent split.
export function hasStoredLaborSplit(item: LaborSplitFields) {
  return (
    item.h_mo_atelier != null ||
    item.labor_role_atelier_id != null ||
    item.h_mo_chantier != null ||
    item.labor_role_chantier_id != null ||
    (item.k_mo_atelier ?? 1) !== 1 ||
    (item.k_mo_chantier ?? 1) !== 1
  );
}
