"use client";

import { useState, useTransition } from "react";
import Link from "next/link";

import { reclassifyAffaireDocument } from "@/app/dashboard/affaires/_actions/intake";
import { Badge } from "@/components/ui/badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS,
  isAffaireIntakePrimaryEligibleKind,
  isAffaireIntakeDocumentNeedingReview,
  isAffaireIntakeDocumentProcessing,
} from "@/lib/affaires/intake";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";
import { dispatchCockpitOpenSurface } from "@/lib/cockpit/events";

import {
  buildAffaireFlowPanelModel,
  ensureDocumentPriorities,
  isDpgfSourceImported,
  isHybridStructureAction,
  type AffaireFlowHierarchyPanelProps,
  type AffaireFlowPanelAction as PanelAction,
  type AffaireFlowPanelModel as PanelModel,
  type AffaireFlowPanelResultCard as PanelResultCard,
} from "./AffaireFlowHierarchyPanel.model";
import {
  getCategoryIllustrationLabel,
  getFileIllustrationTone,
  getReviewChoiceConsequence,
  getReviewChoiceLabel,
  getReviewChoiceSecondaryBadge,
  getReviewEvidenceHints,
  getReviewProbableCategories,
  sortReviewDocuments,
} from "./AffaireFlowHierarchyPanel.review-logic";
import { AffaireEmptyDossierStep } from "./AffaireEmptyDossierStep";
import { IntakeCategoryCard, categorySort } from "./IntakeCategoryCard";
import { IntakeDocumentCard } from "./IntakeDocumentCard";
import { CircleAlertIcon, CircleCheckBigIcon, CircleHelpIcon, FileIcon, FileTextIcon, FunnelIcon, MailIcon, PanelsTopLeftIcon, PaperclipIcon } from "lucide-react";
import { foldText } from "@/lib/text/fold";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { buildManualEstimateHref } from "@/components/affaires/AffaireFlowHierarchyPanel.model";

type IllustrationItem = {
  key: string;
  title: string;
  subtitle: string;
  label: string;
  accent: string;
  frame: string;
  isMissing: boolean;
  representedCount?: number;
  severityLabel?: string | null;
  severityToneClassName?: string | null;
};

const WHY_TRIGGER_CLASS =
  "inline-flex size-6 cursor-pointer items-center justify-center rounded-full bg-white/10 text-white/80 transition-colors hover:bg-white/20 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

const MAX_HERO_VALIDATED_ITEMS = 2;
const MAX_HERO_MISSING_ITEMS = 2;

function getActionClassName(variant: PanelAction["variant"]) {
  if (variant === "primary") {
    return buttonVariants({ variant: "primary", size: "md" });
  }

  if (variant === "secondary") {
    return cn(buttonVariants({ variant: "outline", size: "md" }));
  }

  return buttonVariants({ variant: "ghost", size: "md" });
}

function getHubReadinessBadge(input: {
  hubReadiness: AffaireFlowHierarchyPanelProps["hubReadiness"];
  fallback: PanelModel["readinessLevel"];
}) {
  const status = input.hubReadiness?.status ?? input.fallback ?? "not_ready";

  if (status === "ready") {
    return {
      label: "Base de travail prête",
      variant: "success" as const,
    };
  }

  if (status === "ready_with_reservations") {
    return {
      label: "Avancer sous réserves",
      variant: "warning" as const,
    };
  }

  return {
    label: "Base de travail insuffisante",
    variant: "warning" as const,
  };
}

function isStructureResumeAction(action: PanelAction) {
  const label = action.label.toLowerCase();
  return label.includes("revoir") || label.includes("reprendre");
}

function isDpgfImportStructureAction(action: PanelAction) {
  return action.label.toLowerCase().includes("dpgf");
}


function getMissingPieceSeverityLabel(severity: "critical" | "warning" | "info") {
  return severity === "critical" ? "Critique" : "Attention";
}

function buildMissingIllustrationItem(
  piece: NonNullable<AffaireFlowHierarchyPanelProps["intakeWorkspace"]>["missingPieces"][number],
  mode: "missing" | "review_context" = "missing",
): IllustrationItem {
  const normalizedLabel = piece.label.toLowerCase();
  const title = normalizedLabel.includes("plans")
    ? "Plans"
    : normalizedLabel.includes("dpgf")
      ? "DPGF"
      : normalizedLabel.includes("cctp")
        ? "CCTP"
        : piece.label.replace(/ manquant(?:es?)?/i, "");
  const label = normalizedLabel.includes("plans")
    ? mode === "review_context"
      ? "PLANS NON DÉTECTÉS"
      : "PLAN MANQUANT"
    : normalizedLabel.includes("dpgf")
      ? mode === "review_context"
        ? "DPGF NON DÉTECTÉ"
        : "DPGF MANQUANT"
      : normalizedLabel.includes("cctp")
        ? mode === "review_context"
          ? "CCTP NON DÉTECTÉ"
          : "CCTP MANQUANT"
        : mode === "review_context"
          ? "DOC NON DÉTECTÉ"
          : "DOC MANQUANT";

  return {
    key: `missing-${title.toLowerCase()}`,
    title,
    subtitle: "",
    label,
    accent: "text-subtle-foreground",
    frame: "border-dashed border-border-strong bg-surface/70",
    isMissing: true,
    representedCount: 1,
    severityLabel: getMissingPieceSeverityLabel(piece.severity),
    severityToneClassName:
      piece.severity === "critical"
        ? "border-danger/20 bg-danger-subtle text-danger"
        : "border-warning-border/70 bg-warning-light text-warning",
  };
}

function buildValidatedIllustrationItem(
  document: NonNullable<AffaireFlowHierarchyPanelProps["intakeWorkspace"]>["documents"][number],
): IllustrationItem {
  const isPrimaryEligible = isAffaireIntakePrimaryEligibleKind(document.detectedCategory);
  const priority = document.documentPriority ?? "secondary";
  const categoryLabel = getCategoryIllustrationLabel(document.detectedCategory);
  const label = isPrimaryEligible
    ? `${categoryLabel.toUpperCase()} ${AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS[priority].toUpperCase()}`
    : `${categoryLabel.toUpperCase()} VALIDE`;

  return {
    key: `validated-${document.documentId}`,
    title: document.fileName,
    subtitle: isPrimaryEligible
      ? `${categoryLabel} ${AFFAIRE_INTAKE_DOCUMENT_PRIORITY_LABELS[priority].toLowerCase()}`
      : categoryLabel,
    label,
    accent: "text-success",
    frame: "border-success-border bg-success-subtle/90",
    isMissing: false,
    representedCount: 1,
  };
}

function buildComplementarySummaryIllustrationItem(input: {
  category: "dpgf" | "cctp";
  count: number;
}): IllustrationItem {
  const categoryLabel = getCategoryIllustrationLabel(input.category);

  return {
    key: `secondary-${input.category}`,
    title: `Autres ${categoryLabel} (${input.count})`,
    subtitle: `${input.count} document${input.count > 1 ? "s" : ""} complémentaire${input.count > 1 ? "s" : ""}`,
    label: `${categoryLabel.toUpperCase()} COMPLÉMENTAIRE`,
    accent: "text-success",
    frame: "border-success-border bg-success-subtle/90",
    isMissing: false,
    representedCount: input.count,
  };
}

function buildMissingPrimaryIllustrationItem(input: {
  category: "dpgf" | "cctp";
  count: number;
}): IllustrationItem {
  const categoryLabel = getCategoryIllustrationLabel(input.category);

  return {
    key: `missing-primary-${input.category}`,
    title: `${input.count} ${categoryLabel}`,
    subtitle: "Principal à définir",
    label: `${categoryLabel.toUpperCase()} SANS PRINCIPAL`,
    accent: "text-warning",
    frame: "border-warning-border bg-warning-subtle/90",
    isMissing: false,
    representedCount: 0,
  };
}

function buildReviewOverflowIllustrationItem(count: number): IllustrationItem {
  return {
    key: "review-overflow",
    title: `Autres pièces à confirmer (${count})`,
    subtitle: `${count} document${count > 1 ? "s" : ""} restent à classer`,
    label: "AUTRES À CONFIRMER",
    accent: "text-warning",
    frame: "border-warning-border bg-warning-subtle/90",
    isMissing: false,
    representedCount: count,
  };
}

function buildValidatedOverflowIllustrationItem(count: number): IllustrationItem {
  const noun = count > 1 ? "documents" : "document";
  const verb = count > 1 ? "restent" : "reste";
  const adjective = count > 1 ? "disponibles" : "disponible";
  return {
    key: "validated-overflow",
    title: `Autres valides (${count})`,
    subtitle: `${count} ${noun} ${verb} ${adjective} dans le dossier`,
    label: "AUTRES VALIDES",
    accent: "text-success",
    frame: "border-success-border bg-success-subtle/90",
    isMissing: false,
    representedCount: count,
  };
}

function buildMissingOverflowIllustrationItem(count: number): IllustrationItem {
  const noun = count > 1 ? "pieces" : "piece";
  const verb = count > 1 ? "restent" : "reste";
  return {
    key: "missing-overflow",
    title: `Autres manquants (${count})`,
    subtitle: `${count} ${noun} ${verb} à ajouter`,
    label: "AUTRES MANQUANTS",
    accent: "text-warning",
    frame: "border-warning-border bg-warning-subtle/90",
    isMissing: true,
    representedCount: count,
  };
}

function ActionButton({
  action,
  onExecuteSuggestion,
}: {
  action: PanelAction;
  onExecuteSuggestion?: (suggestion: CockpitSuggestion) => void;
}) {
  if (action.kind === "href") {
    return (
      <Link href={action.href} className={getActionClassName(action.variant)}>
        {action.label}
      </Link>
    );
  }

  return (
    <button
      type="button"
      className={getActionClassName(action.variant)}
      onClick={() => onExecuteSuggestion?.(action.suggestion)}
    >
      {action.label}
    </button>
  );
}

function ResultFactPill({ label }: { label: string }) {
  return (
    <span className="rounded-full border border-white/70 bg-surface/88 px-4 py-1 text-xs font-medium text-foreground-secondary">
      {label}
    </span>
  );
}

function getCategoryStoryIcon(category: string) {
  if (category === "plans") {
    return (
      <PanelsTopLeftIcon aria-hidden="true" size={14} />
    );
  }
  if (category === "cctp") {
    return (
      <FileIcon aria-hidden="true" size={14} />
    );
  }
  if (category === "dpgf" || category === "bpu_dqe") {
    return (
      <FileTextIcon aria-hidden="true" size={14} />
    );
  }
  if (category === "emails") {
    return (
      <MailIcon aria-hidden="true" size={14} />
    );
  }
  return (
    <PaperclipIcon aria-hidden="true" size={14} />
  );
}

function getStateWhyContent(card: PanelResultCard) {
  if (card.kind === "structure" && card.action.key === "manual-estimate") {
    return {
      title: "Le devis peut démarrer ou continuer en manuel, sans pièce ni brief obligatoire. Les documents disponibles restent utilisables pour un import ou un métré.",
      hints: ["Pièces facultatives", "Documents disponibles conservés"],
    };
  }
  const isStructureResumeCard =
    card.kind === "structure" && isStructureResumeAction(card.action);
  const isPreliminaryStructureCard =
    card.kind === "structure" &&
    foldText(card.action.label).includes("structure preliminaire");
  const isHybridStructureCard =
    card.kind === "structure" && isHybridStructureAction(card.action);
  const isDpgfImportStructureCard =
    card.kind === "structure" && isDpgfImportStructureAction(card.action);
  const isNeedsUpdateStructureCard =
    card.kind === "structure" &&
    (foldText(card.title).includes("remettre a jour") ||
      card.facts.some((fact) => foldText(fact).includes("a revoir")));

  if (card.kind === "primary") {
    return {
      title: "TIMAX peut analyser plusieurs DPGF / CCTP, mais un seul document principal doit être choisi par catégorie pour lancer les automatismes engageants.",
      hints: (card.evidence ?? []).slice(0, 2),
    };
  }
  if (card.kind === "missing") {
    return {
      title: "Le dossier reste incomplet tant que les pièces critiques ne sont pas présentes.",
      hints: card.facts.slice(0, 3),
    };
  }
  if (card.kind === "brief") {
    if (card.readinessStatus === "not_ready") {
      return {
        title:
          "Le cadrage métier n'est pas encore stabilise. Confirmez le brief avant de lancer la structure ou le métré.",
        hints: [...card.facts.slice(0, 2), ...(card.evidence ?? []).slice(0, 1)],
      };
    }

    return {
      title: "Le dossier est exploitable, mais le cadrage métier doit être validé avant de structurer le devis.",
      hints: [...card.facts.slice(0, 2), ...(card.evidence ?? []).slice(0, 1)],
    };
  }
  if (card.kind === "structure") {
    return {
      title: isDpgfImportStructureCard
        ? "La DPGF principale est déjà validée. La prochaine action est de l'utiliser comme base du devis."
        : isHybridStructureCard
          ? "Le devis existe déjà. La prochaine action est d'enrichir cette même structure en mode hybride."
        : isNeedsUpdateStructureCard
          ? "Une partie de la structure existe déjà, mais certaines lignes doivent encore être revues avant de reprendre le chiffrage."
        : isPreliminaryStructureCard
          ? "Le brief ou le CCTP permettent d'ouvrir une trame éditable de structure provisoire, sans imposer un import DPGF."
        : isStructureResumeCard
          ? "Le brief est confirmé. La prochaine action est de reprendre la structure du devis."
          : "Le brief est confirmé. La prochaine action est de générer la structure du devis.",
      hints: card.facts.slice(0, 3),
    };
  }
  return {
    title: "Les plans sont disponibles. Confirmez le périmètre, les sources et les conventions avant l’analyse.",
    hints: card.facts.slice(0, 3),
  };
}

function getStateHeroBadgeLabel(card: PanelResultCard) {
  if (card.kind === "structure" && card.action.key === "manual-estimate") return "Chiffrage manuel";
  if (card.kind === "primary") return "Référence principale à définir";
  if (card.kind === "missing") return "Pièces critiques manquantes";
  if (card.kind === "brief") {
    return card.readinessStatus === "not_ready" ? "Brief à confirmer" : "Dossier exploitable";
  }
  if (card.kind === "structure") {
    if (isDpgfImportStructureAction(card.action)) {
      return "Base DPGF";
    }
    if (isHybridStructureAction(card.action)) {
      return "Mode hybride";
    }
    if (
      foldText(card.title).includes("remettre a jour") ||
      card.facts.some((fact) => foldText(fact).includes("a revoir"))
    ) {
      return "Structure à remettre à jour";
    }
    if (foldText(card.action.label).includes("structure preliminaire")) {
      return "Structure préliminaire";
    }
    return isStructureResumeAction(card.action)
      ? "Structure à reprendre"
      : "Structure à générer";
  }
  return "Préparation du métré";
}

function ResultCard({
  projectId,
  card,
  intakeWorkspace,
  dpgfImported,
  plansSynced,
  onImportDpgf,
  onOpenIntakeUpload,
  onExecuteSuggestion,
  hidePrimaryAction = false,
}: {
  projectId: string;
  card: PanelResultCard;
  intakeWorkspace: AffaireFlowHierarchyPanelProps["intakeWorkspace"];
  /** TI-670 : état réel du dossier, jamais supposé. */
  dpgfImported: boolean;
  plansSynced: boolean;
  onImportDpgf?: () => void;
  onOpenIntakeUpload: () => void;
  hidePrimaryAction?: boolean;
  onExecuteSuggestion?: (suggestion: CockpitSuggestion) => void;
}) {
  const [selectedReviewCategory, setSelectedReviewCategory] = useState<string | null>(null);
  const [reviewPreviewCategory, setReviewPreviewCategory] = useState<string | null>(null);
  const [reviewActionError, setReviewActionError] = useState<string | null>(null);
  const [isReviewActionPending, startReviewActionTransition] = useTransition();
  const evidence = "evidence" in card ? (card.evidence ?? []) : [];
  const documents = ensureDocumentPriorities(intakeWorkspace?.documents ?? []);
  const reviewDocs = sortReviewDocuments(documents, intakeWorkspace?.missingPieces ?? []);
  const processingDocs = documents.filter((document) => isAffaireIntakeDocumentProcessing(document));
  const classifiedDocs = documents.filter(
    (document) => !isAffaireIntakeDocumentNeedingReview(document) && !isAffaireIntakeDocumentProcessing(document),
  );
  const primaryEligibleClassifiedDocs = classifiedDocs.filter((document) =>
    isAffaireIntakePrimaryEligibleKind(document.detectedCategory),
  );
  const primaryDocs = primaryEligibleClassifiedDocs.filter(
    (document) => (document.documentPriority ?? "secondary") === "primary",
  );
  const secondaryDocs = primaryEligibleClassifiedDocs.filter(
    (document) => (document.documentPriority ?? "secondary") !== "primary",
  );
  const hasPrimaryDpgf = primaryDocs.some((document) => document.detectedCategory === "dpgf");
  const hasPrimaryCctp = primaryDocs.some((document) => document.detectedCategory === "cctp");
  const classifiedDpgfCount = primaryEligibleClassifiedDocs.filter(
    (document) => document.detectedCategory === "dpgf",
  ).length;
  const classifiedCctpCount = primaryEligibleClassifiedDocs.filter(
    (document) => document.detectedCategory === "cctp",
  ).length;
  const secondaryDpgfCount = secondaryDocs.filter(
    (document) => document.detectedCategory === "dpgf",
  ).length;
  const secondaryCctpCount = secondaryDocs.filter(
    (document) => document.detectedCategory === "cctp",
  ).length;
  const docsByCategory = new Map<typeof classifiedDocs[number]["detectedCategory"], typeof classifiedDocs>();
  for (const document of classifiedDocs) {
    const list = docsByCategory.get(document.detectedCategory) ?? [];
    docsByCategory.set(document.detectedCategory, [...list, document]);
  }
  const sortedCategories = [...docsByCategory.keys()].sort(categorySort);
  const classifiedCount = classifiedDocs.length;
  const reviewCount = reviewDocs.length;
  const processingCount = processingDocs.length;
  const totalCount = documents.length;
  const classifiedPct = totalCount > 0 ? (classifiedCount / totalCount) * 100 : 0;
  const reviewPct = totalCount > 0 ? (reviewCount / totalCount) * 100 : 0;
  const processingPct = totalCount > 0 ? (processingCount / totalCount) * 100 : 0;
  const progressLegend = [
    classifiedCount > 0 ? `${classifiedCount} valide${classifiedCount > 1 ? "s" : ""}` : null,
    reviewCount > 0 ? `${reviewCount} à confirmer` : null,
    processingCount > 0 ? `${processingCount} en cours` : null,
  ]
    .filter(Boolean)
    .join(", ");
  const lowerPanelSummary =
    card.kind === "review"
      ? reviewCount > 1
        ? `${reviewCount - 1} autre${reviewCount - 1 > 1 ? "s" : ""} pièce${reviewCount - 1 > 1 ? "s" : ""} à confirmer après la pièce active`
        : "Détail de la pièce active à confirmer"
      : card.kind === "primary"
        ? `${classifiedDpgfCount > 0 ? `${classifiedDpgfCount} DPGF` : ""}${classifiedDpgfCount > 0 && classifiedCctpCount > 0 ? " / " : ""}${classifiedCctpCount > 0 ? `${classifiedCctpCount} CCTP` : ""} à arbitrer`
      : card.kind === "missing"
        ? `${classifiedCount} pièce${classifiedCount > 1 ? "s" : ""} déjà reçue${classifiedCount > 1 ? "s" : ""}`
      : `${classifiedCount} document${classifiedCount > 1 ? "s" : ""} valide${classifiedCount > 1 ? "s" : ""}`;
  const showMissingLowerPanel = card.kind === "missing" && sortedCategories.length > 0;
  const showPrimaryLowerPanel =
    card.kind === "primary" &&
    sortedCategories.some((category) => category === "dpgf" || category === "cctp");
  const priorityAlerts = [
    ...(classifiedDpgfCount > 0 && !hasPrimaryDpgf
      ? [buildMissingPrimaryIllustrationItem({ category: "dpgf", count: classifiedDpgfCount })]
      : []),
    ...(classifiedCctpCount > 0 && !hasPrimaryCctp
      ? [buildMissingPrimaryIllustrationItem({ category: "cctp", count: classifiedCctpCount })]
      : []),
  ];
  const nonPriorityEligibleClassifiedDocs = classifiedDocs.filter(
    (document) => !isAffaireIntakePrimaryEligibleKind(document.detectedCategory),
  );
  const validatedContextItems = [
    ...primaryDocs.map((document) => buildValidatedIllustrationItem(document)),
    ...priorityAlerts,
    ...nonPriorityEligibleClassifiedDocs.map((document) => buildValidatedIllustrationItem(document)),
    ...(hasPrimaryDpgf && secondaryDpgfCount > 0
      ? [buildComplementarySummaryIllustrationItem({ category: "dpgf", count: secondaryDpgfCount })]
      : []),
    ...(hasPrimaryCctp && secondaryCctpCount > 0
      ? [buildComplementarySummaryIllustrationItem({ category: "cctp", count: secondaryCctpCount })]
      : []),
  ];
  const visibleValidatedContextItems = validatedContextItems.slice(0, MAX_HERO_VALIDATED_ITEMS);
  const hiddenValidatedCount = validatedContextItems
    .slice(MAX_HERO_VALIDATED_ITEMS)
    .reduce((total, item) => total + (item.representedCount ?? 0), 0);
  const validatedOverflowItem =
    hiddenValidatedCount > 0 ? buildValidatedOverflowIllustrationItem(hiddenValidatedCount) : null;
  const visibleMissingItems = (intakeWorkspace?.missingPieces ?? [])
    .slice(0, MAX_HERO_MISSING_ITEMS)
    .map((piece) => buildMissingIllustrationItem(piece));
  const hiddenMissingCount = Math.max(
    0,
    (intakeWorkspace?.missingPieces?.length ?? 0) - visibleMissingItems.length,
  );
  const missingOverflowItem =
    hiddenMissingCount > 0 ? buildMissingOverflowIllustrationItem(hiddenMissingCount) : null;
  const visibleValidatedCount = visibleValidatedContextItems.reduce(
    (total, item) => total + (item.representedCount ?? 0),
    0,
  );
  const reviewAdditionalCount = Math.max(0, reviewCount - 1);
  const showReviewContextSection =
    card.kind === "review" &&
    reviewAdditionalCount === 0 &&
    classifiedCount > visibleValidatedCount;
  const showReviewLowerPanel =
    card.kind === "review" && (reviewAdditionalCount > 0 || showReviewContextSection);
  const showContextLowerPanel =
    card.kind !== "review" &&
    card.kind !== "missing" &&
    card.kind !== "primary" &&
    // The document cards also carry import controls, even if the hero lists every file.
    ((card.kind === "structure" && card.action.key === "manual-estimate" && sortedCategories.length > 0) ||
      evidence.length > 0 ||
      classifiedCount > visibleValidatedCount ||
      reviewCount > 0 ||
      processingCount > 0);
  const showLowerPanel =
    card.kind === "missing"
      ? showMissingLowerPanel
      : card.kind === "primary"
        ? showPrimaryLowerPanel
        : card.kind === "review"
          ? showReviewLowerPanel
          : showContextLowerPanel;

  const stateToneClassName =
    card.kind === "review"
      ? "border-warning-border bg-warning-light"
      : card.kind === "primary"
        ? "border-warning-border bg-warning-subtle"
      : card.kind === "missing"
        ? "border-danger/20 bg-error-light"
        : card.kind === "brief"
          ? card.readinessStatus === "not_ready"
            ? "border-warning-border bg-warning-subtle"
            : "border-info-border bg-info-subtle"
          : card.kind === "structure"
            ? "border-info-border bg-info-subtle"
            : "border-success-border bg-success-subtle";
  const illustrationItems: IllustrationItem[] = [
    ...visibleValidatedContextItems,
    ...(validatedOverflowItem ? [validatedOverflowItem] : []),
    ...(card.kind === "missing" ? visibleMissingItems : []),
    ...(card.kind === "missing" && missingOverflowItem ? [missingOverflowItem] : []),
  ];
  const reviewStoryCategories =
    card.kind === "review"
      ? getReviewProbableCategories(reviewDocs[0] ?? null)
      : [];
  const reviewEvidenceHints =
    card.kind === "review"
      ? getReviewEvidenceHints(reviewDocs[0] ?? null, intakeWorkspace?.missingPieces ?? [])
      : [];
  const reviewPrimaryIllustrationItem =
    card.kind === "review" && reviewDocs[0]
      ? ({
          key: reviewDocs[0].documentId,
          title: reviewDocs[0].fileName,
          subtitle: getCategoryIllustrationLabel(reviewDocs[0].detectedCategory),
          isMissing: false,
          ...getFileIllustrationTone(reviewDocs[0].fileName),
        } satisfies IllustrationItem)
      : null;
  const activeReviewCategory = reviewPreviewCategory ?? selectedReviewCategory;
  const stateWhyContent = card.kind === "review" ? null : getStateWhyContent(card);
  const reviewMissingIllustrationItems =
    card.kind === "review"
      ? (intakeWorkspace?.missingPieces ?? [])
          .slice(0, MAX_HERO_MISSING_ITEMS)
          .map((piece) => buildMissingIllustrationItem(piece, "review_context"))
      : [];
  const reviewHiddenMissingCount =
    card.kind === "review"
      ? Math.max(0, (intakeWorkspace?.missingPieces?.length ?? 0) - reviewMissingIllustrationItems.length)
      : 0;
  const reviewMissingOverflowItem =
    card.kind === "review" && reviewHiddenMissingCount > 0
      ? buildMissingOverflowIllustrationItem(reviewHiddenMissingCount)
      : null;
  const reviewOverflowItem =
    card.kind === "review" && reviewDocs.length > 1
      ? buildReviewOverflowIllustrationItem(reviewDocs.length - 1)
      : null;
  const reviewValidatedIllustrationItems = [
    ...visibleValidatedContextItems,
    ...(validatedOverflowItem ? [validatedOverflowItem] : []),
  ];
  const handleSelectReviewCategory = (category: string) => {
    setSelectedReviewCategory(category);
    setReviewActionError(null);
  };
  const handleConfirmReviewCategory = () => {
    const reviewDocument = reviewDocs[0];
    if (!reviewDocument || !selectedReviewCategory) {
      return;
    }

    setReviewActionError(null);
    startReviewActionTransition(async () => {
      try {
        await reclassifyAffaireDocument({
          projectId,
          documentId: reviewDocument.documentId,
          category: selectedReviewCategory as "dpgf" | "plans" | "cctp" | "bpu_dqe" | "annexes" | "emails" | "a_classer",
        });
        // The classification re-renders the page in its own response (TI-722: no refresh after it).
      } catch {
        setReviewActionError("Impossible de reclasser ici. Utilisez Reclasser dans le dossier.");
      } finally {
        setSelectedReviewCategory(null);
      }
    });
  };

  return (
    <div className="mt-4">
      <div className="relative overflow-hidden rounded-card border border-[#d5c6af] bg-[#e8dcc9] p-4 sm:p-6">
        <div className="relative overflow-hidden rounded-card border-2 border-dashed border-white/45 bg-foreground shadow-[0_24px_60px_rgba(15,23,42,0.28)]">
          <div
            className="absolute inset-0 opacity-45"
            style={{
              backgroundImage:
                "linear-gradient(rgba(255,255,255,0.24) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.24) 1px, transparent 1px)",
              backgroundSize: "24px 24px",
            }}
          />
          <svg
            viewBox="0 0 800 600"
            className={`absolute inset-0 h-full w-full ${card.kind === "review" ? "text-white/7" : "text-white/12"}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M140 90h480v330H140z" />
            <path d="M230 150h160v140H230z" />
            <path d="M420 150h170" />
            <path d="M420 220h170" />
            <path d="M420 290c38 0 66 10 84 30" />
            <path d="M230 390h360" />
            <path d="M230 460h240" />
            <path d="M200 140v320" />
            <path d="M640 120v290" />
            <path d="M280 120v-28" />
            <path d="M560 120v-28" />
          </svg>

          <div className="relative z-10 p-4 sm:p-6">
            {card.kind === "review" ? (
              <div className="mb-6 flex flex-col items-center">
                <div className="flex flex-wrap items-start justify-center gap-4 sm:gap-4">
                  {reviewValidatedIllustrationItems.map((item) => (
                    <div
                      key={item.key}
                      className={`relative mt-1 w-[9rem] rounded-card border px-4 py-4 shadow-[0_16px_40px_rgba(15,23,42,0.14)] backdrop-blur-sm transition-transform ${item.frame}`}
                      style={{ transform: "rotate(-2deg)" }}
                    >
                      <div className={`text-micro font-bold uppercase tracking-widest ${item.accent}`}>
                        {item.label}
                      </div>
                      <p className="mt-2 line-clamp-2 break-all text-sm font-semibold text-foreground" title={item.title}>
                        {item.title}
                      </p>
                      {item.subtitle ? (
                        <p className="mt-1 text-xs text-muted-foreground">{item.subtitle}</p>
                      ) : null}
                    </div>
                  ))}
                  <div className="flex flex-col items-center">
                    {(reviewPrimaryIllustrationItem ? [reviewPrimaryIllustrationItem] : []).map((item) => (
                      <div
                        key={item.key}
                        className={`relative w-[9rem] rounded-card border px-4 py-4 shadow-[0_16px_40px_rgba(15,23,42,0.14)] backdrop-blur-sm transition-transform ${item.frame}`}
                        style={{ transform: "rotate(-2deg)" }}
                      >
                        <div className={`text-micro font-bold uppercase tracking-widest ${item.accent}`}>
                          {item.label}
                        </div>
                        <p className="mt-2 line-clamp-2 break-all text-sm font-semibold text-foreground" title={item.title}>
                          {item.title}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">{item.subtitle}</p>
                        {reviewDocs[0]?.driveSource && (
                          <a
                            href={reviewDocs[0].driveSource.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={`Ouvrir ${reviewDocs[0].fileName} dans Google Drive`}
                            className="mt-2 inline-block text-xs font-medium text-primary underline"
                          >
                            Ouvrir dans Drive
                          </a>
                        )}
                      </div>
                    ))}
                    <div className="mt-4 flex h-8 w-px flex-col items-center justify-center bg-white/30">
                      <span className="inline-flex h-2 w-2 rounded-full bg-surface/60" />
                    </div>
                    <div className="mt-1 flex w-full justify-center">
                      <div className="inline-flex items-center gap-2 rounded-full border border-white/35 bg-white/12 px-4 py-2 text-center text-sm font-medium text-white/92 backdrop-blur-sm">
                        <span>TIMAX hésite entre</span>
                        <Popover openOnHover>
                          <PopoverTrigger
                            aria-label="Pourquoi TIMAX hésite"
                            className={WHY_TRIGGER_CLASS}
                          >
                            <CircleHelpIcon aria-hidden="true" size={11} />
                          </PopoverTrigger>
                          <PopoverContent side="right" className="w-72 max-w-[calc(100vw-2rem)]">
                          <div className="space-y-2">
                            <p className="text-xs leading-reading text-foreground-secondary">
                              TIMAX hésite car le document ne contient pas assez d&apos;indices pour trancher automatiquement.
                            </p>
                            {reviewEvidenceHints.length > 0 ? (
                              <div className="flex flex-wrap gap-2">
                                {reviewEvidenceHints.map((hint) => (
                                  <span
                                    key={hint}
                                    className="rounded-full border border-border bg-surface-subtle px-2 py-1 text-micro font-medium text-muted-foreground"
                                  >
                                    {hint}
                                  </span>
                                ))}
                              </div>
                            ) : null}
                          </div>
                          </PopoverContent>
                        </Popover>
                      </div>
                    </div>
                    <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                      {reviewStoryCategories.map((category, index) => {
                        const secondaryBadge = getReviewChoiceSecondaryBadge({
                          category,
                          hasPrimaryDpgf,
                          hasPrimaryCctp,
                        });

                        return (
                          <button
                            key={category}
                            type="button"
                            onClick={() => handleSelectReviewCategory(category)}
                            onMouseEnter={() => setReviewPreviewCategory(category)}
                            onFocus={() => setReviewPreviewCategory(category)}
                            onMouseLeave={() => setReviewPreviewCategory(null)}
                            onBlur={() => setReviewPreviewCategory(null)}
                            disabled={isReviewActionPending}
                            className={`inline-flex cursor-pointer items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium shadow-sm transition-all ${
                              selectedReviewCategory === category
                                ? "border-primary bg-primary text-white"
                                : "border-white/35 bg-surface/92 text-foreground-secondary hover:-translate-y-0.5 hover:bg-surface"
                            } ${isReviewActionPending ? "cursor-progress opacity-80" : ""}`}
                          >
                            <span className={selectedReviewCategory === category ? "text-white" : "text-primary"}>
                              {getCategoryStoryIcon(category)}
                            </span>
                            <span>{getReviewChoiceLabel(category)}</span>
                            {index === 0 ? (
                              <span className="rounded-full bg-warning/15 px-2 py-1 text-micro font-semibold text-warning">
                                Probable
                              </span>
                            ) : null}
                            {secondaryBadge ? (
                              <span
                                className={`rounded-full px-2 py-1 text-micro font-semibold ${
                                  selectedReviewCategory === category
                                    ? "bg-white/18 text-white"
                                    : "bg-muted text-muted-foreground"
                                }`}
                              >
                                {secondaryBadge}
                              </span>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                    <div
                      className={`relative mt-4 flex w-full justify-center ${
                        activeReviewCategory ? "mb-6 min-h-[3.5rem]" : ""
                      }`}
                    >
                      {activeReviewCategory ? (
                        <div className="pointer-events-none absolute left-1/2 top-0 z-10 w-max max-w-[min(90vw,42rem)] -translate-x-1/2 rounded-full border border-white/25 bg-white/10 px-4 py-2 text-center text-sm font-medium text-sky-50/96 backdrop-blur-sm">
                          {getReviewChoiceConsequence({
                            category: activeReviewCategory,
                            hasPrimaryDpgf,
                            hasPrimaryCctp,
                          })}
                        </div>
                      ) : null}
                    </div>
                    {selectedReviewCategory ? (
                      <div className={`flex justify-center ${activeReviewCategory ? "mt-12" : "mt-4"}`}>
                        <button
                          type="button"
                          onClick={handleConfirmReviewCategory}
                          disabled={isReviewActionPending}
                          className={buttonVariants({ variant: "primary", size: "md" })}
                        >
                          {isReviewActionPending ? "Confirmation…" : "Confirmer la catégorie"}
                        </button>
                      </div>
                    ) : null}
                    {reviewActionError ? (
                      <p className="mt-4 text-sm font-medium text-amber-100">{reviewActionError}</p>
                    ) : null}
                  </div>
                  {reviewOverflowItem ? (
                    <div
                      key={reviewOverflowItem.key}
                      className={`relative mt-1 w-[9rem] rounded-card border px-4 py-4 shadow-[0_16px_40px_rgba(15,23,42,0.14)] backdrop-blur-sm transition-transform ${reviewOverflowItem.frame}`}
                      style={{ transform: "rotate(2deg)" }}
                    >
                      <div className={`text-micro font-bold uppercase tracking-widest ${reviewOverflowItem.accent}`}>
                        {reviewOverflowItem.label}
                      </div>
                      <p className="mt-2 text-sm font-semibold text-foreground">
                        {reviewOverflowItem.title}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">{reviewOverflowItem.subtitle}</p>
                    </div>
                  ) : null}
                  {reviewMissingIllustrationItems.map((item) => (
                    <div
                      key={item.key}
                      className={`relative mt-2 w-[8rem] rounded-card border px-4 py-2 opacity-90 shadow-[0_12px_28px_rgba(15,23,42,0.12)] backdrop-blur-sm transition-transform ${item.frame}`}
                      style={{ transform: "rotate(2deg)" }}
                    >
                      <div className={`text-micro font-bold uppercase tracking-widest ${item.accent}`}>
                        {item.label}
                      </div>
                      {item.severityLabel ? (
                        <div
                          className={`mt-4 inline-flex rounded-full border px-2 py-1 text-micro font-semibold ${item.severityToneClassName}`}
                        >
                          {item.severityLabel}
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {reviewMissingOverflowItem ? (
                    <div
                      key={reviewMissingOverflowItem.key}
                      className={`relative mt-2 w-[8rem] rounded-card border px-4 py-2 opacity-90 shadow-[0_12px_28px_rgba(15,23,42,0.12)] backdrop-blur-sm transition-transform ${reviewMissingOverflowItem.frame}`}
                      style={{ transform: "rotate(2deg)" }}
                    >
                      <div className={`text-micro font-bold uppercase tracking-widest ${reviewMissingOverflowItem.accent}`}>
                        {reviewMissingOverflowItem.label}
                      </div>
                      <p className="mt-2 text-sm font-semibold text-foreground">
                        {reviewMissingOverflowItem.title}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">{reviewMissingOverflowItem.subtitle}</p>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : illustrationItems.length > 0 ? (
              <div className="mb-6 flex flex-col items-center">
                <div className="mb-4 flex flex-wrap items-center justify-center gap-4 sm:gap-4">
                  {illustrationItems.map((item, index) => (
                    <div
                      key={item.key}
                      className={`relative w-[8.5rem] rounded-card border px-4 py-4 shadow-[0_16px_40px_rgba(15,23,42,0.14)] backdrop-blur-sm transition-transform ${item.frame}`}
                      style={{ transform: `rotate(${index % 2 === 0 ? "-2deg" : "2deg"})` }}
                    >
                      <div className={`text-micro font-bold uppercase tracking-widest ${item.accent}`}>
                        {item.label}
                      </div>
                      {!(card.kind === "missing" && item.isMissing) ? (
                        <>
                          <p className="mt-2 line-clamp-2 break-all text-sm font-semibold text-foreground" title={item.title}>
                            {item.title}
                          </p>
                          {item.subtitle ? (
                            <p className="mt-1 text-xs text-muted-foreground">{item.subtitle}</p>
                          ) : null}
                        </>
                      ) : null}
                      {card.kind === "missing" && item.isMissing && item.severityLabel ? (
                        <div
                          className={`mt-2 inline-flex rounded-full border px-2 py-1 text-micro font-semibold ${item.severityToneClassName}`}
                        >
                          {item.severityLabel}
                        </div>
                      ) : null}
                      {card.kind === "missing" && item.isMissing ? (
                        <button
                          type="button"
                          onClick={onOpenIntakeUpload}
                          className="mt-4 inline-flex cursor-pointer items-center rounded-control border border-primary/18 bg-primary/8 px-2 py-1 text-xs font-semibold text-primary transition-colors hover:bg-primary/14"
                          aria-label={`Ajouter ${item.title}`}
                        >
                          Ajouter
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>

                {card.kind === "missing" ? (
                  null
                ) : (
                  <>
                    <div className="mt-1 flex w-full justify-center">
                      <div className="inline-flex items-center gap-2 rounded-full border border-white/35 bg-white/12 px-4 py-2 text-center text-sm font-medium text-white/92 backdrop-blur-sm">
                        <span>{getStateHeroBadgeLabel(card)}</span>
                        {stateWhyContent ? (
                          <Popover openOnHover>
                            <PopoverTrigger
                              aria-label={`Pourquoi ${getStateHeroBadgeLabel(card)}`}
                              className={WHY_TRIGGER_CLASS}
                            >
                              <CircleHelpIcon aria-hidden="true" size={11} />
                            </PopoverTrigger>
                            <PopoverContent side="right" className="w-72 max-w-[calc(100vw-2rem)]">
                            <div className="space-y-2">
                              <p className="text-xs leading-reading text-foreground-secondary">
                                {stateWhyContent.title}
                              </p>
                              {stateWhyContent.hints.length > 0 ? (
                                <div className="flex flex-wrap gap-2">
                                  {stateWhyContent.hints.map((hint) => (
                                    <span
                                      key={hint}
                                      className="rounded-full border border-border bg-surface-subtle px-2 py-1 text-micro font-medium text-muted-foreground"
                                    >
                                      {hint}
                                    </span>
                                  ))}
                                </div>
                              ) : null}
                            </div>
                            </PopoverContent>
                          </Popover>
                        ) : null}
                      </div>
                    </div>
                    {card.facts.length > 0 ? (
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                        {card.facts.map((fact) => (
                          <ResultFactPill key={fact} label={fact} />
                        ))}
                      </div>
                    ) : null}
                    <div className="mt-4 rounded-full border border-white/25 bg-white/10 px-4 py-2 text-center text-sm font-medium text-sky-50/96 backdrop-blur-sm">
                      {card.message}
                    </div>
                    {card.action && !hidePrimaryAction ? (
                      <div className="mt-4 flex justify-center">
                        <ActionButton action={card.action} onExecuteSuggestion={onExecuteSuggestion} />
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}

            {showLowerPanel ? (
            <div className="rounded-card border border-white/55 bg-surface/96 p-6 shadow-[0_20px_50px_rgba(15,23,42,0.14)] backdrop-blur-md">
              <div className="mb-4 flex items-start justify-between gap-4">
                <div>
                  <h3 className="text-sm font-semibold text-foreground">
                    {card.kind === "missing"
                      ? "Pièces déjà reçues"
                      : card.kind === "primary"
                        ? "Choix principal"
                      : card.kind === "review"
                        ? reviewAdditionalCount > 0
                          ? "Autres pièces à confirmer"
                          : "Pièce à confirmer"
                        : "Dossier de consultation"}
                  </h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {totalCount > 0 ? lowerPanelSummary : card.message}
                  </p>
                </div>
                {reviewCount > 0 ? (
                  <div className="inline-flex items-center gap-2 rounded-control px-2 py-1 text-xs font-medium text-muted-foreground">
                    <FunnelIcon aria-hidden="true" size={12} />
                    À revoir ({reviewCount})
                  </div>
                ) : null}
              </div>

              {totalCount > 0 && card.kind !== "review" && card.kind !== "missing" && card.kind !== "primary" ? (
                <div className="mb-4">
                  <div
                    className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
                    role="progressbar"
                    aria-valuenow={classifiedCount}
                    aria-valuemin={0}
                    aria-valuemax={totalCount}
                    aria-label={`Triage : ${progressLegend}`}
                  >
                    {classifiedPct > 0 ? (
                      <div className="h-full bg-success transition-all duration-500" style={{ width: `${classifiedPct}%` }} />
                    ) : null}
                    {reviewPct > 0 ? (
                      <div className="h-full bg-warning transition-all duration-500" style={{ width: `${reviewPct}%` }} />
                    ) : null}
                    {processingPct > 0 ? (
                      <div className="h-full bg-primary transition-all duration-500" style={{ width: `${processingPct}%` }} />
                    ) : null}
                  </div>
                  <p className="mt-2 text-xs text-muted-foreground">{progressLegend}</p>
                </div>
              ) : null}

              {card.kind === "review" ? (
                <div className="space-y-4">
                  <section aria-label={reviewAdditionalCount > 0 ? "Autres pièces à confirmer" : "Pièce active à confirmer"}>
                    <div className="space-y-2">
                      {(reviewAdditionalCount > 0 ? reviewDocs.slice(1, 3) : reviewDocs.slice(0, 1)).map((document) => (
                        <IntakeDocumentCard
                          key={document.documentId}
                          document={document}
                          projectId={projectId}
                          onReclassified={() => undefined}
                        />
                      ))}
                      {reviewAdditionalCount > 2 ? (
                        <div className="rounded-control border border-warning/20 bg-warning-subtle px-4 py-2 text-sm text-muted-foreground">
                          {reviewAdditionalCount - 2} autre{reviewAdditionalCount - 2 > 1 ? "s" : ""} pièce{reviewAdditionalCount - 2 > 1 ? "s" : ""} à confirmer dans le dossier.
                        </div>
                      ) : null}
                    </div>
                  </section>

                  {showReviewContextSection ? (
                    <section aria-label="Contexte déjà classé">
                      <div className="mb-2 flex items-center gap-2">
                        <CircleCheckBigIcon className="shrink-0 text-success" aria-hidden="true" size={16} />
                        <h4 className="text-xs font-semibold text-success">Contexte déjà classé</h4>
                        <Badge variant="success">{classifiedCount}</Badge>
                      </div>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {sortedCategories.map((category) => (
                          <IntakeCategoryCard
                            key={category}
                            category={category}
                            documents={docsByCategory.get(category) ?? []}
                            projectId={projectId}
                            onReclassified={() => undefined}
                            dpgfAlreadyImported={category === "dpgf" ? dpgfImported : undefined}
                            onBridgeDpgfImport={category === "dpgf" ? onImportDpgf : undefined}
                            plansSynced={category === "plans" ? plansSynced : undefined}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}
                </div>
              ) : null}

              {card.kind === "missing" ? (
                <div className="space-y-4">
                  {sortedCategories.length > 0 ? (
                    <section aria-label="Pièces déjà reçues">
                      <div className="mb-2 flex items-center gap-2">
                        <CircleCheckBigIcon className="shrink-0 text-success" aria-hidden="true" size={16} />
                        <h4 className="text-xs font-semibold text-success">Déjà dans le dossier</h4>
                        <Badge variant="success">{classifiedCount}</Badge>
                      </div>
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        {sortedCategories.map((category) => (
                          <IntakeCategoryCard
                            key={category}
                            category={category}
                            documents={docsByCategory.get(category) ?? []}
                            projectId={projectId}
                            onReclassified={() => undefined}
                            dpgfAlreadyImported={category === "dpgf" ? dpgfImported : undefined}
                            onBridgeDpgfImport={category === "dpgf" ? onImportDpgf : undefined}
                            plansSynced={category === "plans" ? plansSynced : undefined}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}
                </div>
              ) : null}

              {card.kind === "primary" ? (
                <div className="space-y-4">
                  <section aria-label="Choix principal">
                    <div className="mb-2 flex items-center gap-2">
                      <CircleAlertIcon className="shrink-0 text-warning" aria-hidden="true" size={16} />
                      <h4 className="text-xs font-semibold text-warning">Choisir le document principal</h4>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {sortedCategories
                        .filter((category) => category === "dpgf" || category === "cctp")
                        .map((category) => (
                          <IntakeCategoryCard
                            key={category}
                            category={category}
                            documents={docsByCategory.get(category) ?? []}
                            projectId={projectId}
                            onReclassified={() => undefined}
                            dpgfAlreadyImported={category === "dpgf" ? dpgfImported : undefined}
                            onBridgeDpgfImport={category === "dpgf" ? onImportDpgf : undefined}
                          />
                        ))}
                    </div>
                  </section>
                </div>
              ) : null}

              {card.kind === "brief" || card.kind === "structure" || card.kind === "plans" ? (
                <div className="space-y-4">
                  {sortedCategories.length > 0 ? (
                    <section aria-label="Documents classés par catégorie">
                      <div className="mb-2 flex items-center gap-2">
                        <CircleCheckBigIcon className="shrink-0 text-success" aria-hidden="true" size={16} />
                        <h4 className="text-xs font-semibold text-success">Valides</h4>
                        <Badge variant="success">{classifiedCount}</Badge>
                      </div>
                      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3">
                        {sortedCategories.map((category) => (
                          <IntakeCategoryCard
                            key={category}
                            category={category}
                            documents={docsByCategory.get(category) ?? []}
                            projectId={projectId}
                            onReclassified={() => undefined}
                            dpgfAlreadyImported={category === "dpgf" ? dpgfImported : undefined}
                            onBridgeDpgfImport={category === "dpgf" ? onImportDpgf : undefined}
                            plansSynced={category === "plans" ? plansSynced : undefined}
                          />
                        ))}
                      </div>
                    </section>
                  ) : null}

                  <div className={`rounded-card border px-4 py-4 ${stateToneClassName}`}>
                    <div className="min-w-0">
                      <h4 className="text-base font-semibold text-foreground">{card.title}</h4>
                      <p className="mt-1 text-sm leading-normal text-foreground-secondary">{card.message}</p>
                      {evidence.length > 0 ? (
                        <ul className="mt-4 grid gap-2">
                          {evidence.map((line) => (
                            <li key={line} className="text-sm text-foreground-secondary">
                              {line}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  </div>
                </div>
              ) : null}

              {totalCount > 0 &&
              reviewCount === 0 &&
              processingCount === 0 &&
              card.kind !== "missing" &&
              card.kind !== "primary" &&
              (intakeWorkspace?.missingPieces.length ?? 0) === 0 ? (
                <div className="mt-4 flex items-center gap-2 rounded-control border border-success/20 bg-success/5 px-4 py-2 text-sm text-success">
                  <CircleCheckBigIcon className="shrink-0" aria-hidden="true" size={16} />
                  Triage termine — Tous les documents sont validés.
                </div>
              ) : null}
              {totalCount > 0 && (reviewCount > 0 || processingCount > 0) ? (
                <div className="mt-4 flex items-center gap-2 rounded-control border border-border bg-surface-subtle px-4 py-2 text-sm text-muted-foreground">
                  <CircleAlertIcon className="shrink-0" aria-hidden="true" size={16} />
                  {card.kind === "review"
                    ? `${reviewCount + processingCount} document${reviewCount + processingCount > 1 ? "s" : ""} à revoir dans le dossier.`
                    : `Triage en cours — ${reviewCount + processingCount} document${reviewCount + processingCount > 1 ? "s" : ""} restent à confirmer.`}
                </div>
              ) : null}
            </div>
            ) : null}
          </div>
        </div>

        <div className="pointer-events-none absolute right-1 top-5 z-20 h-6 w-28 rotate-45 rounded-tag border border-orange-500 bg-orange-400 px-1 py-1 opacity-90 shadow-lg sm:right-5 sm:top-10 sm:h-8 sm:w-44">
          <div className="h-px w-full bg-orange-200 sm:h-[2px]" />
          <div className="mt-1 flex justify-between px-2">
            {Array.from({ length: 8 }).map((_, index) => (
              <div key={`ruler-result-${index}`} className="h-2 w-px bg-orange-200 sm:h-3 sm:w-[2px]" />
            ))}
          </div>
          <div className="mt-1 h-px w-full bg-orange-200 sm:h-[2px]" />
        </div>

        <div className="pointer-events-none absolute bottom-7 left-2 z-20 flex h-4 w-24 -rotate-12 items-center rounded-full border border-yellow-500 bg-yellow-400 shadow-lg sm:bottom-10 sm:left-6 sm:h-5 sm:w-40">
          <div className="h-full w-4 rounded-l-full bg-slate-800 sm:w-6" />
          <div className="absolute top-[1px] h-px w-full bg-yellow-600/50 sm:top-[2px] sm:h-[2px]" />
          <div className="absolute bottom-[1px] h-px w-full bg-yellow-600/50 sm:bottom-[2px] sm:h-[2px]" />
          <div className="ml-auto h-full w-4 rounded-r-full border-l border-yellow-500 bg-pink-400 sm:w-6" />
        </div>
      </div>
    </div>
  );
}

export function AffaireFlowHierarchyPanel(
  props: Readonly<AffaireFlowHierarchyPanelProps>,
) {
  const model = buildAffaireFlowPanelModel(props);
  const manualEstimateHref = buildManualEstimateHref({
    projectId: props.projectId,
    currentVersion: props.currentVersion,
  });
  const isPreparationCard = model.heroState === "plans" && model.primaryAction?.kind === "suggestion" && model.primaryAction.suggestion.intent === "analyze_plans";
  const isStandalonePreparationCard = isPreparationCard && props.preparationIsNextStep && (props.intakeWorkspace?.documents ?? []).every((document) => document.detectedCategory === "plans");
  const readinessBadge = getHubReadinessBadge({
    hubReadiness: props.hubReadiness ?? null,
    fallback: model.readinessLevel,
  });
  const handleOpenIntakeUpload = () => {
    dispatchCockpitOpenSurface({
      projectId: props.projectId,
      actionId: "flow-empty-upload",
      surfaceId: "intake-upload",
      triggerFilePicker: true,
    });
  };

  const followUps = (
    <>
      {!model.resultCard && model.primaryAction && !(props.hidePreparationAction && isPreparationCard) ? (
        <div className="mt-4 rounded-card border border-primary/15 bg-primary/5 p-4">
          <p className="text-sm font-medium text-foreground-secondary">
            Continuez depuis l&apos;affaire avec une action dominante, puis ouvrez d&apos;autres
            surfaces seulement si le contexte l&apos;exige.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-4">
            <ActionButton
              action={model.primaryAction}
              onExecuteSuggestion={props.onExecuteSuggestion}
            />
            <p className="text-xs leading-reading text-muted-foreground">
              {model.primaryAction.description}
            </p>
          </div>
        </div>
      ) : null}

      {model.blockers.length > 0 ? (
        <div className="mt-4 rounded-card border border-warning/20 bg-warning/6 p-4">
          <h3 className="text-sm font-semibold text-foreground">Blocages à traiter</h3>
          <ul className="mt-4 grid gap-2 md:grid-cols-2">
            {model.blockers.map((blocker) => (
              <li
                key={blocker}
                className="rounded-card border border-white/80 bg-surface/85 px-4 py-2 text-sm text-muted-foreground"
              >
                {blocker}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {model.aides.length > 0 ? (
        <div className="mt-4 rounded-card border border-border bg-surface p-4">
          <h3 className="text-sm font-semibold text-foreground">
            Outils utiles si besoin
          </h3>
          <p className="mt-1 text-sm leading-normal text-muted-foreground">
            Ces aides restent secondaires. Ouvrez-les seulement si elles accelerent une décision ou
            une préparation utile maintenant.
          </p>
          <div className="mt-4 flex flex-wrap gap-4">
            {model.aides.map((action) => (
              <ActionButton
                key={action.key}
                action={action}
                onExecuteSuggestion={props.onExecuteSuggestion}
              />
            ))}
          </div>
        </div>
      ) : null}

    </>
  );
  const hasFollowUps =
    (!model.resultCard && Boolean(model.primaryAction) && !(props.hidePreparationAction && isPreparationCard)) ||
    model.blockers.length > 0 ||
    model.aides.length > 0;

  if (model.showEmptyUploadCard) {
    return (
      <AffaireEmptyDossierStep projectId={props.projectId} manualEstimateHref={manualEstimateHref}>
        {hasFollowUps ? followUps : null}
      </AffaireEmptyDossierStep>
    );
  }

  return (
    <section className="rounded-card border border-border bg-[linear-gradient(180deg,rgba(248,250,252,0.98),rgba(255,255,255,0.96))] p-4">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-widest text-muted-foreground">
            Prochaine étape
          </p>
          {model.resultCard ? null : (
            <>
              <h2 className="mt-2 text-base font-semibold text-foreground text-balance">
                {model.title}
              </h2>
              <p className="mt-1 text-sm leading-normal text-muted-foreground">{model.summary}</p>
            </>
          )}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Badge variant={model.statusVariant} dot>
            {model.statusLabel}
          </Badge>
          {!isStandalonePreparationCard && <Badge variant={readinessBadge.variant} dot>
            {readinessBadge.label}
          </Badge>}
        </div>
      </div>

      {model.resultCard ? (
        <ResultCard
          projectId={props.projectId}
          card={model.resultCard}
          hidePrimaryAction={props.hidePreparationAction && isPreparationCard}
          intakeWorkspace={props.intakeWorkspace}
          dpgfImported={isDpgfSourceImported(props.dpgfSource)}
          plansSynced={(props.plansSummary?.planSetCount ?? 0) > 0}
          onImportDpgf={props.onImportDpgf}
          onOpenIntakeUpload={handleOpenIntakeUpload}
          onExecuteSuggestion={props.onExecuteSuggestion}
        />
      ) : null}

      {followUps}
    </section>
  );
}
