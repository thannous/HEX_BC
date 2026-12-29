"use client";

import { useUiLanguage } from "@/components/i18n/ui-copy";

import { useRef, useState, useTransition, type ReactNode } from "react";
import { ArrowRight, Check, ClipboardList, Plus } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";

import { saveDocumentClassifications } from "./saveDocumentClassifications";
import { JourneyPanel } from "@/components/journey/JourneyPage";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { DefinitionList } from "@/components/ui/definition-list";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberedItems } from "@/components/ui/numbered-items";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { formatFileSize } from "@/lib/file-validation";
import { canClassifyDossierDocument, classificationChoice, depositHint, dossierDocumentAiConfidence, dossierDocumentState,
  categoryPurpose, dossierLabels, isDocumentUse, savedCategory, suggestedCategory, type DossierCategory, type DossierDocument } from "@/lib/affaires/document-triage";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { buildAffaireRegisterSectionHref, registerKindLabel, type AffaireRegisterEntry, type AffaireRegisterSummary } from "@/lib/affaires/register";
import { customerContactLabel, customerContactReach, type AffaireCustomerContact } from "@/lib/customers/contracts";
import { plural } from "@/lib/text/plural";

import { DossierDownloadButton } from "./DossierDownloadButton";
import { IntakePlanRevision } from "./IntakePlanRevision";

export const EmbeddedDocumentDesk = dynamic(
  () => import("./AffaireDocumentDesk").then(module => module.AffaireDocumentDesk),
  { ssr: false, loading: () => <p role="status">Chargement des pièces…</p> },
);

// Keep the mail register and supplier tracking links for consultation exports,
// including mixed folders. Ordinary mail still belongs in the shared preview.
export function canShowSharedDesk(documents: readonly DossierDocument[]) {
  return documents.length > 0 && !documents.some(isSupplierConsultationMail);
}

const MISSING_PLANS_NOTE = "Plans signalés manquants : vérifiez le classement des pièces.";

/** The dossier shows its first pieces; the drawer holds them all. */
const VISIBLE_PIECES = 8;

/** A piece's state as the table says it: its sign and its word. */
export const PIECE_STATES: Record<ReturnType<typeof dossierDocumentState>, { sign: StateSignKind; label: string }> = {
  awaiting_launch: { sign: "manual", label: "À classer" },
  review: { sign: "proposed", label: "À vérifier" },
  valid: { sign: "validated", label: "Validé" },
  processing: { sign: "manual", label: "En cours" },
  unavailable: { sign: "blocking", label: "Indisponible" },
};

// Older imported supplier drafts have no dedicated classification. Recognize
// their export name without treating every email as a price request.
function isSupplierConsultationMail(document: DossierDocument) {
  const name = document.fileName.trim().normalize("NFD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'");
  if (!/\.eml$/i.test(name)) return false;
  if (/\b(?:consultation fournisseurs?|demande de (?:prix|devis))\b/i.test(name)) return true;
  const subject = /^brouillon\s+[-–—]\s+.+?\s+[-–—]\s+(.+)\.eml$/i.exec(name)?.[1];
  return !!subject && /\b(?:fourniture|materiel|pompe|surpresseur|surpression|vannes?|robinet|panoplie|tracage|compteur|comptage|adouciss|osmose|traitement d[' ]eau)/i.test(subject);
}

/**
 * The dossier section of the hub: the pieces received as a register table, their classification and state, and
 * beside them the affaire's brief with what remains to decide before the send.
 */
export function AffaireDossierOverview({ workspace, clientName, customerLinked = false, customerContact = null, registerSummary, registerEntries, isReadOnly, sharedDesk, briefPreparation, plansHref, onOpenConsultations, onOpenDocuments, onAddDocuments, onOpenDocument, onReviewBrief, onOpenRegister }: {
  workspace: AffaireIntakeWorkspace | null | undefined;
  clientName: string | null;
  /** TI-768: the client is a fiche client, whose interlocutor (or none) the brief names under it. */
  customerLinked?: boolean;
  customerContact?: AffaireCustomerContact | null;
  registerSummary: AffaireRegisterSummary | null | undefined;
  registerEntries: AffaireRegisterEntry[];
  isReadOnly: boolean;
  sharedDesk?: ReactNode;
  briefPreparation?: ReactNode;
  plansHref?: string;
  onOpenConsultations?: () => void;
  onOpenDocuments: () => void;
  onAddDocuments: () => void;
  onOpenDocument: (documentId: string) => void;
  onReviewBrief: () => void;
  onOpenRegister: () => void;
}) {
  const [drafts, setDrafts] = useState<Record<string, DossierCategory>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [selection, setSelection] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [progress, setProgress] = useState("");
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const running = useRef(false);
  const { text: uiText } = useUiLanguage();
  const documents = workspace?.documents ?? [];
  const onlyConsultations = documents.length > 0 && documents.every(isSupplierConsultationMail);
  const visibleDocuments = documents.slice(0, VISIBLE_PIECES);
  const canManage = !isReadOnly && Boolean(workspace?.canManageDocuments);
  const selectableDocuments = canManage ? visibleDocuments.filter(canClassifyDossierDocument) : [];
  const selectedDocuments = selectableDocuments.filter((document) => selection.includes(document.documentId));
  const allSelected = selectableDocuments.length > 0 && selectedDocuments.length === selectableDocuments.length;
  function categoryFor(document: DossierDocument) {
    return drafts[document.documentId] ?? (canManage ? suggestedCategory(document) : undefined) ?? savedCategory(document);
  }
  const selectionNeedsCategory = selectedDocuments.some((document) => categoryFor(document) === "a_classer");
  const brief = workspace?.briefDraft;
  const shownCritical = registerEntries.filter((entry) => entry.severity === "critical" && ["open", "clarify_with_client"].includes(entry.status)).slice(0, 3);
  const criticalCount = registerSummary?.criticalOpenCount ?? 0;
  const briefLabel = workspace?.briefOutdated ? "À actualiser" : brief?.status === "confirme" ? "Confirmé" : brief ? "À confirmer" : "À préparer";
  const briefAction = isReadOnly || brief?.status === "confirme" ? uiText("Consulter le brief") : uiText("Vérifier le brief");
  const scope = brief?.scope.filter(text => !/^Le projet semble porté pour /i.test(text));
  const scopeSummary = brief?.scopeInstruction?.text || scope?.[0] || brief?.projectObject;
  const limits = scope?.find(text => text !== scopeSummary && /\b(hors|exclu|sauf|limite)/i.test(text));
  function classify(items: DossierDocument[]) {
    if (!workspace || !canManage || pending || running.current || items.length === 0 || items.some((document) =>
      !canClassifyDossierDocument(document) || categoryFor(document) === "a_classer")) return;
    running.current = true;
    setErrors({});
    setMessage("");
    startTransition(async () => {
      try {
        setSubmittedId(items.length === 1 ? items[0].documentId : null);
        const { successful, failures } = await saveDocumentClassifications(workspace.projectId,
          items.map(document => ({ documentId: document.documentId, ...classificationChoice(categoryFor(document), document) })), setProgress);
        startTransition(() => {
          setDrafts((prior) => Object.fromEntries(Object.entries(prior).filter(([id]) => !successful.includes(id))));
          setSelection((prior) => prior.filter((id) => !successful.includes(id)));
          setErrors(failures);
          setMessage(successful.length === 1 ? "Classification enregistrée." : successful.length > 1 ? `${successful.length} classifications enregistrées.` : "");
        });
      } finally {
        running.current = false;
        setSubmittedId(null);
        setProgress("");
      }
    });
  }
  const briefStatus = <Badge variant={!workspace?.briefOutdated && brief?.status === "confirme" ? "success" : brief ? "warning" : "neutral"}>{briefLabel}</Badge>;
  const briefBody = (
  <div className="journey-panel-body affaire-dossier-brief">
    <DefinitionList items={[
      { term: "Périmètre et lots", value: <>
        {brief?.lots.length ? <strong className="block">{brief.lots.join(", ")}</strong> : null}
        {scopeSummary ?? (brief?.lots.length ? null : "À préciser à partir des pièces reçues")}
        {limits && <span className="block">{limits}</span>}
      </>, mono: false },
      { term: "Client", value: clientName || "À confirmer", mono: false, tone: clientName ? "default" : "muted" },
      ...(customerLinked ? [{
        term: "Interlocuteur",
        value: customerContact ? <>
          <span className="block">{customerContactLabel(customerContact)}</span>
          {customerContactReach(customerContact) ? <span className="block text-muted-foreground">{customerContactReach(customerContact)}</span> : null}
        </> : "Aucun",
        mono: false,
        tone: customerContact ? "default" as const : "muted" as const,
      }] : []),
    ]} />
    {workspace && registerSummary?.briefPoints?.filter(point => point.documentDecision).map(point => (
      <a key={point.id} className="block text-sm text-primary underline wrap-anywhere"
        href={buildAffaireRegisterSectionHref({ projectId: workspace.projectId, focusEntryId: point.reviewId ?? point.id })}>
        {point.text} - {point.label}
      </a>
    ))}
    {criticalCount > 0 ? <div className="affaire-dossier-blockers">
      <h3>À arbitrer avant remise</h3>
      <NumberedItems label="À arbitrer avant remise" items={shownCritical.map((entry) => ({
        id: entry.id,
        title: registerKindLabel(entry),
        sentence: entry.text,
      }))} />
      {/* The shared dossier's fold already counts them all. */}
      {!sharedDesk && criticalCount > shownCritical.length ? <p className="affaire-dossier-note">{plural(criticalCount, "point critique", "points critiques")} au registre.</p> : null}
    </div> : null}
    {!brief && briefPreparation}
    <div className="affaire-dossier-brief-actions">
      {brief && <Button className="affaire-review-brief" onClick={onReviewBrief}>{briefAction}<ArrowRight aria-hidden="true" /></Button>}
      <Button variant="link" size="sm" type="button" onClick={onOpenRegister}>
        Ouvrir le registre <ArrowRight aria-hidden="true" />
      </Button>
      <span className="typo-data text-muted-foreground">{registerSummary ? plural(registerSummary.openQuestionsCount, "point ouvert", "points ouverts") : "Registre indisponible"}</span>
    </div>
  </div>
  );
  if (sharedDesk) {
    return (
      <section aria-label="Dossier de l'affaire" className="affaire-shared-dossier">
        <Disclosure className="dossier-brief-summary" label={
          <span className="dossier-brief-line">
            <ClipboardList size={16} aria-hidden="true" />
            <strong>Brief de l&apos;affaire</strong>
            {briefStatus}
            {criticalCount > 0 && <Badge variant="danger">{plural(criticalCount, "point critique", "points critiques")}</Badge>}
          </span>
        }>
          {briefBody}
        </Disclosure>
        {sharedDesk}
        {workspace?.missingPieces.some(piece => piece.code === "missing_plans") && (
          <p className="affaire-dossier-note">{MISSING_PLANS_NOTE}</p>
        )}
      </section>
    );
  }
  const readOnlyPieces = isReadOnly || !workspace?.canManageDocuments;
  const status = pending || message ? <p className="affaire-dossier-note" role="status">{pending ? progress || "Enregistrement de la classification…" : message}</p> : null;
  const missingPlans = !onlyConsultations && workspace?.missingPieces.some((piece) => piece.code === "missing_plans");
  return (
    <section aria-label="Dossier de l'affaire" className="affaire-dossier">
      <JourneyPanel
        headingId="affaire-dossier-pieces-title"
        title={onlyConsultations ? "Consultations fournisseurs" : "Pièces du dossier"}
        actions={<>
          {workspace ? <>
            <span className="typo-meta">{onlyConsultations
              ? plural(documents.length, "courriel", "courriels") : plural(documents.length, "pièce", "pièces")}</span>
            {onlyConsultations && onOpenConsultations &&
              <Button variant="outline" onClick={onOpenConsultations}>Voir le suivi</Button>}
            <Button variant="outline" onClick={readOnlyPieces ? onOpenDocuments : onAddDocuments}>
              {readOnlyPieces ? null : <Plus aria-hidden="true" />}{readOnlyPieces ? "Consulter les pièces" : "Ajouter des pièces"}
            </Button>
          </> : null}
          {plansHref ? <Link href={plansHref} className={buttonVariants({ variant: "outline" })}>Plans</Link> : null}
        </>}
      >
        {documents.length > 0 ? (
          <div className="table-scroll affaire-piece-scroll">
            <table className="register-table affaire-pieces-table" data-register="synthese" aria-label={onlyConsultations ? "Courriels de consultation" : "Documents reçus"}>
              <thead>
                <tr>
                  {canManage ? <th scope="col" className="affaire-piece-check">
                    <input type="checkbox" aria-label="Sélectionner les pièces affichées"
                      checked={allSelected} aria-checked={selectedDocuments.length > 0 && !allSelected ? "mixed" : allSelected}
                      ref={(input) => { if (input) input.indeterminate = selectedDocuments.length > 0 && !allSelected; }}
                      disabled={pending || selectableDocuments.length === 0}
                      onChange={(event) => setSelection(event.target.checked ? selectableDocuments.map((document) => document.documentId) : [])}
                    />
                  </th> : null}
                  <th scope="col">{onlyConsultations ? "Courriel" : "Pièce"}</th>
                  <th scope="col">Classification</th>
                  <th scope="col">État</th>
                  <th scope="col" data-figure>Taille</th>
                </tr>
              </thead>
              <tbody>
                {visibleDocuments.map((document) => {
                  const category = categoryFor(document);
                  const hint = canManage && !isDocumentUse(category) && !drafts[document.documentId] && depositHint(document);
                  const hintId = hint && !errors[document.documentId] ? "piece-hint-" + document.documentId : undefined;
                  const changed = category !== savedCategory(document);
                  const aiConfidence = changed ? null : dossierDocumentAiConfidence(document);
                  const documentState = dossierDocumentState(document);
                  // A category changed here is not validated until it is saved.
                  const state = PIECE_STATES[changed && documentState === "valid" ? "review" : documentState];
                  const validated = !changed && documentState === "valid";
                  const editable = !isReadOnly && workspace?.canManageDocuments && canClassifyDossierDocument(document);
                  const selected = Boolean(editable && selection.includes(document.documentId));
                  return (
                    <tr key={document.documentId} data-selected={canManage && selected ? "" : undefined}>
                      {canManage ? <td className="affaire-piece-check">
                        <input type="checkbox" aria-label={`Sélectionner ${document.fileName}`}
                          checked={selected} disabled={pending || !editable}
                          onChange={(event) => setSelection((prior) => event.target.checked ? [...prior, document.documentId] : prior.filter((id) => id !== document.documentId))}
                        />
                      </td> : null}
                      <th scope="row" className="affaire-piece-name">
                        <Button type="button" variant="link" className="affaire-piece-open" onClick={() => onOpenDocument(document.documentId)} disabled={document.isBeingDeleted}>
                          <OneLine>{document.fileName}</OneLine>
                        </Button>
                        {!onlyConsultations && isSupplierConsultationMail(document) && <span className="typo-meta">Consultation fournisseur</span>}
                        {typeof document.sizeBytes === "number" && <span className="affaire-piece-size">{formatFileSize(document.sizeBytes)}</span>}
                      </th>
                      <td>
                        <span className="affaire-piece-category">
                          {editable ? <NativeSelect
                            size="sm"
                            wrapperClassName="affaire-piece-select"
                            aria-label={`Catégorie de ${document.fileName}`}
                            aria-describedby={hintId}
                            value={category}
                            title={dossierLabels[category] + ". " + categoryPurpose[category]}
                            disabled={pending}
                            onChange={(event) => {
                              const value = event.target.value as DossierCategory;
                              setDrafts((prior) => value === savedCategory(document) && !suggestedCategory(document)
                                ? Object.fromEntries(Object.entries(prior).filter(([id]) => id !== document.documentId))
                                : { ...prior, [document.documentId]: value });
                              setErrors({});
                              setMessage("");
                            }}
                          >
                            {Object.entries(dossierLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                          </NativeSelect> : <span>{document.isBeingDeleted ? "Suppression en cours" : dossierLabels[savedCategory(document)]}</span>}
                          {aiConfidence !== null ? <span className="typo-data text-muted-foreground" title="Confiance de l'IA dans la catégorie proposée"><span className="sr-only">Confiance de l&apos;IA : </span><span>{aiConfidence} %</span></span> : null}
                        </span>
                        {changed && isDocumentUse(category) &&
                          <p className="max-w-44 whitespace-normal text-xs text-muted-foreground">{categoryPurpose[category]}</p>}
                      </td>
                      <td>
                        <span className="affaire-piece-state">
                          {errors[document.documentId]
                            ? <span className="affaire-piece-error" role="alert"><StateSign kind="blocking" /><OneLine>{errors[document.documentId]}</OneLine></span>
                            : hint ? <span className="affaire-piece-state-word" id={hintId}>
                              <StateSign kind="proposed" /><span className="sr-only">Catégorie proposée d&apos;après la première page du PDF.</span>
                              {hint === "nomenclature" ? "Nomenclature p. 1" : "Titre p. 1"}
                            </span> : <span className="affaire-piece-state-word"><StateSign kind={state.sign} />
                              {changed && category !== "a_classer" ? drafts[document.documentId] ? "À enregistrer" : isDocumentUse(category) ? "Proposition" : "D'après le nom" : state.label}</span>}
                          {editable && !validated ? <Button
                            type="button" variant="outline" size="sm"
                            aria-label={`Valider la classification de ${document.fileName}`}
                            disabled={pending || category === "a_classer"}
                            loading={pending && submittedId === document.documentId}
                            onClick={() => classify([document])}
                          ><Check aria-hidden="true" />Valider</Button> : null}
                        </span>
                        {validated && editable && category === "accepted_quote" && (
                          <Link className="block text-xs font-medium text-primary underline" prefetch={false}
                            href={`/dashboard/affaires/${workspace.projectId}/devis-accepte/${document.documentId}`}>Reprendre le devis</Link>
                        )}
                        {workspace && document.planRevisionNotice ? <IntakePlanRevision canManage={canManage} projectId={workspace.projectId} documentId={document.documentId} name={document.fileName} notice={document.planRevisionNotice}
                          impacts={document.planRevisionImpacts} className="affaire-piece-revision" /> : null}
                      </td>
                      <td data-figure>{typeof document.sizeBytes === "number" ? formatFileSize(document.sizeBytes) : "-"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="affaire-dossier-empty">{workspace ? "Aucune pièce. Vous pouvez démarrer le devis sans document." : "Le dossier ne peut pas être chargé. Actualisez la page pour réessayer."}</p>
        )}
        {selectedDocuments.length > 0 || status || documents.length > VISIBLE_PIECES || (documents.length > 0 && missingPlans) ? (
          <footer className="affaire-dossier-foot">
            {selectedDocuments.length > 0 ? <div className="affaire-piece-selection" role="group" aria-label="Actions sur les pièces sélectionnées">
              <strong>{plural(selectedDocuments.length, "pièce sélectionnée", "pièces sélectionnées")}</strong>
              {workspace && <DossierDownloadButton compact projectId={workspace.projectId} pieces={selectedDocuments} disabled={pending} />}
              <Button type="button" variant="outline" size="sm" disabled={pending || selectionNeedsCategory} loading={pending} onClick={() => classify(selectedDocuments)}>
                <Check aria-hidden="true" />Valider la sélection
              </Button>
              <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={() => setSelection([])}>Désélectionner</Button>
              {selectionNeedsCategory ? <p className="affaire-piece-selection-hint">Choisissez une catégorie pour chaque pièce sélectionnée avant de valider.</p> : null}
            </div> : null}
            {status}
            {documents.length > VISIBLE_PIECES ? <Button variant="link" size="sm" type="button" onClick={onOpenDocuments}>Voir les {documents.length} pièces <ArrowRight aria-hidden="true" /></Button> : null}
            {documents.length > 0 && missingPlans ? <p className="affaire-dossier-note">{MISSING_PLANS_NOTE}</p> : null}
          </footer>
        ) : null}
      </JourneyPanel>
      <JourneyPanel
        headingId="affaire-dossier-brief-title"
        title="Brief de l'affaire"
        actions={briefStatus}
      >
        {briefBody}
      </JourneyPanel>
    </section>
  );
}
