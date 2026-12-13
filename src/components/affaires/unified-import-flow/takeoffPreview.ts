import type { TakeoffCarryOverSummary } from "@/lib/takeoff/types";

export type TakeoffCarryOverPreviewCopy = {
  toneClassName: string;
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
      toneClassName: "border-border bg-surface-subtle",
      title: "Aucun métré à reprendre",
      description:
        "Cette création ne repart d'aucune version de métré précédente.",
    };
  }

  if (summary.state === "empty") {
    return {
      toneClassName: "border-border bg-surface-subtle",
      title: sourceLabel
        ? `Aucune analyse de métré à reprendre depuis ${sourceLabel}`
        : "Aucune analyse de métré à reprendre",
      description:
        "La version sera créée sans reprise de métré existante.",
    };
  }

  if (summary.state === "unavailable") {
    return {
      toneClassName: "border-warning-border bg-warning-subtle",
      title: "État de reprise de métré indisponible",
      description:
        "Vérifiez les analyses reprises après la création du devis.",
    };
  }

  if (summary.state === "ready") {
    return {
      toneClassName: "border-success-border bg-success-subtle",
      title: sourceLabel
        ? `Reprise du métré prête depuis ${sourceLabel}`
        : "Reprise du métré prête",
      description:
        "Les analyses déjà acquises restent visibles sur la nouvelle version.",
    };
  }

  return {
    toneClassName: "border-warning-border bg-warning-subtle",
    title: sourceLabel
      ? `Reprise du métré à surveiller depuis ${sourceLabel}`
      : "Reprise du métré à surveiller",
    description:
      "Vérifiez les analyses en cours ou à relancer.",
  };
}
