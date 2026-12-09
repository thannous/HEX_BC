import { z } from "zod";

export const estimateExportFormatQueryParameter = {
  name: "format",
  in: "query" as const,
  description:
    "Format d'export : xlsx (defaut) ou csv. Le csv est le CSV de l'editeur d'une version du moteur de calcul 3, ecrit depuis son document (mode standard uniquement) ; une version v1 recoit 409 ESTIMATE_CSV_EXPORT_V3_ONLY.",
  schemaName: "ExportFormatQueryParameter",
  schema: z.enum(["xlsx", "csv"]),
  required: false,
};

export const estimateExportModeQueryParameter = {
  name: "mode",
  in: "query" as const,
  description:
    "Vue XLSX a produire : devis standard, DPGF de chiffrage, DPGF client (dpgf_client : N°, designation, quantite, unite, PU HT et montant HT, sous-totaux par section et total HT, sans donnee interne) ou BDC 1.1. Le DPGF client d'une version v1 recoit 409 ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY ; celui d'un brouillon dont les precisions n'annoncent pas une quantite provisionnelle, ou en gardent une phrase perimee, recoit 409 ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED, et un choix d'offre illisible 409 ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE. Une quantite provisionnelle sur un composant de kit, que le DPGF client ne publie pas, recoit 409 ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL, quel que soit le statut.",
  schemaName: "ExportModeQueryParameter",
  schema: z.enum(["standard", "dpgf", "dpgf_client", "bdc"]),
  required: false,
};
