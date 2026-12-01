import type { estimateLineDetail } from "./estimate-reading";

/** What the engine reading returns for one line, in the editor view or the document view. */
export type EstimateLineDetail = ReturnType<typeof estimateLineDetail>;
type DocumentLineDetail = Extract<EstimateLineDetail, { restriction: string }>;

/** The document view: what a member who does not open the editor reads of a line. */
export function isDocumentLineDetail(detail: EstimateLineDetail): detail is DocumentLineDetail {
  return "restriction" in detail;
}

export type LineCardRow = { label: string; detail?: string; value: string; total?: boolean };
export type LineCard = {
  title: string;
  /** Quantity and unit, as the line declares them. */
  quantity: string | null;
  meta: string;
  rows: LineCardRow[];
  notes: string[];
};

const decimal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });
const number = (value: number) => decimal.format(value).replace(/\s/g, " ");

function present(rows: Array<LineCardRow | { value: string | null | undefined }>): LineCardRow[] {
  return rows.filter((row): row is LineCardRow => typeof row.value === "string" && row.value.length > 0);
}

/**
 * The calculation card of a line, from the engine reading alone. Amounts are
 * shown as the reading wrote them, already formatted in the estimate's
 * currency: nothing is computed or reformatted here, and a row whose amount the
 * reading leaves out is not shown. The hourly rate is not part of the reading.
 */
export function estimateLineCard(detail: EstimateLineDetail): LineCard {
  const quantity = detail.quantite === null ? null : [number(detail.quantite), detail.unite].filter(Boolean).join(" ");
  const card = {
    title: detail.designation,
    quantity,
    meta: `Calcul enregistré · ${detail.devis.statut === "draft" ? "brouillon" : "devis émis"}`,
  };
  const totals = (calcul: { pu_ht: string | null; total_ht: string | null; total_net_ht_apres_remise?: string | null }) => [
    { label: "Total de la ligne", detail: quantity && calcul.pu_ht ? `${quantity} × ${calcul.pu_ht}` : undefined, value: calcul.total_ht, total: true },
    { label: "Total net après remise", value: calcul.total_net_ht_apres_remise, total: true },
  ];
  const unpriced = (notes: string[]): LineCard => ({
    ...card, rows: [{ label: "Statut", value: detail.statut }], notes: ["Cette ligne n’a pas de montant.", ...notes],
  });
  if (isDocumentLineDetail(detail)) {
    const { calcul, restriction } = detail;
    if (calcul === null) return unpriced([restriction]);
    return {
      ...card,
      rows: present([
        { label: "Prix unitaire", value: calcul.pu_ht },
        ...totals(calcul),
        { label: "Statut", value: detail.statut },
        { label: "TVA", value: detail.taux_tva },
      ]),
      notes: [restriction],
    };
  }
  const { calcul, saisie } = detail;
  if (calcul === null) return unpriced([]);
  const kFo = "k_fo" in saisie && typeof saisie.k_fo === "number" ? `K FO ${number(saisie.k_fo)}` : null;
  const supply = calcul.detail_cout_fo ?? (saisie.prix_base_fo_ht ? [saisie.prix_base_fo_ht, kFo].filter(Boolean).join(" × ") : null);
  const hours = saisie.heures_mo_par_unite !== null ? `${number(saisie.heures_mo_par_unite)} h / u`
    : saisie.heures_mo !== null ? `${number(saisie.heures_mo)} h` : null;
  const labour = [hours, saisie.k_mo !== null ? `K MO ${number(saisie.k_mo)}` : null].filter(Boolean).join(" × ");
  return {
    ...card,
    rows: present([
      { label: "Fourniture", detail: supply ?? undefined, value: calcul.part_fo_ht },
      { label: "Main-d’œuvre", detail: labour || undefined, value: calcul.part_mo_ht },
      { label: "Déboursé", value: calcul.debourse_ht },
      { label: "Prix unitaire", value: calcul.pu_ht },
      ...totals(calcul),
    ]),
    notes: [],
  };
}
