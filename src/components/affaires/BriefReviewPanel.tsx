"use client";

import { briefRegisterPoint, gapCode } from "@/lib/affaires/register-brief";
import { buildAffaireRegisterSectionHref, type BriefRegisterPoint } from "@/lib/affaires/register";
import Link from "next/link";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { BriefDocuments, buildBriefSourceHref } from "./BriefDocuments";
import { ConsultationRulesCheck } from "./ConsultationRulesCheck";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { plural } from "@/lib/text/plural";
import { useSearchParams } from "next/navigation";
import { useState, useRef, type ReactNode } from "react";
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, FileTextIcon, MapIcon, MapPinIcon, SquarePenIcon } from "lucide-react";

import { briefScopeDisplay } from "./brief-scope-display";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button, buttonVariants } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import {
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  type AffaireIntakeBriefBlockKey,
  type AffaireIntakeBriefDraft,
  type AffaireIntakeBriefSource,
  type BriefReviewSection,
} from "@/lib/affaires/intake";

export type EditableSection = BriefReviewSection | "project_object" | "summary" | "instruction" | "lots";

type ReviewTab = Exclude<BriefReviewSection, "missing_elements">;
const reviewKeys = {
  scope: ["scope"], assumptions: ["assumptions"], vigilance_points: ["vigilance_points", "missing_elements"],
} as const satisfies Record<ReviewTab, readonly BriefReviewSection[]>;

function reviewSection(block?: string | null): ReviewTab | null {
  if (block === "missing_elements") return "vigilance_points";
  if (block === "instruction" || block === "lots" || block === "received_pieces" ||
      block === "project_object" || block === "summary") return "scope";
  return block === "scope" || block === "assumptions" || block === "vigilance_points" ? block : null;
}

export const BRIEF_REVIEW_LABELS: Record<AffaireIntakeBriefBlockKey, string> = {
  summary: "Précision de l’équipe",
  project_object: "Objet de l’étude",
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
  ["RC", "règlement de consultation", "règlements de consultation"],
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

export function BriefSourceAnnotation({ projectId, sources, location = false }: {
  location?: boolean;
  projectId: string;
  sources: AffaireIntakeBriefSource[];
}) {
  if (sources.length === 0) return null;

  const uniqueSources = [...new Map(sources.map((source) => [source.sourceDocumentId, source])).values()];
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="link" size="xs" />} className="brief-source-trigger">
        {plural(uniqueSources.length, location ? "source" : "pièce")}
        <ChevronDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
        <PopoverTitle>{location ? "Sources de la localisation" : "Pièces associées"}</PopoverTitle>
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

function BriefReceivedPieces({ projectId, pieces, onOpenDocuments }: {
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
  documents, onOpenDocuments, briefPoints, lotProposal,
  projectId, briefDraft, briefOutdated = false, sourceLookup, hasPlans, onResolvePlanGap, canPrepare,
  reviewedSections, onToggleReview, reviewPending, onEdit, editingSection, editor,
}: {
  projectId: string;
  briefDraft: AffaireIntakeBriefDraft;
  briefPoints?: BriefRegisterPoint[];
  briefOutdated?: boolean;
  documents?: readonly DossierDocument[];
  lotProposal?: { name: string; apply: () => void };
  onOpenDocuments?: () => void;
  reviewedSections: readonly BriefReviewSection[];
  onToggleReview?: (keys: readonly BriefReviewSection[], approved: boolean) => boolean;
  reviewPending: boolean;
  canPrepare?: boolean;
  onEdit?: (section: EditableSection) => void;
  editingSection?: EditableSection;
  editor: ReactNode;
  sourceLookup: Map<string, AffaireIntakeBriefSource[]>;
  hasPlans: boolean;
  onResolvePlanGap?: (index: number) => void;
}) {
  // Closing a linked document removes briefBlock from the URL. Keep the originating rubric open.
  const sourceBlock = useSearchParams().get("briefBlock");
  const [selected, setSelected] = useState(() => reviewSection(sourceBlock));
  const tabList = useRef<HTMLDivElement>(null);
  const confirmed = briefDraft.status === "confirme";
  const isValidated = (key: ReviewTab) => !briefOutdated && (confirmed || reviewKeys[key].every(k => reviewedSections.includes(k)));
  const reviewGroups = [
    { key: "scope", label: "Périmètre", count: briefDraft.receivedPieces.length },
    { key: "assumptions", label: "Hypothèses", count: briefDraft.assumptions.length },
    { key: "vigilance_points", label: "Points à vérifier", count: briefDraft.vigilancePoints.length + briefDraft.missingElements.length },
  ] as const;
  const needsReview = (group: typeof reviewGroups[number]) => group.key === "scope" || group.count > 0;

  const instruction = briefDraft.scopeInstruction;
  const proposal = !briefOutdated && briefDraft.pricingScopeProposal !== instruction?.text
    ? briefDraft.pricingScopeProposal : undefined;
  const activeSection = reviewSection(editingSection) ?? selected ??
    reviewGroups.find(group => needsReview(group) && !isValidated(group.key))?.key ?? "scope";

  function toggleSection(key: ReviewTab) {
    if (!onToggleReview?.(reviewKeys[key], !isValidated(key))) return;
    const next = !isValidated(key) && reviewGroups.find(group => group.key !== key && needsReview(group) && !isValidated(group.key));
    setSelected(next ? next.key : key);
    if (next) tabList.current?.querySelector<HTMLButtonElement>(`[data-section="${next.key}"]`)?.focus();
  }

  function editButton(section: Exclude<EditableSection, "instruction">, label: string) {
    return onEdit && <Button variant="ghost" size="sm" disabled={reviewPending} data-edit-section={section}
      aria-label={`Modifier – ${label}`} onClick={() => onEdit(section)}>
      <SquarePenIcon aria-hidden="true" />{section === "lots" ? "Modifier les lots" : "Modifier"}
    </Button>;
  }

  function renderScopeText(block: "project_object" | "summary", text: string) {
    const label = BRIEF_REVIEW_LABELS[block];
    return (
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <h4 className="font-semibold">{label}</h4>
          {editingSection !== block && editButton(block, label)}
        </div>
        {editingSection === block ? editor : renderEntries(block, [text])}
      </div>
    );
  }

  function renderEntries(blockKey: AffaireIntakeBriefBlockKey, items: string[], indexes?: number[]) {
    const entries = indexes ?? items.map((_, index) => index);
    const pointAt = (index: number) => {
      const point = briefRegisterPoint(briefPoints, blockKey, items[index]);
      if (point?.covered && (!confirmed || briefOutdated)) return;
      return point;
    };
    const received = (index: number) => {
      const code = blockKey === "missing_elements" && gapCode(items[index]);
      if (!code || code === "missing_plans" || pointAt(index)) return [];
      return documents?.filter(doc => !doc.isBeingDeleted && doc.uploadStatus === "uploaded" &&
        doc.classificationStatus === "classified" && "missing_" + doc.detectedCategory === code) ?? [];
    };
    const unsourced = entries.filter(index => !pointAt(index) && !received(index).length && !sourceLookup.has(`${blockKey}:${index}`)).length;
    return (
      <ul className="brief-entry-list">
        {unsourced > 0 && items.length > 1 && <li className="brief-empty-text">
          {unsourced} constat{unsourced > 1 ? "s" : ""} sans pièce associée · à vérifier
        </li>}
        {entries.map(index => {
          const text = items[index];
          const point = pointAt(index);
          const current = received(index);
          const sources = sourceLookup.get(`${blockKey}:${index}`) ?? [];
          const planGap = !point?.documentDecision && blockKey === "missing_elements" && text === "Plans manquants" && hasPlans;
          const resolved = planGap && briefDraft.resolvedPlanGapIndexes?.includes(index);
          return (
            <li key={index}>
              <p>{text}</p>
              {sources.length > 0
                ? <BriefSourceAnnotation projectId={projectId} sources={sources} />
                : <span className="sr-only">Aucune pièce associée</span>}
              {current.length > 0 && <span className="text-sm text-foreground-secondary">
                {gapCode(text) === "missing_bpu_dqe" ? "Bordereau reçu · contenu à vérifier" : "Pièce désormais classée dans le dossier"}
                {current.map(doc => <a key={doc.documentId} className="block text-primary underline wrap-anywhere"
                  href={buildBriefSourceHref(projectId, { sourceDocumentId: doc.documentId, sourceFileName: doc.fileName,
                    blockKey, entryIndex: index, rationale: null })}>{doc.fileName}</a>)}
              </span>}
              {point?.resolution && <p className="text-sm wrap-anywhere">
                <strong>{point.reviewId ? "Réponse précédente" : point.status === "rejected" ? "Motif de l’écart" : "Réponse retenue"} · </strong>{point.resolution}
              </p>}
              {!planGap && point && (point.covered
                ? <span className="brief-resolved-label">{point.label}</span>
                : <Link prefetch={false} className="text-sm text-primary underline" href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: point.reviewId ?? point.id })}>
                    {point.label} · Voir le point
                  </Link>)}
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

  const lots = lotProposal ? [lotProposal.name] : briefDraft.lots;
  const lotTitle = lots.length > 1 ? "Lots à chiffrer" : "Lot à chiffrer";
  const scope = briefScopeDisplay({ ...briefDraft, lots }, sourceLookup);
  function scopeObservations() {
    if (editingSection === "scope") return editor;
    return <>
      {scope.locations.length > 0 && (
        <ul className="brief-locations" aria-label="Lieux repérés dans les pièces">
          {scope.locations.map(({ label, rooms, sources }) => (
            <li key={label}>
              <MapPinIcon size={16} aria-hidden="true" />
              <p><strong>{label}</strong>{rooms.size > 0 && " · " + [...rooms].join(", ")}</p>
              <BriefSourceAnnotation projectId={projectId} location sources={sources} />
            </li>
          ))}
        </ul>
      )}
      {scope.remaining.length > 0 && renderEntries("scope", briefDraft.scope, scope.remaining)}
    </>;
  }

  return (
    <div className="brief-review-body">
      <section aria-label={lotTitle} className="mb-4 grid min-w-0 gap-2 rounded-control border border-border bg-surface-subtle p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">{lotTitle}</h3>
          {editingSection !== "lots" && <>
            <strong className="min-w-0 flex-auto wrap-anywhere text-primary">{lots.join(" · ") || "À préciser"}</strong>
            {lotProposal && <Button size="sm" disabled={reviewPending} onClick={lotProposal.apply}>Appliquer au brief</Button>}
            {editButton("lots", "Lots concernés")}
          </>}
        </div>
        {editingSection === "lots" ? editor : lotProposal &&
          <p className="brief-empty-text">Aperçu du lot de la fiche. Appliquez-le au brief pour conserver les autres lots en coordination uniquement.</p>}
      </section>
      <Tabs orientation="vertical" className="brief-review-tabs" value={activeSection}
        onValueChange={value => {
          const group = reviewGroups.find(group => group.key === value);
          if (group) setSelected(group.key);
        }}>
        <TabsList ref={tabList} aria-label="Rubriques du brief" className="brief-review-list">
          {reviewGroups.map((group, index) => {
            const validated = isValidated(group.key);
            const count = group.count;
            const unit = group.key === "scope" ? "pièce" : "élément";
            return (
              <TabsTrigger key={group.key} value={group.key} data-section={group.key}
                aria-label={`${group.label}, ${plural(count, unit)}, ${briefOutdated ? "à actualiser" : !needsReview(group) ? "vide" : validated ? "validée" : "à relire"}`}
                disabled={Boolean(editingSection && group.key !== activeSection)}
                className="brief-review-tab" data-validated={validated}>
                <span className="brief-step" aria-hidden="true">{validated ? <CheckIcon /> : index + 1}</span>
                {group.label}
                <span className="brief-item-count">{count}</span>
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
                <header className={group.key === "scope" ? "sr-only" : undefined}>
                  <h3>{group.label}</h3>
                  {group.key === "assumptions" && <p className="brief-section-explanation">Ce qu’on retient provisoirement pour chiffrer.</p>}
                </header>
                {group.key === "scope" && <>
                  {renderScopeText("project_object", briefDraft.projectObject)}
                  {briefDraft.summaryEdited && renderScopeText("summary", briefDraft.summary)}
                  {editingSection === "instruction" ? editor : (onEdit || instruction || proposal) && (
                    <div className="grid gap-2 rounded-control border border-border bg-surface-subtle p-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <h4 className="font-semibold">Ma consigne de chiffrage</h4>
                        {onEdit && <Button variant="outline" size="sm" disabled={reviewPending} data-edit-section="instruction"
                          onClick={() => onEdit("instruction")}>{instruction ? "Modifier la consigne" : proposal ? "Relire la proposition" : "Définir ma consigne"}</Button>}
                      </div>
                      {instruction && <p className="whitespace-pre-line wrap-anywhere font-semibold text-primary">{instruction.text}</p>}
                      {proposal && <div className="grid gap-1">
                        <p className="font-medium">Synthèse IA des notes de chiffrage à valider</p>
                        <p className="whitespace-pre-line wrap-anywhere">{proposal}</p>
                        <p className="brief-empty-text">Cette proposition sera utilisée après enregistrement de la consigne.</p>
                      </div>}
                      {(instruction || !proposal) && <p className="brief-empty-text">{instruction
                        ? "Consigne prioritaire. " + (instruction.mode === "areas" ? "Sans tracé, la page de mesure est prise en entier." : "Un filtre de métré est requis.")
                        : "Indiquez ici ce qui doit être chiffré. Votre consigne prime sur les constats du dossier."}</p>}
                    </div>
                  )}
                  {scopeObservations()}
                  <BriefDocuments projectId={projectId} draft={briefDraft} documents={documents} scopeDetails={scope.details}
                    proposedLot={lotProposal?.name}
                    inventory={<BriefReceivedPieces projectId={projectId} pieces={briefDraft.receivedPieces} onOpenDocuments={onOpenDocuments} />} />
                </>}
                {group.key === "assumptions" && (editingSection === "assumptions" ? editor
                  : group.count ? renderEntries("assumptions", briefDraft.assumptions)
                  : <p className="brief-empty-text">Aucune hypothèse formulée.</p>)}
                {group.key === "vigilance_points" && <>
                  {reviewKeys.vigilance_points.map(key => {
                    const items = key === "vigilance_points" ? briefDraft.vigilancePoints : briefDraft.missingElements;
                    const label = key === "vigilance_points" ? "Points de vigilance" : "Réserves";
                    return <section key={key} aria-label={label} className="grid min-w-0 gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="font-semibold">{label}</h4>
                        {editingSection !== key && editButton(key, label)}
                      </div>
                      {key === "missing_elements" && items.length > 0 && <ConsultationRulesCheck projectId={projectId} documents={documents} />}
                      {editingSection === key ? editor : items.length ? renderEntries(key, items)
                        : <p className="brief-empty-text">{key === "vigilance_points" ? "Aucun point de vigilance." : "Aucune réserve signalée."}</p>}
                    </section>;
                  })}
                  {group.count > 0 && <p className="brief-section-explanation">Les constats du brief renvoient à « Points à traiter ». Répondez une seule fois dans le registre. La prochaine synthèse relira vos décisions et leurs motifs.</p>}
                </>}
                {!editingSection && ((group.key !== "vigilance_points" && onEdit) || (onToggleReview && needsReview(group)) || (group.key === "scope" && canPrepare)) && (
                  <footer>
                    {group.key === "scope" && canPrepare && !reviewPending && (
                      <Link prefetch={false} href={affaireTakeoffZoneHref(projectId, { step: "plans" })}
                        className={buttonVariants({ variant: "secondary",
                          className: "me-auto h-auto min-h-11 max-w-full bg-primary/5 py-2 text-center whitespace-normal hover:bg-primary/10" })}>
                        <MapIcon aria-hidden="true" />
                        Vérifier le périmètre des plans
                        <ArrowRightIcon aria-hidden="true" />
                      </Link>
                    )}
                    {group.key !== "vigilance_points" && editButton(group.key, group.label)}
                    {onToggleReview && needsReview(group) && !(lotProposal && group.key === "scope") && (
                      <Button variant={validated ? "outline" : "primary"} size="md" disabled={reviewPending || Boolean(group.key === "scope" && briefDraft.decisionReview && !briefDraft.decisionReview.accepted)} onClick={() => toggleSection(group.key)}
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
    </div>
  );
}
