import {
  readTakeoffProvision, takeoffProvisionHypothesisBasis, type TakeoffProvision, type TakeoffProvisionHypothesisBasis,
} from "@/lib/estimates/takeoff-provision";
import { forceReasonLabel } from "@/lib/takeoff/force-reason-labels";
import { isRecord, toNonEmptyString, asFiniteNumber } from "@/lib/value-guards";

type EstimateLineTruthSourceKind =
  | "manual"
  | "dpgf"
  | "plan"
  | "brief"
  | "cctp"
  | "assembly"
  | "mixed"
  | "unknown";

export type EstimateLineTruthQtyStatus =
  | "imported_unverified"
  | "measured"
  | "assumed"
  | "provisional"
  | "to_confirm"
  | "missing"
  // TI-686 D10/D12: internal estimate only; the client sees an ordinary priced line (H9).
  | "internal_provision"
  | "hypothesis";

export type EstimateLineTruthConfidenceLabel = "faible" | "moyenne" | "forte";

export type EstimateLineTruth = {
  source: {
    kind: EstimateLineTruthSourceKind;
    label: string;
    detail: string | null;
  };
  qtyStatus: {
    code: EstimateLineTruthQtyStatus;
    measurement?: { quantity: number; unit: string };
    label: string;
    detail: string | null;
  };
  confidence: {
    label: EstimateLineTruthConfidenceLabel;
    score: number | null;
    detail: string | null;
  };
  needsReview: boolean;
};

type EstimateLineTruthCarrier = {
  item_type?: "section" | "line" | null;
  quantity?: number | null;
  unit_code?: string | null;
  source_provider?: string | null;
  source_file_name?: string | null;
  source_level?: string | null;
  source_metadata?: unknown;
};

function clampConfidenceScore(value: number | null) {
  if (value === null) {
    return null;
  }

  return Math.min(1, Math.max(0, value));
}

function toConfidenceLabel(score: number): EstimateLineTruthConfidenceLabel {
  if (score >= 0.75) {
    return "forte";
  }
  if (score >= 0.45) {
    return "moyenne";
  }
  return "faible";
}

function formatConfidenceDetail(
  label: EstimateLineTruthConfidenceLabel,
  score: number | null
) {
  if (score === null) {
    return `Confiance ${label}.`;
  }

  return `Confiance ${label} (${Math.round(score * 100)}%).`;
}

function normalizeProvider(value: unknown) {
  return toNonEmptyString(value)?.toLowerCase() ?? null;
}

function normalizeTakeoffLevel(value: unknown) {
  const normalized = toNonEmptyString(value)?.toUpperCase() ?? null;
  if (normalized === "A" || normalized === "B" || normalized === "C") {
    return normalized;
  }

  const matched = normalized?.match(/(?:NIVEAU|LEVEL)[\s:_-]*([ABC])\b/);
  const level = matched?.[1] ?? null;
  return level === "A" || level === "B" || level === "C" ? level : null;
}

function readMetadataConfidence(metadata: unknown): number | null {
  if (!isRecord(metadata)) {
    return null;
  }

  const directConfidence = clampConfidenceScore(
    asFiniteNumber(metadata.confidence) ?? asFiniteNumber(metadata.confidence_score)
  );
  if (directConfidence !== null) {
    return directConfidence;
  }

  const summary = isRecord(metadata.subdetail_summary) ? metadata.subdetail_summary : null;
  const summaryConfidence = clampConfidenceScore(asFiniteNumber(summary?.confidence));
  if (summaryConfidence !== null) {
    return summaryConfidence;
  }

  const applications = Array.isArray(metadata.applications) ? metadata.applications : [];
  for (const application of applications) {
    if (!isRecord(application)) {
      continue;
    }

    const confidence = clampConfidenceScore(
      asFiniteNumber(application.confidence) ?? asFiniteNumber(application.confidence_score)
    );
    if (confidence !== null) {
      return confidence;
    }
  }

  return null;
}

function readMetadataProvenanceTypes(metadata: unknown) {
  if (!isRecord(metadata) || !Array.isArray(metadata.applications)) {
    return new Set<string>();
  }

  const types = new Set<string>();

  metadata.applications.forEach((application) => {
    if (!isRecord(application) || !Array.isArray(application.provenance)) {
      return;
    }

    application.provenance.forEach((entry) => {
      if (!isRecord(entry)) {
        return;
      }

      const type = toNonEmptyString(entry.type)?.toLowerCase();
      if (type) {
        types.add(type);
      }
    });
  });

  return types;
}

function resolveSource(input: {
  provider: string | null;
  fileName: string | null;
  metadata: unknown;
}) {
  const { provider, fileName, metadata } = input;
  const provenanceTypes = readMetadataProvenanceTypes(metadata);

  switch (provider) {
    case "manual":
      return {
        kind: "manual" as const,
        label: "Saisie manuelle",
        detail: "Ligne saisie ou reprise manuellement, sans provenance documentaire explicite.",
      };
    case "dpgf":
      return {
        kind: "dpgf" as const,
        label: "DPGF importée",
        detail: fileName
          ? `Quantité reprise depuis ${fileName}.`
          : "Quantité reprise depuis la DPGF importée.",
      };
    case "takeoff":
    case "takeoff_gemini":
      return {
        kind: "plan" as const,
        label: "Plan / métré",
        detail: fileName
          ? `Quantité issue d'un métré sur plans depuis ${fileName}.`
          : "Quantité issue d'un métré sur plans.",
      };
    case "generated_ouvrage":
      return {
        kind: "assembly" as const,
        label: "Ouvrage",
        detail: "Quantité issue d'un ouvrage compose ou d'un ouvrage IA.",
      };
    case "assembly_library":
      return {
        kind: "assembly" as const,
        label: "Bibliothèque d'ouvrages",
        detail: "Ligne réutilisée depuis la bibliothèque d'ouvrages. Sa provenance d'origine est conservée.",
      };
    case "version_zero_draft":
      return {
        kind: "brief" as const,
        label: "Brief confirme",
        detail: "Quantité issue d'une V0 materialisee à partir du brief confirme.",
      };
    case "ai_structure":
      if (provenanceTypes.has("brief") && provenanceTypes.has("cctp")) {
        return {
          kind: "mixed" as const,
          label: "Brief + CCTP",
          detail: "Structure préliminaire issue du brief confirme et du CCTP principal.",
        };
      }
      if (provenanceTypes.has("cctp")) {
        return {
          kind: "cctp" as const,
          label: "CCTP",
          detail: "Structure préliminaire issue du CCTP principal.",
        };
      }
      if (provenanceTypes.has("brief")) {
        return {
          kind: "brief" as const,
          label: "Brief confirme",
          detail: "Structure préliminaire issue du brief confirme.",
        };
      }
      return {
        kind: "mixed" as const,
        label: "Structure IA",
        detail: "Structure préliminaire issue d'une consolidation IA explicable.",
      };
    default:
      return {
        kind: "unknown" as const,
        label: "Source à confirmer",
        detail: "La provenance de cette ligne n'est pas encore normalisee.",
      };
  }
}

const CLIENT_SEES_ORDINARY_LINE = "le client voit une ligne ordinaire.";

/**
 * What an administrator's override lifts since TI-681 (H8, D23): low confidence no longer blocks, so a forced line is
 * not an unverified quantity as such; it lacked its localized proof or page (level C), its rule results were to compute
 * again, or a blocking rule failed (a material not allowed). The marker does not say which one: all are named.
 */
const OVERRIDE_LIFTED = "un administrateur a levé ce qui la bloquait (preuve localisée ou page source manquante, règles à "
  + "recalculer, ou règle bloquante en échec, comme un matériau interdit)";

/** TI-686 D10: the coded reasons of the forced sources (once each, in their order), as the override recorded them. */
function forcedReasonLabels(provision: TakeoffProvision) {
  const labels = provision.sources.flatMap((source) => {
    const label = source.forced && source.forced_reason ? forceReasonLabel(source.forced_reason) : undefined;
    return label ? [label] : [];
  });
  return [...new Set(labels)];
}

/**
 * TI-686 D12, TI-682 lot C: what a hypothesis provision rests on, in the internal detail. An estimate or a quantity a
 * plan cannot show was counted without its quantity entered (included by its reviewer, or forced).
 */
const HYPOTHESIS_BASIS_DETAILS: Readonly<Record<TakeoffProvisionHypothesisBasis, string>> = {
  entered: "Quantité saisie sur hypothèse au métré",
  estimated: "Quantité estimée au métré, sans mesure sur un plan, comptée sans saisie",
  non_observable: "Quantité qu’un plan ne montre pas, comptée au métré sans saisie",
  forced: "Ligne forcée à l’application du métré comme hypothèse chiffrée",
  other: "Quantité sur hypothèse au métré",
};

/** TI-686 D10/D12: a line the takeoff application marked; its amount is a provision, internal only (H9). */
function provisionQtyStatus(provision: TakeoffProvision): EstimateLineTruth["qtyStatus"] {
  const basis = takeoffProvisionHypothesisBasis(provision);
  if (basis) {
    return {
      code: "hypothesis",
      label: "Hypothèse",
      detail: `${HYPOTHESIS_BASIS_DETAILS[basis]} : provision à confirmer ; ${CLIENT_SEES_ORDINARY_LINE}`,
    };
  }
  const labels = forcedReasonLabels(provision);
  const reasons = labels.length === 0 ? "" : ` (${labels.length > 1 ? "motifs" : "motif"} : ${labels.join(", ")})`;
  return {
    code: "internal_provision",
    label: "Provision interne",
    detail: provision.readable
      ? `Ligne forcée à l’application du métré${reasons} : ${OVERRIDE_LIFTED}. Son montant est une provision interne ; `
        + CLIENT_SEES_ORDINARY_LINE
      : `Marqueur de provision illisible : la ligne est traitée comme une provision interne ; ${CLIENT_SEES_ORDINARY_LINE}`,
  };
}

function resolveQtyStatus(input: {
  quantity: number | null;
  provider: string | null;
  metadata: unknown;
}): EstimateLineTruth["qtyStatus"] {
  if (input.quantity === null) {
    return {
      code: "missing",
      label: "Qte manquante",
      detail: "Aucune quantité n'est renseignée sur cette ligne.",
    };
  }

  const provision = readTakeoffProvision(input.metadata);
  if (provision) {
    return provisionQtyStatus(provision);
  }

  switch (input.provider) {
    case "takeoff":
    case "takeoff_gemini":
      return {
        code: "measured",
        label: "Qté métrée",
        detail: "Quantité issue d'un métré sur plans.",
      };
    case "dpgf":
      return {
        code: "imported_unverified",
        label: "Qte importée non vérifiée",
        detail: "Quantité reprise du DPGF sans vérification sur plans.",
      };
    case "generated_ouvrage":
      return {
        code: "provisional",
        label: "Qte provisionnelle",
        detail: "Quantité composee ou estimee pour un ouvrage provisoire.",
      };
    case "assembly_library":
      return {
        code: "to_confirm",
        label: "Qté à confirmer",
        detail: "Quantité reprise d'un ouvrage de bibliothèque, à vérifier dans ce devis.",
      };
    case "manual":
    case "ai_structure":
    case "version_zero_draft":
      return {
        code: "assumed",
        label: "Qte supposee",
        detail: "Quantité issue d'une base amont ou d'une hypothèse de travail.",
      };
    default:
      return {
        code: "to_confirm",
        label: "Qte à confirmer",
        detail: "Quantité renseignée mais encore à confirmer.",
      };
  }
}

function resolveConfidence(input: {
  quantity: number | null;
  provider: string | null;
  sourceLevel: string | null;
  metadata: unknown;
}): EstimateLineTruth["confidence"] {
  if (input.quantity === null) {
    return {
      label: "faible",
      score: null,
      detail: "Confiance faible tant que la quantité n'est pas renseignée.",
    };
  }

  if (input.provider === "assembly_library") {
    return {
      label: "faible",
      score: null,
      detail: "La provenance d'origine ne mesure pas la confiance dans la quantité du devis actuel.",
    };
  }

  const metadataScore = readMetadataConfidence(input.metadata);
  if (metadataScore !== null) {
    const label = toConfidenceLabel(metadataScore);
    return {
      label,
      score: metadataScore,
      detail: formatConfidenceDetail(label, metadataScore),
    };
  }

  const level = normalizeTakeoffLevel(input.sourceLevel);
  if (input.provider === "takeoff" || input.provider === "takeoff_gemini") {
    const levelScore = level === "A" ? 0.92 : level === "B" ? 0.68 : 0.42;
    const label = toConfidenceLabel(levelScore);
    return {
      label,
      score: levelScore,
      detail: `Confiance ${label} issue du niveau ${level ?? "non renseigné"} du métré.`,
    };
  }

  const fallbackScore =
    input.provider === "dpgf"
      ? 0.6
      : input.provider === "manual"
        ? 0.55
        : input.provider === "generated_ouvrage"
          ? 0.5
          : input.provider === "version_zero_draft"
            ? 0.5
            : input.provider === "ai_structure"
              ? 0.42
              : 0.4;
  const label = toConfidenceLabel(fallbackScore);

  return {
    label,
    score: fallbackScore,
    detail: formatConfidenceDetail(label, fallbackScore),
  };
}

export function resolveEstimateLineTruth(
  item: EstimateLineTruthCarrier,
  sentQuantity?: EstimateLineTruth["qtyStatus"]
): EstimateLineTruth | null {
  if (item.item_type === "section") {
    return null;
  }

  const provider = normalizeProvider(item.source_provider) ?? "manual";
  const fileName = toNonEmptyString(item.source_file_name);
  const quantity = asFiniteNumber(item.quantity);
  const source = resolveSource({
    provider,
    fileName,
    metadata: item.source_metadata,
  });
  const baseStatus = resolveQtyStatus({
    quantity,
    provider,
    metadata: item.source_metadata,
  });
  let qtyStatus = baseStatus;
  if (isRecord(item.source_metadata) && item.source_metadata.takeoff_item_send) {
    // A DPGF line can retain its original quantity even after a smaller measurement.
    if (baseStatus.code === "measured" || (baseStatus.code === "imported_unverified" && sentQuantity?.code === "hypothesis")) {
      // A stale editor row cannot certify a new quantity or unit with the previous server read.
      const current = sentQuantity?.code !== "measured" ||
        (sentQuantity.measurement?.quantity === quantity && sentQuantity.measurement?.unit === item.unit_code);
      qtyStatus = current && sentQuantity
        ? sentQuantity
        : { code: "to_confirm", label: "À vérifier", detail: "Vérifiez la quantité au métré." };
      source.detail = fileName ? `Poste transmis depuis le métré de ${fileName}.` : "Poste transmis depuis le métré.";
    }
  }
  const confidence = resolveConfidence({
    quantity,
    provider,
    sourceLevel: toNonEmptyString(item.source_level),
    metadata: item.source_metadata,
  });

  return {
    source,
    qtyStatus,
    confidence,
    needsReview:
      qtyStatus.code !== "measured" ||
      confidence.label === "faible" ||
      source.kind === "unknown",
  };
}
