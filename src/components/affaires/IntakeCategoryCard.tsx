"use client";

import { useState } from "react";

import { dossierLabels, isDocumentUse, type DossierCategory } from "@/lib/affaires/document-triage";
import { isAffaireIntakePrimaryEligibleKind } from "@/lib/affaires/intake";
import { Badge } from "@/components/ui/badge";
import { IntakeDocumentCard, type IntakeDocumentData } from "./IntakeDocumentCard";
import { CalendarDaysIcon, ClipboardListIcon, CalculatorIcon, ChevronDownIcon, CircleAlertIcon, DownloadIcon, FileIcon, FileTextIcon, MailIcon, PanelsTopLeftIcon, PaperclipIcon } from "lucide-react";

type IntakeCategoryCardProps = {
  category: DossierCategory;
  documents: IntakeDocumentData[];
  projectId: string;
  onReclassified: () => void;
  // DPGF-specific
  onBridgeDpgfImport?: () => void;
  dpgfAlreadyImported?: boolean;
  // Plans-specific
  plansSynced?: boolean;
  focusDocumentId?: string | null;
  canManage?: boolean;
};

const CATEGORY_ICONS: Record<DossierCategory, React.ReactNode> = {
  planning: <CalendarDaysIcon aria-hidden="true" size={16} />,
  methodology: <ClipboardListIcon aria-hidden="true" size={16} />,
  reference_estimate: <CalculatorIcon aria-hidden="true" size={16} />,
  reglement: <FileTextIcon aria-hidden="true" size={16} />,
  commercial_quote: <FileTextIcon aria-hidden="true" size={16} />,
  accepted_quote: <FileTextIcon aria-hidden="true" size={16} />,
  dpgf: (
    <FileTextIcon aria-hidden="true" size={16} />
  ),
  plans: (
    <PanelsTopLeftIcon aria-hidden="true" size={16} />
  ),
  cctp: (
    <FileIcon aria-hidden="true" size={16} />
  ),
  bpu_dqe: (
    <FileTextIcon aria-hidden="true" size={16} />
  ),
  annexes: (
    <PaperclipIcon aria-hidden="true" size={16} />
  ),
  emails: (
    <MailIcon aria-hidden="true" size={16} />
  ),
  a_classer: (
    <CircleAlertIcon aria-hidden="true" size={16} />
  ),
};

const CATEGORY_COLORS: Record<DossierCategory, string> = {
  planning: "text-primary",
  methodology: "text-primary",
  reference_estimate: "text-info",
  reglement: "text-primary",
  dpgf: "text-info",
  commercial_quote: "text-info",
  accepted_quote: "text-success",
  plans: "text-violet",
  cctp: "text-warning",
  bpu_dqe: "text-success",
  annexes: "text-muted-foreground",
  emails: "text-muted-foreground",
  a_classer: "text-warning",
};

/** Display order for categories in the grid. */
const CATEGORY_ORDER: DossierCategory[] = [
  "reglement",
  "dpgf",
  "commercial_quote",
  "accepted_quote",
  "plans",
  "cctp",
  "bpu_dqe",
  "planning",
  "methodology",
  "reference_estimate",
  "emails",
  "annexes",
  "a_classer",
];

export function categorySort(a: DossierCategory, b: DossierCategory) {
  return CATEGORY_ORDER.indexOf(a) - CATEGORY_ORDER.indexOf(b);
}

export function IntakeCategoryCard({
  category,
  documents,
  projectId,
  onReclassified,
  onBridgeDpgfImport,
  dpgfAlreadyImported,
  plansSynced,
  focusDocumentId = null,
  canManage = true,
}: IntakeCategoryCardProps) {
  const label = dossierLabels[category];
  const priorityEligible = category !== "reglement" && !isDocumentUse(category) && isAffaireIntakePrimaryEligibleKind(category);
  const icon = CATEGORY_ICONS[category];
  const colorClass = CATEGORY_COLORS[category];
  const count = documents.length;
  const primaryCount = documents.filter((document) => document.documentPriority === "primary").length;
  const secondaryCount = documents.filter(
    (document) => (document.documentPriority ?? "secondary") === "secondary"
  ).length;

  const previewNames = documents.slice(0, 3).map((d) => d.fileName);
  const moreCount = count - previewNames.length;
  const shouldFocusDocument =
    focusDocumentId !== null &&
    documents.some((document) => document.documentId === focusDocumentId);
  const [expanded, setExpanded] = useState(shouldFocusDocument);
  const [previousShouldFocusDocument, setPreviousShouldFocusDocument] =
    useState(shouldFocusDocument);

  if (shouldFocusDocument !== previousShouldFocusDocument) {
    setPreviousShouldFocusDocument(shouldFocusDocument);
    if (shouldFocusDocument) {
      setExpanded(true);
    }
  }

  return (
    <div className="rounded-card border border-border bg-surface ">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-start gap-2 p-4 text-left"
      >
        <span className={`mt-1 shrink-0 ${colorClass}`}>{icon}</span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-foreground">
              {label}
            </span>
            <Badge variant="neutral">
              {count}
            </Badge>
            {priorityEligible && primaryCount > 0 && (
              <Badge variant="success">Principal</Badge>
            )}
            {priorityEligible && secondaryCount > 0 && (
              <Badge variant="neutral">
                Autres {secondaryCount}
              </Badge>
            )}
            {category === "dpgf" && dpgfAlreadyImported && (
              <Badge variant="success">Importée</Badge>
            )}
            {category === "plans" && plansSynced && (
              <Badge variant="success">Synchronisés</Badge>
            )}
          </div>
          {!expanded && (
            <p className="mt-1 truncate text-xs text-muted-foreground">
              {previewNames.join(", ")}
              {moreCount > 0 ? ` +${moreCount}` : ""}
            </p>
          )}
        </div>
        <ChevronDownIcon className={`mt-1 shrink-0 text-subtle-foreground transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" size={14} />
      </button>

      {category === "dpgf" && !dpgfAlreadyImported && onBridgeDpgfImport && (
        <div className="border-t border-border-subtle px-4 py-2">
          <button
            type="button"
            onClick={onBridgeDpgfImport}
            className="inline-flex items-center gap-2 rounded-control px-2 py-2 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
          >
            <DownloadIcon aria-hidden="true" size={12} />
            Lancer l&apos;import structuré
          </button>
        </div>
      )}

      {expanded && (
        <div className="border-t border-border-subtle p-4 space-y-2">
          {documents.map((doc) => (
            <IntakeDocumentCard
              key={doc.documentId}
              canManage={canManage}
              document={doc}
              projectId={projectId}
              onReclassified={onReclassified}
              isEmphasized={focusDocumentId === doc.documentId}
            />
          ))}
        </div>
      )}
    </div>
  );
}
