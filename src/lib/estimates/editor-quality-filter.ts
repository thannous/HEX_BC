import type { EstimateQualityFlagKey } from "@/lib/estimate-quality";

export type EstimateQualityFilter =
  | "all_lines"
  | "with_anomalies"
  /** « Prix manquant » and « Non chiffrée » lines: the pricing round's, in the grid's order (TI-746). */
  | "to_price"
  | EstimateQualityFlagKey;
