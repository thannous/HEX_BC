"use client";

import { useSearchParams } from "next/navigation";
import { useState, useRef, type ReactNode } from "react";
import { SquarePenIcon, CheckIcon, ChevronDownIcon, FileTextIcon } from "lucide-react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import {
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  BRIEF_REVIEW_SECTIONS,
  type AffaireIntakeBriefBlockKey,
  type AffaireIntakeBriefDraft,
  type AffaireIntakeBriefSource,
  type BriefReviewSection,
} from "@/lib/affaires/intake";

export const BRIEF_REVIEW_LABELS: Record<AffaireIntakeBriefBlockKey, string> = {
  summary: "Synthèse",
  project_object: "Objet du projet",
  scope: "Périmètre",
  lots: "Lots concernés",
  received_pieces: "Pièces reçues",
  assumptions: "Hypothèses initiales",
  vigilance_points: "Points de vigilance",
  missing_elements: "Éléments manquants",
};

const documentKindLabels = AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS;
const receivedPieceLabels: ReadonlyArray<readonly [category: string, singular?: string, plural?: string]> = [
  [documentKindLabels.plans, "plan reçu", "plans reçus"],
  [documentKindLabels.dpgf],
  [documentKindLabels.cctp],
  [documentKindLabels.bpu_dqe],
  [documentKindLabels.annexes, "annexe", "annexes"],
  [documentKindLabels.emails, "e-mail ou courrier", "e-mails ou courriers"],
  [documentKindLabels.a_classer, "pièce à classer", "pièces à classer"],
  ["Autres", "autre pièce", "autres pièces"],
];

const receivedPieceCategories = new Set(receivedPieceLabels.map(([category]) => category.toLowerCase()));

function countReceivedPieces(pieces: readonly string[]) {
  const counts = new Map<string, number>();

  for (const piece of pieces) {
    const category = piece.split(" · ", 1)[0].trim().toLowerCase();
    const key = receivedPieceCategories.has(category) ? category : "autres";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  return receivedPieceLabels.flatMap(([category, singular = category, plural = category]) => {
    const count = counts.get(category.toLowerCase());
    return count ? [{ category, count, label: count === 1 ? singular : plural }] : [];
  });
}

function buildBriefSourceHref(projectId: string, source: AffaireIntakeBriefSource) {
  const params = new URLSearchParams({
    intakeDocument: source.sourceDocumentId,
    briefBlock: source.blockKey,
    briefEntry: String(source.entryIndex),
  });
  return `/dashboard/affaires/${projectId}?${params.toString()}#intake`;
}

export function BriefSourceAnnotation({ projectId, sources }: {
  projectId: string;
  sources: AffaireIntakeBriefSource[];
}) {
  if (sources.length === 0) return null;

  const uniqueSources = [...new Map(sources.map((source) => [source.sourceDocumentId, source])).values()];
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="link" size="xs" />} className="brief-source-trigger">
        {uniqueSources.length} pièce{uniqueSources.length > 1 ? "s" : ""}
        <ChevronDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
        <PopoverTitle>Pièces associées</PopoverTitle>
        <ul className="brief-source-links">
          {uniqueSources.map((source) => (
            <li key={source.sourceDocumentId}>
              <a href={buildBriefSourceHref(projectId, source)}>
                <FileTextIcon size={15} aria-hidden="true" />
                <span>{source.sourceFileName}</span>
              </a>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

export function BriefReceivedPieces({ projectId, pieces, onOpenDocuments }: {
  projectId: string;
  pieces: string[];
  onOpenDocuments?: () => void;
}) {
  const receivedPieceCounts = countReceivedPieces(pieces);
  return (
    <section aria-label="Pièces reçues" className="brief-received-summary">
      {receivedPieceCounts.length > 0 ? (
        <ul>
          {receivedPieceCounts.map(({ category, count, label }) => (
            <li key={category}><strong>{count}</strong> {label}</li>
          ))}
        </ul>
      ) : <p className="brief-empty-text">Aucune pièce répertoriée dans le brief.</p>}
      {onOpenDocuments ? <Button variant="outline" size="sm" onClick={onOpenDocuments}><FileTextIcon size={16} aria-hidden="true" />Consulter les pièces</Button>
        : <a className="brief-text-action" href={`/dashboard/affaires/${projectId}#intake`}>Consulter les pièces</a>}
    </section>
  );
}

export function BriefReviewPanel({
  projectId, briefDraft, sourceLookup, hasPlans, onResolvePlanGap,
  reviewedSections, onToggleReview, reviewPending, onEdit, editingSection, editor,
}: {
  projectId: string;
  briefDraft: AffaireIntakeBriefDraft;
  reviewedSections: readonly BriefReviewSection[];
  onToggleReview?: (key: BriefReviewSection) => void;
  reviewPending: boolean;
  onEdit?: (section: BriefReviewSection | "summary") => void;
  editingSection?: BriefReviewSection | "summary";
  editor: ReactNode;
  sourceLookup: Map<string, AffaireIntakeBriefSource[]>;
  hasPlans: boolean;
  onResolvePlanGap?: (index: number) => void;
}) {
  // Closing a linked document removes briefBlock from the URL. Keep the originating rubric open.
  const sourceBlock = useSearchParams().get("briefBlock");
  const [selected, setSelected] = useState<BriefReviewSection | null>(() =>
    BRIEF_REVIEW_SECTIONS.find(section => section === sourceBlock) ?? null);
  const tabList = useRef<HTMLDivElement>(null);
  const confirmed = briefDraft.status === "confirme";
  const isValidated = (key: BriefReviewSection) => confirmed || reviewedSections.includes(key);
  const reviewGroups = [
    { key: "scope", label: "Périmètre", items: briefDraft.scope, empty: "Périmètre à préciser.",
      help: "Zones, niveaux et lots regroupés par constat. Les limites de mesure se règlent dans la préparation du métré." },
    { key: "assumptions", label: "Hypothèses", items: briefDraft.assumptions, empty: "Aucune hypothèse formulée.",
      help: "Ce qu’on retient provisoirement pour chiffrer." },
    { key: "vigilance_points", label: "Points de vigilance", items: briefDraft.vigilancePoints, empty: "Aucun point de vigilance signalé.", help: null },
    { key: "missing_elements", label: "Réserves", items: briefDraft.missingElements, empty: "Aucune réserve signalée.", help: null },
  ] as const;

  const activeSection = editingSection && editingSection !== "summary" ? editingSection
    : selected ?? reviewGroups.find(group => !isValidated(group.key))?.key ?? "scope";

  function toggleSection(key: BriefReviewSection) {
    onToggleReview?.(key);
    const next = !isValidated(key) && reviewGroups.find(group => group.key !== key && !isValidated(group.key));
    setSelected(next ? next.key : key);
    if (next) tabList.current?.querySelector<HTMLButtonElement>(`[data-section="${next.key}"]`)?.focus();
  }

  function editButton(section: BriefReviewSection | "summary", label: string) {
    return onEdit && <Button variant="ghost" size="sm" disabled={reviewPending} data-edit-section={section}
      aria-label={`Modifier – ${label}`} onClick={() => onEdit(section)}>
      <SquarePenIcon aria-hidden="true" />Modifier
    </Button>;
  }

  function renderEntries(blockKey: AffaireIntakeBriefBlockKey, items: string[]) {
    return (
      <ul className="brief-entry-list">
        {items.map((text, index) => {
          const sources = sourceLookup.get(`${blockKey}:${index}`) ?? [];
          const planGap = blockKey === "missing_elements" && text === "Plans manquants" && hasPlans;
          const resolved = planGap && briefDraft.resolvedPlanGapIndexes?.includes(index);
          return (
            <li key={index}>
              <p>{text}</p>
              {sources.length > 0
                ? <BriefSourceAnnotation projectId={projectId} sources={sources} />
                : <span className={blockKey === "scope" ? "brief-empty-text" : "sr-only"}>Aucune pièce associée</span>}
              {resolved && <span className="brief-resolved-label">Traité · plans reçus</span>}
              {planGap && !resolved && onResolvePlanGap && (
                <Button variant="link" size="sm" onClick={() => onResolvePlanGap(index)}>Marquer les plans comme reçus</Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="brief-review-body">
      <Tabs orientation="vertical" className="brief-review-tabs" value={activeSection}
        onValueChange={value => {
          const group = reviewGroups.find(group => group.key === value);
          if (group) setSelected(group.key);
        }}>
        <TabsList ref={tabList} aria-label="Rubriques du brief" className="brief-review-list">
          {reviewGroups.map((group, index) => {
            const validated = isValidated(group.key);
            return (
              <TabsTrigger key={group.key} value={group.key} data-section={group.key}
                aria-label={`${group.label}, ${group.items.length} élément${group.items.length > 1 ? "s" : ""}, ${validated ? "validée" : "à valider"}`}
                disabled={Boolean(editingSection && group.key !== activeSection)}
                className="brief-review-tab" data-validated={validated}>
                <span className="brief-step" aria-hidden="true">{validated ? <CheckIcon /> : index + 1}</span>
                {group.label}
                <span className="brief-item-count">{group.items.length}</span>
              </TabsTrigger>
            );
          })}
        </TabsList>
        {reviewGroups.map(group => {
          const validated = isValidated(group.key);
          return (
            <TabsContent key={group.key} value={group.key} className="brief-review-panel">
              <section aria-label={group.key === "scope" ? "Périmètre du brief" : group.label}
                className="brief-section-card">
                <header>
                  <h3>{group.label}</h3>
                  {group.help && <p className="brief-section-explanation">{group.help}</p>}
                </header>
                {editingSection === group.key ? editor : group.items.length > 0 ? renderEntries(group.key, group.items) : <p className="brief-empty-text">{group.empty}</p>}
                {editingSection !== group.key && (onEdit || onToggleReview) && (
                  <footer>
                    {editButton(group.key, group.label)}
                    {onToggleReview && (
                      <Button variant={validated ? "outline" : "primary"} size="md" disabled={reviewPending} onClick={() => toggleSection(group.key)}
                        aria-label={`${validated ? "Annuler la validation" : "Valider la rubrique"} – ${group.label}`}>
                        {validated ? "Annuler la validation" : "Valider la rubrique"}
                      </Button>
                    )}
                  </footer>
                )}
              </section>
            </TabsContent>
          );
        })}
      </Tabs>
      <details className="brief-context">
        <summary>Synthèse, objet et lots</summary>
        <div className="brief-context-content">
          <div className="flex items-baseline gap-2"><h4>Synthèse du dossier</h4>{editingSection !== "summary" && editButton("summary", "Synthèse")}</div>
          {editingSection === "summary" ? editor : renderEntries("summary", [briefDraft.summary])}
          <h4>Objet du projet</h4>
          {renderEntries("project_object", [briefDraft.projectObject])}
          <h4>Lots concernés</h4>
          {briefDraft.lots.length > 0 ? renderEntries("lots", briefDraft.lots) : <p className="brief-empty-text">Aucun lot renseigné.</p>}
        </div>
      </details>
    </div>
  );
}
