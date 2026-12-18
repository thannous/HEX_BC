import { StyleSheet, Text, View } from "@react-pdf/renderer";

import { BUSINESS_DOCUMENT_THEME } from "@/lib/documents/document-theme";
import type { SupportedEstimateCurrency } from "@/lib/money";
import {
  buildEstimateV3FooterRows,
  formatEstimateV3FooterAmount,
  type EstimateV3DocumentFooter,
} from "@/lib/estimates/v3-document-presentation";

/**
 * Lot 2, sous-lot 2.7 - pied du PDF d'une v3 (conception D7, D8 ; §14 « 2.7 ») : brut, ligne
 * « Remise commerciale », arrondi commercial, « Total HT net », TVA de chaque taux sur sa base
 * nette et TTC, lus sur le contrat client 2 (jamais recalculés). Même présentation que le pied
 * v1 (`pdf-totals-card.tsx`, inchangé).
 */

const styles = StyleSheet.create({
  card: {
    marginTop: 12,
    marginLeft: "auto",
    width: 262,
    border: `1px solid ${BUSINESS_DOCUMENT_THEME.colors.border}`,
    borderRadius: 8,
    overflow: "hidden",
  },
  row: {
    display: "flex",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 6,
    paddingHorizontal: 11,
    borderTop: `1px solid ${BUSINESS_DOCUMENT_THEME.colors.border}`,
    backgroundColor: BUSINESS_DOCUMENT_THEME.colors.surface,
    color: BUSINESS_DOCUMENT_THEME.colors.muted,
  },
  net: {
    display: "flex",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingVertical: 8,
    paddingHorizontal: 11,
    backgroundColor: BUSINESS_DOCUMENT_THEME.colors.brandBlue,
    color: BUSINESS_DOCUMENT_THEME.colors.white,
    fontWeight: 700,
  },
  payable: { fontWeight: 700, color: BUSINESS_DOCUMENT_THEME.colors.ink },
  /** Corps et fin d'une carte coupée : jointifs, ils dessinent une seule carte quand ils tiennent sur la même page. */
  body: { borderBottomWidth: 0, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  end: { marginTop: 0, borderTopWidth: 0, borderTopLeftRadius: 0, borderTopRightRadius: 0 },
});

// Helvetica (WinAnsi) n'encode ni l'espace fine insécable de Intl ni le signe moins U+2212.
function pdfText(value: string): string {
  return value.replace(/[  ]/g, " ").replace(/−/g, "-");
}

type SummaryRow = { label: string; amount: string; emphasis: "net" | "payable" | "detail" };

function pdfRow(key: string, row: SummaryRow) {
  return <View key={key} style={row.emphasis === "net" ? styles.net : [styles.row, ...(row.emphasis === "payable" ? [styles.payable] : [])]} wrap={false}>
    <Text>{pdfText(row.label)}</Text>
    {row.amount ? <Text>{pdfText(row.amount)}</Text> : null}
  </View>;
}

export function PdfSummaryRows({ rows }: { rows: readonly SummaryRow[] }) {
  return <View style={styles.card} wrap={false}>{rows.map(row => pdfRow(row.label, row))}</View>;
}

/**
 * Au-delà de ce nombre de lignes (dès cinq taux de TVA avec remise et arrondi, sept sans), la carte se coupe entre
 * deux lignes au lieu de rester entière : plus haute qu'une page, une carte insécable serait tronquée (lignes, total
 * TTC, pied de page perdus). En deçà, la page « Conditions, précisions et accord » la garde avec l'accord.
 */
export const PDF_V3_TOTALS_UNBREAKABLE_ROWS = 10;

/** Lignes de la fin d'une carte coupée (Total TVA et Total TTC), qui restent ensemble. */
const END_ROWS = 2;

/**
 * Carte coupée : deux cartes jointives rendues dans le flux du parent, le corps, qui se coupe entre deux lignes, puis
 * la fin, insécable, que `keepEndWithNext` garde avec ce qui suit (une fenêtre `minPresenceAhead` ne joue qu'entre
 * frères d'un même niveau). Carte entière sinon.
 */
export function PdfEstimateTotalsV3({
  footer,
  currency,
  keepEndWithNext,
  part = "all",
}: {
  footer: EstimateV3DocumentFooter;
  currency: SupportedEstimateCurrency;
  part?: "all" | "rates" | "summary";
  keepEndWithNext?: { minPresenceAhead: number; marginBottom: number };
}) {
  const rows = buildEstimateV3FooterRows(footer, currency)
    .filter(row => part === "all" || row.key.startsWith("tax-") === (part === "rates"))
    .map(row => pdfRow(row.key, { ...row, amount: formatEstimateV3FooterAmount(row, currency, "-") }));
  if (part === "rates") return <View style={styles.card}>{rows}</View>;
  if (rows.length <= PDF_V3_TOTALS_UNBREAKABLE_ROWS) return <View style={styles.card} wrap={false}>{rows}</View>;
  return (
    <>
      <View style={[styles.card, styles.body]}>{rows.slice(0, -END_ROWS)}</View>
      <View style={[styles.card, styles.end, { marginBottom: keepEndWithNext?.marginBottom ?? 0 }]} wrap={false}
        {...(keepEndWithNext ? { minPresenceAhead: keepEndWithNext.minPresenceAhead } : {})}>{rows.slice(-END_ROWS)}</View>
    </>
  );
}
