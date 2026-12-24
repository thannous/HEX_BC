import type { TakeoffCarryOverSummary } from "@/lib/takeoff/types";

export type TakeoffCarryOverPreviewCopy = {
  title: string;
  description: string;
};

function getTakeoffCarryOverSourceLabel(summary: TakeoffCarryOverSummary): string | null {
  if (summary.sourceVersionNumber !== null) {
    return `V${summary.sourceVersionNumber}`;
  }

  if (summary.sourceVersionId) {
    return "version précédente";
  }

  return null;
}

export function getTakeoffCarryOverPreviewCopy(
  summary: TakeoffCarryOverSummary,
): TakeoffCarryOverPreviewCopy {
  const sourceLabel = getTakeoffCarryOverSourceLabel(summary);

  if (summary.state === "not_applicable") {
    return {
      title: "Aucun métré à reprendre",
      description:
        "Cette création ne repart d'aucune version de métré précédente.",
    };
  }

  if (summary.state === "empty") {
    return {
      title: sourceLabel
        ? `Aucune analyse de métré à reprendre depuis ${sourceLabel}`
        : "Aucune analyse de métré à reprendre",
      description:
        "La version sera créée sans reprise de métré existante.",
    };
  }

  if (summary.state === "unavailable") {
    return {
      title: "État de reprise de métré indisponible",
      description:
        "Vérifiez les analyses reprises après la création du devis.",
    };
  }

  if (summary.state === "ready") {
    return {
      title: sourceLabel
        ? `Reprise du métré prête depuis ${sourceLabel}`
        : "Reprise du métré prête",
      description:
        "Les analyses acquises suivent la nouvelle version.",
    };
  }

  return {
    title: sourceLabel
      ? `Reprise du métré à surveiller depuis ${sourceLabel}`
      : "Reprise du métré à surveiller",
    description:
      "Vérifiez les analyses en cours ou à relancer.",
  };
}
