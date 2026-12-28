"use client";

import { PdfNavigation } from "@/components/plan-traces/PdfNavigation";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import reading from "@/components/estimates/estimate-reading.module.css";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { sourceReferenceDate, type SourceReferenceScope } from "@/components/estimates/source-reference/source-reference-state";
import { plural } from "@/lib/text/plural";
import type { CoverageRequirementPayload, CoverageWorkspace } from "@/lib/estimates/source-coverage-contracts";
import type { CoverageProposal } from "@/lib/estimates/source-coverage-proposal";

import { CoverageDecisionPanel } from "./CoverageDecisionPanel";
import { CoverageDecisionEvidence } from "./CoverageFacts";
import { CoverageRequirementForm } from "./CoverageRequirementForm";
import { treatmentLabels, validityLabels } from "./source-coverage-client";
import { useSourceCoverage } from "./useSourceCoverage";

export function SourceCoverageWorkspace({ scope, initialWorkspace, proposal = null }: Readonly<{
  scope: SourceReferenceScope; initialWorkspace: CoverageWorkspace;
  /** What the opening link proposed for the opened requirement (it may come from anywhere): preselected, never saved. */
  proposal?: CoverageProposal | null;
}>) {
  const controller = useSourceCoverage(scope, initialWorkspace);
  const workspace = controller.workspace;
  const selected = workspace.selectedRequirement;
  const [creating, setCreating] = useState(false);
  const [newId, setNewId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [navigation, setNavigation] = useState<{ action: "new" | "select" | "refresh" | "address"; id?: string } | null>(null);
  /*
   * A link to this page while it is mounted (the assistant card's « Arbitrer dans la revue » or « Autre traitement »):
   * the server reads the new address and hands a new workspace, which only a navigation does (selecting a requirement
   * here does not change the address). It replaces the open requirement as the server read it, with its proposal; a
   * requirement being edited, a justification or a decision being written, or a prepared decision is not dropped
   * unasked: the member keeps it or gives it up first. Nothing is saved or prepared by the link.
   */
  const [address, setAddress] = useState({ seen: initialWorkspace, incoming: null as { workspace: CoverageWorkspace; proposal: CoverageProposal | null } | null,
    proposal, count: 0 });
  if (initialWorkspace !== address.seen) setAddress({ ...address, seen: initialWorkspace, incoming: { workspace: initialWorkspace, proposal } });
  const [drafts, setDrafts] = useState({ form: false, decision: false });
  const onFormDraft = useCallback((form: boolean) => setDrafts((current) => current.form === form ? current : { ...current, form }), []);
  const onDecisionDraft = useCallback((decision: boolean) => setDrafts((current) => current.decision === decision ? current : { ...current, decision }), []);
  const [archiveReason, setArchiveReason] = useState("");
  const viewerHeading = useRef<HTMLHeadingElement>(null);
  const busy = controller.busy !== null;
  const disabled = busy || !workspace.canWrite || Boolean(controller.pending) || Boolean(controller.storageError) || controller.workspaceUnavailable;
  const editorValue = creating ? null : selected;
  const editorId = creating ? newId : selected?.id;
  const created = creating && selected?.id === newId;
  const actualValue = created ? selected : editorValue;
  const referenceAvailable = workspace.activeCopyId !== null;
  // The proposal applies to its requirement while it is still to arbitrate, and never to a new one.
  const applied = address.proposal;
  const proposed = !creating && applied && actualValue?.id === applied.requirementId && actualValue.treatment === "unresolved" && !actualValue.archived
    ? applied : null;
  const writing = dirty || drafts.form || drafts.decision || controller.preview !== null;
  const incoming = address.incoming;
  useEffect(() => {
    if (!incoming || busy || navigation) return;
    if (writing) { setNavigation({ action: "address" }); return; }
    if (!controller.adopt(incoming.workspace)) return;
    controller.closeViewer();
    setCreating(false);
    setAddress((current) => ({ ...current, incoming: null, proposal: incoming.proposal, count: current.count + 1 }));
  }, [incoming, busy, navigation, writing, controller]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => { if (controller.viewer) viewerHeading.current?.focus(); }, [controller.viewer]);

  function navigate(next: NonNullable<typeof navigation>, discard = false) {
    if (writing && !discard) {
      setNavigation(next);
      return;
    }
    setNavigation(null);
    setDirty(false);
    controller.invalidatePreview();
    controller.closeViewer();
    if (discard) {
      setDrafts({ form: false, decision: false });
      setArchiveReason("");
    }
    if (next.action === "address") return;
    if (discard) {
      // Refreshing can return the same revision, so explicitly reset the editors' local state.
      setAddress((current) => ({ ...current, count: current.count + 1 }));
    }
    if (next.action === "new") {
      setNewId(crypto.randomUUID());
      setCreating(true);
    } else {
      setCreating(false);
      void controller.refresh(next.id);
    }
  }
  function save(payload: CoverageRequirementPayload) {
    if (!editorId) return;
    const shared = { requirementId: editorId, expectedReferenceRevision: workspace.referenceRevision, operationKey: crypto.randomUUID(), payload };
    void controller.mutate({ kind: "requirement", actorId: scope.actorId, versionId: scope.versionId, request: actualValue ? { ...shared, operation: "update", expectedRevision: actualValue.revision } : { ...shared, operation: "create", expectedRevision: 0 } });
  }

  const scopeLabel = (requirement: CoverageWorkspace["requirements"][number]) =>
    requirement.scope.mode === "whole_project" ? "Ensemble de l'affaire" : requirement.scope.mode === "unspecified" ? "Non précisé"
      : [requirement.scope.zoneId, requirement.scope.networkId].filter(Boolean)
        .map((id) => workspace.dimensions.find((dimension) => dimension.id === id)?.label ?? "Périmètre indisponible").join(" - ");
  const pendingActions = <>
    <Button disabled={busy || Boolean(controller.storageError)} onClick={() => void controller.mutate()}>Reprendre l&apos;enregistrement</Button>
    <Button variant="outline" disabled={busy} onClick={() => void controller.abandon()}>Abandonner la demande et actualiser</Button>
  </>;

  /** One notice at a time: the question the member must answer, then an error, a request to resume, and why nothing can be added. */
  function notice() {
    if (navigation) return <Alert variant="warning"><p>La saisie contient des modifications non enregistrées.</p>{navigation.action === "address" ? <p className="mt-1 text-sm">Le lien ouvre une autre exigence. Rien n&apos;est enregistré.</p> : null}<div className="mt-4 flex flex-wrap gap-2"><Button variant="outline" onClick={() => { if (navigation.action === "address") setAddress({ ...address, incoming: null }); setNavigation(null); }}>Continuer la saisie</Button><Button onClick={() => navigate(navigation, true)}>Abandonner les modifications</Button></div></Alert>;
    if (controller.storageError) return <Alert variant="danger"><p>{controller.storageError}</p><div className="mt-4 flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={controller.retryStorage}>Réessayer la reprise</Button><Button variant="outline" disabled={busy} onClick={() => void controller.abandon()}>Abandonner la demande et actualiser</Button></div></Alert>;
    if (controller.failure || controller.workspaceUnavailable) return <Alert variant="danger">
      <p>Vérification indisponible : {controller.failure?.message ?? "Actualisez la revue avant une nouvelle décision."}</p>
      <p className="mt-1 text-sm">Informations de la dernière lecture réussie.</p>
      {controller.pending ? <p className="mt-1 text-sm">Un enregistrement attend son résultat : reprenez-le. Abandonner n&apos;annule pas un enregistrement déjà fait.</p> : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {controller.pending ? pendingActions : null}
      </div>
    </Alert>;
    if (controller.pending) return <Alert variant="warning"><p>Un enregistrement attend son résultat : reprenez-le.</p>
      <div className="mt-4 flex flex-wrap gap-2">{pendingActions}</div>
      <p className="mt-2 text-sm">Abandonner n&apos;annule pas un enregistrement déjà fait.</p>
    </Alert>;
    if (!workspace.canWrite) return <Alert variant="info">Revue en lecture seule : {workspace.readOnlyReason === "version" ? "le devis n'est plus un brouillon." : workspace.readOnlyReason === "archived" ? "l'affaire est archivée." : "votre rôle ne permet pas de modifier cette revue."}</Alert>;
    if (!referenceAvailable) return <Alert variant="info">Confirmez d&apos;abord la <Link className="underline" href={`/dashboard/estimates/${scope.versionId}/source-review`} prefetch={false}>référence CCTP</Link> avant d&apos;ajouter des exigences.</Alert>;
    return null;
  }

  return <div className={reading.reviewStack}>
    {notice()}
    {controller.receipt ? <p role="status" className="text-sm font-medium text-success">{controller.receipt.replayed ? "Enregistrement déjà réalisé : le même reçu a été retrouvé." : "Enregistrement confirmé par le serveur."}</p> : null}

    <RegisterCard flush aria-label="Exigences identifiées" title="Exigences identifiées"
      actions={<>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => navigate({ action: "refresh", id: selected?.id })}>Actualiser les exigences</Button>
        <Button variant={editorId ? "outline" : "primary"} size="sm" disabled={disabled || !referenceAvailable} onClick={() => navigate({ action: "new" })}>Ajouter une exigence</Button>
      </>}>
      {workspace.counts.total > 0 ? <p className="px-6 pb-4 text-sm text-muted-foreground">
        {plural(workspace.counts.total, "exigence")} - {workspace.counts.validities.needs_review} à revérifier. Le CCTP peut en contenir d&apos;autres.
      </p> : null}
      <div className="flex flex-wrap gap-2 px-6 pb-4 empty:hidden">{Object.entries(treatmentLabels).map(([key, label]) => {
        const count = workspace.counts.treatments[key as keyof typeof treatmentLabels];
        return count > 0 ? <Badge key={key} variant="outline">{label} : {count}</Badge> : null;
      })}</div>
      {workspace.requirements.length === 0 ? <RegisterCardNote>Aucune exigence enregistrée.</RegisterCardNote> : <RegisterTableScroll label="Liste des exigences" className="register-table-frame">
        <table className="register-table" data-register="synthese">
          <caption className="sr-only">Traitement et validité des exigences identifiées</caption>
          <thead><tr><th scope="col">Prescription</th><th scope="col" data-fold-below="48">Périmètre</th><th scope="col">Traitement</th><th scope="col">Validité</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>{workspace.requirements.map((requirement) => <tr key={requirement.id} data-testid={`coverage-requirement-${requirement.id}`} aria-current={!creating && selected?.id === requirement.id ? "true" : undefined}>
            <td className="w-full max-w-0 min-w-48">
              <div className="flex min-w-0 items-center gap-2"><OneLine>{requirement.prescription}</OneLine>{requirement.archived ? <Badge size="sm">Archivée</Badge> : null}</div>
              <span data-unfold-below="48" className="text-xs text-muted-foreground">{scopeLabel(requirement)}</span>
            </td>
            <td data-fold-below="48" className="whitespace-nowrap">{scopeLabel(requirement)}</td>
            <td className="whitespace-nowrap">{treatmentLabels[requirement.treatment]}</td>
            <td className="whitespace-nowrap"><Badge size="sm" variant={controller.workspaceUnavailable ? "neutral" : requirement.validity === "current" ? "success" : requirement.validity === "needs_review" ? "warning" : "neutral"}>{controller.workspaceUnavailable ? "Dernière lecture : " : ""}{validityLabels[requirement.validity]}</Badge></td>
            <td className="text-end"><Button variant="outline" size="sm" disabled={busy} onClick={() => navigate({ action: "select", id: requirement.id })}>Ouvrir l&apos;exigence</Button></td>
          </tr>)}</tbody>
        </table>
      </RegisterTableScroll>}
      {workspace.nextAfterId ? <div className="border-t border-border-subtle px-6 py-2"><Button variant="outline" size="sm" disabled={busy || dirty} onClick={() => void controller.more("list")}>Afficher les exigences suivantes</Button></div> : null}
    </RegisterCard>

    {editorId ? <section aria-label="Exigence sélectionnée" data-testid={`coverage-editor-${editorId}`} className={reading.reviewPanel}>
      <h2 className={reading.reviewTitle}>{actualValue ? "Revue de l'exigence" : "Nouvelle exigence"}</h2>
      <CoverageRequirementForm key={`${editorId}:${actualValue?.revision ?? "new"}:${address.count}`} versionId={scope.versionId} value={actualValue} activeCopyId={workspace.activeCopyId} dimensions={workspace.dimensions}
        proposedTarget={proposed?.target ?? null}
        disabled={disabled || Boolean(actualValue?.archived)} onSave={save} onDirty={setDirty} onDraft={onFormDraft} onChanged={controller.invalidatePreview}
        onDimension={(request) => void controller.mutate({ kind: "dimension", actorId: scope.actorId, versionId: scope.versionId, request })}
        onConsult={(citation) => { if (actualValue) void controller.consult(citation, actualValue.revision); }} />
      {actualValue ? <div className="mt-4 space-y-4"><CoverageDecisionPanel key={`${actualValue.id}:${actualValue.revision}:${workspace.referenceRevision}:${address.count}`} onDraft={onDecisionDraft} requirement={actualValue} proposedTreatment={proposed?.treatment ?? null} preview={controller.preview} disabled={disabled || actualValue.archived} dirty={dirty} unavailable={controller.workspaceUnavailable}
        onPreview={() => void controller.prepareDecision(actualValue.id)} onDecide={(request) => void controller.mutate({ kind: "decision", actorId: scope.actorId, versionId: scope.versionId, request })} />
        <details className="border-t border-border pt-4"><summary className="cursor-pointer text-sm font-medium">{actualValue.archived ? "Réouvrir l'exigence" : "Archiver l'exigence"}</summary><p className="mt-2 text-sm text-muted-foreground">L&apos;historique est conservé. L&apos;exigence sort des comptes, sans devenir une exclusion.</p>
          <label className="mt-4 block space-y-1 text-sm"><span>Motif d&apos;archivage ou de réouverture</span><Textarea value={archiveReason} maxLength={1000} disabled={disabled || dirty} onChange={(event) => setArchiveReason(event.target.value)} /></label>
          <Button className="mt-4" variant="outline" disabled={disabled || dirty || !archiveReason.trim()} onClick={() => void controller.mutate({ kind: "requirement", actorId: scope.actorId, versionId: scope.versionId, request: {
            operation: actualValue.archived ? "reopen" : "archive", requirementId: actualValue.id, expectedRevision: actualValue.revision, expectedReferenceRevision: workspace.referenceRevision, operationKey: crypto.randomUUID(), reason: archiveReason.trim(),
          } })}>{actualValue.archived ? "Réouvrir avec ce motif" : "Archiver avec ce motif"}</Button></details>
      </div> : null}
    </section> : null}

    {controller.viewer ? <section aria-label="Consultation du passage cité" className={reading.reviewPanel}>
      <div className="flex flex-wrap items-start justify-between gap-4"><h2 ref={viewerHeading} tabIndex={-1} className={reading.panelTitle}>Consultation du passage cité</h2><Button variant="ghost" onClick={controller.closeViewer}>Fermer la consultation</Button></div>
      <p className="mt-2 text-sm">{controller.viewer.fileName} - page physique {controller.viewer.page} - empreinte vérifiée {controller.viewer.sha256.slice(0, 12)}…</p>
      <PdfNavigation url={controller.viewer.url} name={controller.viewer.fileName} page={controller.viewer.page}>
        <iframe title="Copie conservée du CCTP" src={`${controller.viewer.url}#page=${controller.viewer.page}`} className="my-4 h-[65vh] w-full rounded-control border border-border" />
      </PdfNavigation>
      <a className="text-sm underline" href={`${controller.viewer.url}#page=${controller.viewer.page}`} target="_blank" rel="noopener noreferrer">Ouvrir cette copie dans un nouvel onglet</a>
      <label className="mt-4 flex items-start gap-2 text-sm"><input type="checkbox" disabled={disabled || dirty || controller.viewer.copyId !== workspace.activeCopyId} checked={controller.humanVerified} onChange={(event) => controller.setHumanVerified(event.target.checked)} /><span>J&apos;ai vérifié ce passage dans cette copie</span></label>
      <Button className="mt-4" disabled={disabled || dirty || !controller.humanVerified || controller.viewer.copyId !== workspace.activeCopyId} onClick={() => { const citation = selected?.citations.find((value) => value.id === controller.viewer?.citationId); if (citation) void controller.verify(citation); }}>Vérifier la citation</Button>
    </section> : null}

    {selected ? <section aria-label="Historique de l'exigence" className={reading.reviewPanel}><h2 className={reading.reviewTitle}>Historique de l&apos;exigence</h2>
      {workspace.history.length ? <ol className="space-y-4">{workspace.history.map((event) => <li key={event.id} data-testid={`coverage-event-${event.id}`} className="border-l-2 border-border pl-4 text-sm"><p className="font-medium">{event.decision ? treatmentLabels[event.decision.treatment] : ({ "requirement.create": "Exigence créée", "requirement.update": "Exigence modifiée", "requirement.archive": "Exigence archivée", "requirement.reopen": "Exigence réouverte", "citation.verify": "Citation vérifiée", decision: "Décision" })[event.operation]}</p><p className="text-muted-foreground">{sourceReferenceDate(event.occurredAt)}</p>{event.reason ? <p>{event.reason}</p> : null}{event.decision ? <details className="mt-2"><summary className="cursor-pointer font-medium">Consulter les faits de cette décision</summary><div className="mt-4"><CoverageDecisionEvidence decision={event.decision} /></div></details> : null}</li>)}</ol> : <p className="text-sm text-muted-foreground">Aucun événement dans cette page de l&apos;historique.</p>}
      {workspace.nextBeforeEvent ? <Button className="mt-4" variant="outline" disabled={busy || dirty} onClick={() => void controller.more("history")}>Afficher les événements précédents</Button> : null}
    </section> : null}
  </div>;
}
