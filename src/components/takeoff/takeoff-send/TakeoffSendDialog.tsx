"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useToast } from "@/components/feedback/toast-provider";
import { TAKEOFF_APPLY_SENT_TITLE, takeoffApplySentDescription } from "@/components/takeoff/review/useTakeoffReviewSupport";
import { TakeoffApplyGuardSection } from "@/components/takeoff/takeoff-apply-wizard/TakeoffApplyGuardSection";
import { TakeoffPageDecisionsPanel } from "@/components/takeoff/takeoff-apply-wizard/TakeoffPageDecisionsPanel";
import { forcedOverrideOf, type ForcedDrafts } from "@/components/takeoff/takeoff-apply-wizard/forced-drafts";
import {
  currentConfirmationChoices,
  initialConfirmationDraft,
  NO_CONFIRMATION_CHOICES,
  recordConfirmationChoices,
  resolveConfirmation,
  type ConfirmationDraft,
  type RevisedConfirmationDraft,
} from "@/components/takeoff/takeoff-apply-wizard/page-decisions";
import { sendVersionOf, TAKEOFF_SEND_NAME } from "@/components/takeoff/send-dialog/send-destination";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { TaskDialogContent, TaskOutcome, TaskReason, TaskSection } from "@/components/ui/task-dialog";
import { releaseEstimateDraftLock } from "@/lib/estimates/client-locks";
import { ensureTakeoffApplyDraftLock } from "@/lib/takeoff/apply-draft-lock";
import { isTakeoffApiError, patchTakeoffItems, previewTakeoffSend, sendTakeoffJobToEstimate, settleTakeoffSendDuplicates } from "@/lib/takeoff/client";
import { FORCE_MESSAGES, needsEquippedSurfaceBeforeSend } from "@/lib/takeoff/force-reasons";
import { MEDIUM_CONFIDENCE_CEILING, type ApplyGuardResult } from "@/lib/takeoff/guards";
import type { TakeoffPageDecision } from "@/lib/takeoff/page-replacement-contracts";
import type {
  TakeoffSendDestination,
  TakeoffSendDuplicates,
  TakeoffSendEstimateLine,
  TakeoffSendPlanScope,
  TakeoffSendPreviewResponse,
  TakeoffSendResponse,
  TakeoffSendSectionChoice,
} from "@/lib/takeoff/send-contracts";
import { TAKEOFF_ITEM_BATCH_MAX } from "@/lib/takeoff/types";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

const quantity = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const RESERVATION_LABELS: Record<TakeoffSendPreviewResponse["reservations"][number]["kind"], string> = {
  entered_hypothesis: "hypothèse saisie",
  estimated: "quantité estimée",
  non_observable: "quantité non observable sur le plan",
  entered: "quantité saisie",
  to_review: "à revoir (confiance ou contrôle)",
};

const CHANGE_LABELS: Record<TakeoffSendEstimateLine["change"], string> = { created: "nouvelle ligne", changed: "ligne modifiée", removed: "ligne retirée" };

const destinationKey = (destination: TakeoffSendDestination) => destination.kind === "existing_draft" ? `draft:${destination.version_id}`
  : destination.kind === "version_copy" ? `copy:${destination.source_version_id}` : "first";

/** Where the estimator lands once sent: the version's editor, on the first line created, else the first one fed. */
function landingHref(response: TakeoffSendResponse) {
  const editor = `/dashboard/estimates/${encodeURIComponent(response.version_id)}/edit`;
  const lineId = response.lines_created[0] ?? response.lines_updated[0];
  return lineId ? `${editor}?focusItemId=${encodeURIComponent(lineId)}` : editor;
}

type Props = {
  open: boolean;
  jobId: string;
  isAdmin: boolean;
  jobLevel: string | null;
  targetedReviewHref?: string;
  onOpenChange: (open: boolean) => void;
  /** The review's own state once sent, before the landing. */
  onSent: (response: TakeoffSendResponse) => void;
  /** Lines of the takeoff changed from here (duplicates counted once, or put back): the review behind reads them again. */
  onLinesChanged?: () => void;
  /** What the member should know of this takeoff before sending it (the host's). */
  reminder?: ReactNode;
};

/**
 * « Envoyer au devis » for a takeoff of an affaire (lot 2, M2): the destination (the first draft the confirmation
 * creates, a draft of the affaire, or a copy of an issued version), the section, the lines of the estimate as the send
 * leaves them (its dry run: rounded lengths, grouped lines, the lines a page decision changes or removes), the measures
 * sent, the reservations and the controls evaluated for that destination. Nothing is written before the confirmation,
 * which names what leaves and where (« Créer le devis et y envoyer 3 lignes », « Envoyer 3 lignes dans V2 »); the server
 * sends what this preview showed or refuses, and the preview is read again. The pages already in the estimate are
 * decided first: the preview is computed again with those decisions, and confirmed with them. A confirmation keeps its
 * request id across a timeout: sent again, it returns the receipt instead of sending twice. Once sent, the host closes
 * the dialog, a toast says what arrived, and the estimate opens on the first line written.
 */
export function TakeoffSendDialog(props: Props) {
  return <TakeoffSendScreen key={props.jobId} {...props} />;
}

function TakeoffSendScreen({ open, jobId, isAdmin, jobLevel, targetedReviewHref, onOpenChange, onSent, onLinesChanged, reminder }: Props) {
  const toast = useToast();
  const router = useRouter();
  const [request, setRequest] = useState<{ destination?: TakeoffSendDestination; section?: TakeoffSendSectionChoice;
    page_decisions?: TakeoffPageDecision[]; read: number }>({ read: 0 });
  const [preview, setPreview] = useState<{ read: number; data: TakeoffSendPreviewResponse | null; error: string | null } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [settling, setSettling] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [forcedDrafts, setForcedDrafts] = useState<ForcedDrafts>({});
  const [pageChoices, setPageChoices] = useState<RevisedConfirmationDraft>(NO_CONFIRMATION_CHOICES);
  // One id per confirmation of one preview: a retry after a timeout replays it, a new preview gets a new one.
  const requestId = useRef<string | null>(null);
  const pending = useRef(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const read = request.read;
    void previewTakeoffSend(jobId, { ...(request.destination ? { destination: request.destination } : {}),
      ...(request.section ? { section: request.section } : {}),
      ...(request.page_decisions ? { page_decisions: request.page_decisions } : {}) }, { signal: controller.signal }).then(
      (data) => { if (!controller.signal.aborted) { requestId.current = null; setPreview({ read, data, error: null }); } },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        // The destination asked for no longer exists (another version appeared): ask for the one the server proposes.
        if (isTakeoffApiError(error) && error.status === 409 && request.destination) {
          setSubmitError(error.message);
          setRequest((current) => ({ read: current.read + 1 }));
          return;
        }
        setPreview({ read, data: null, error: isTakeoffApiError(error) || error instanceof Error ? error.message
          : "Impossible de calculer l’aperçu de l’envoi." });
      });
    return () => controller.abort();
  }, [jobId, open, request]);

  const current = preview?.read === request.read ? preview : null;
  const data = current?.data ?? null;
  const loading = open && current === null;

  const proposal = data?.page_proposal && data.page_proposal.pages.length > 0 ? data.page_proposal : null;
  const pageDraft = useMemo<ConfirmationDraft | null>(() => {
    if (!proposal) return null;
    const initial = initialConfirmationDraft(proposal);
    const choices = currentConfirmationChoices(pageChoices, proposal);
    return { ...choices, pairs: { ...initial.pairs, ...choices.pairs } };
  }, [proposal, pageChoices]);
  const pageResolution = useMemo(() => (proposal && pageDraft ? resolveConfirmation(proposal, pageDraft) : null), [proposal, pageDraft]);
  const pagesReady = pageResolution?.complete ?? true;
  // The decisions made, once complete, are previewed: the outcome shown, and confirmed, is the one they give.
  const decided = pageResolution?.complete ? pageResolution.payload : null;
  useEffect(() => {
    if (!decided || JSON.stringify(decided) === JSON.stringify(request.page_decisions ?? [])) return;
    setRequest((currentRequest) => ({ ...currentRequest, page_decisions: decided, read: currentRequest.read + 1 }));
  }, [decided, request.page_decisions]);

  const guardResult = useMemo<ApplyGuardResult | null>(() => {
    if (!data) return null;
    // A line whose only doubt is a duplicate offered to be counted once is said there, not a second time here.
    const offered = new Set(data.duplicates?.open.map((line) => line.item_id));
    return {
      passed: data.controls.blocked_items.length === 0,
      // The server's own guard result for this destination, its codes as it wrote them.
      blocked_items: data.controls.blocked_items as unknown as ApplyGuardResult["blocked_items"],
      medium_items: data.controls.medium_items.filter((item) => !offered.has(item.item_id)
        || item.confidence === null || item.confidence < Math.max(data.controls.threshold, MEDIUM_CONFIDENCE_CEILING)
        || item.rule_failures?.some((failure) => failure.code !== "ZONE_OVERLAP_DUPLICATE")) as unknown as ApplyGuardResult["medium_items"],
      threshold: data.controls.threshold,
    };
  }, [data]);
  const guardBlocking = guardResult !== null && !guardResult.passed;
  // Only an outcome the dry run computed is confirmed: the lines the member sees are the ones written.
  const busy = submitting || settling;
  const sendable = !!data && !data.blocked && data.impact.sent_count > 0 && !busy && pagesReady && data.estimate_lines !== null;
  const canConfirm = sendable && !guardBlocking;
  const canOverride = sendable && isAdmin && guardBlocking;

  const readAgain = useCallback((next?: { destination?: TakeoffSendDestination; section?: TakeoffSendSectionChoice }) => {
    setRequest((currentRequest) => ({ destination: next ? next.destination : currentRequest.destination,
      section: next ? next.section : currentRequest.section,
      page_decisions: next ? undefined : currentRequest.page_decisions, read: currentRequest.read + 1 }));
  }, []);

  const confirm = async (override: boolean) => {
    if (!data?.destination || !data.section || pending.current) return;
    const forced = override && guardResult ? forcedOverrideOf(guardResult.blocked_items, forcedDrafts) : null;
    if (override && !forced) return;
    pending.current = true;
    setSubmitting(true);
    setSubmitError(null);
    requestId.current ??= crypto.randomUUID();
    const destination = data.destination;
    const lockVersionId = destination.kind === "existing_draft" ? destination.version_id : null;
    let releaseLock = false;
    let response: TakeoffSendResponse | null = null;
    try {
      if (lockVersionId) {
        const lock = await ensureTakeoffApplyDraftLock(lockVersionId);
        if (!lock.acquired) {
          setSubmitError(lock.errorMessage ?? "Impossible d'acquérir le verrou de brouillon de la version cible.");
          return;
        }
        releaseLock = lock.shouldRelease;
      }
      response = await sendTakeoffJobToEstimate(jobId, {
        request_id: requestId.current, fingerprint: data.fingerprint, destination,
        section: data.section.kind === "existing" ? { kind: "existing", id: data.section.id } : { kind: "new", ...(data.section.outline && { outline: true }) },
        page_decisions: request.page_decisions ?? [],
        ...(forced ? { override: true, forced_items: forced.forced_items, forced_justifications: forced.forced_justifications } : {}),
      });
    } catch (error) {
      const message = isTakeoffApiError(error) || error instanceof Error ? error.message : "Erreur lors de l'envoi au tableau de chiffrage.";
      setSubmitError(message);
      // A refusal reads the preview again (a new confirmation, a new id); a timeout keeps the id for « Réessayer ».
      if (isTakeoffApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408) {
        requestId.current = null;
        readAgain();
      }
    } finally {
      if (releaseLock && lockVersionId) await releaseEstimateDraftLock(lockVersionId).catch(() => false);
      pending.current = false;
      setSubmitting(false);
    }
    if (!response) return;
    // The send of one plan says which plan arrived: the estimate opens on the first line it wrote.
    const planName = data.plan_scope ? data.plan_scope.plan_name ?? "sans nom" : null;
    toast.success({ title: planName ? `Plan « ${planName} » envoyé au tableau de chiffrage` : TAKEOFF_APPLY_SENT_TITLE,
      description: takeoffApplySentDescription(response) });
    onSent(response);
    router.push(landingHref(response));
  };

  /** One gesture on the lines two sheets both draw; the preview, read again, shows what the takeoff now holds. */
  const settle = async (gesture: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setSettling(true);
    setSubmitError(null);
    try {
      await gesture();
    } catch (error) {
      setSubmitError(isTakeoffApiError(error) || error instanceof Error ? error.message : "Les doublons n’ont pas pu être enregistrés.");
    } finally {
      pending.current = false;
      setSettling(false);
      onLinesChanged?.();
      readAgain();
    }
  };
  const countOnce = () => settle(() => settleTakeoffSendDuplicates(jobId, { fingerprint: data!.fingerprint,
    ...(request.destination ? { destination: request.destination } : {}), ...(request.section ? { section: request.section } : {}),
    ...(request.page_decisions ? { page_decisions: request.page_decisions } : {}) }));
  const putBack = (lines: TakeoffSendDuplicates["settled"]) => settle(async () => {
    for (let offset = 0; offset < lines.length; offset += TAKEOFF_ITEM_BATCH_MAX) {
      const { results } = await patchTakeoffItems(jobId, { items: lines.slice(offset, offset + TAKEOFF_ITEM_BATCH_MAX).map((line) => ({
        item_id: line.item_id, updated_at: line.updated_at,
        fields: line.restores === null ? { is_excluded: false, exclusion_reason: null } : { quantity: line.restores } })) });
      const refused = results.find((result) => !result.success);
      if (refused) throw new Error(refused.error ?? "Des longueurs n’ont pas pu être rétablies.");
    }
  });

  const handleOpenChange = (next: boolean) => {
    if (busy && !next) return;
    onOpenChange(next);
  };
  const sentCount = data?.impact.sent_count ?? 0;
  const lines = plural(sentCount, "ligne", "lignes");
  const version = sendVersionOf(data?.destination_label);
  // A send the server refuses with its reason only (a draft that holds DPGF lines, a takeoff already sent, not finished
  // or read-only) has read no line: « 0 ligne » would read as a takeoff with nothing retained. A refusal that comes
  // with its lines (a destination to choose, a locked draft) keeps its counts.
  const uncounted = !!data?.blocked && data.engine === null && data.lines.length === 0 && data.blocked.reason !== "no_line";
  const headline = !data?.destination || uncounted ? null
    : data.destination.kind === "first_draft" ? `Créer un brouillon et y envoyer ${lines}`
    : data.destination.kind === "version_copy" ? `Copier la version émise et y envoyer ${lines}`
    : `Envoyer ${lines} dans ${data.destination_label ?? "le brouillon"}`;
  // What and where, short: the outcome block says the rest.
  const confirmLabel = submitting ? "Envoi…" : !data?.destination || uncounted ? "Envoyer au devis"
    : data.destination.kind === "first_draft" ? `Créer le devis et y envoyer ${lines}`
      : data.destination.kind === "version_copy" ? `Créer la copie et y envoyer ${lines}`
        : `Envoyer ${lines} dans ${version?.short ?? "le brouillon"}`;
  const guardMessage = data?.controls.blocked_items.some(needsEquippedSurfaceBeforeSend) ? FORCE_MESSAGES.equippedArea
    : "Des lignes sont bloquées par les contrôles : seul un administrateur peut forcer leur envoi.";
  // The one line beside the confirmation: the first reason it is disabled, kept beside a refusal (the frame lets only the
  // reassurance give way to one).
  const note: ReactNode = submitting ? "Envoi en cours : rien d’autre n’est possible avant sa réponse."
    : current?.error ? <TaskReason kind="blocking">L’aperçu n’a pas pu être calculé.</TaskReason>
      : loading ? "Calcul de l’aperçu de l’envoi…"
        : data?.blocked ? <TaskReason kind={data.blocked.reason === "choose_destination" ? "proposed" : "blocking"}>{data.blocked.message}</TaskReason>
          : !pagesReady || data?.outcome_pending === "page_decisions"
            ? <TaskReason kind="proposed">Décidez des pages déjà au devis : les lignes du devis s’affichent ensuite, et l’envoi se confirme sur elles.</TaskReason>
            // The server holds the outcome back for a member who cannot force: « seul un administrateur » is said to them.
            : data?.outcome_pending === "blocked" || (guardBlocking && !isAdmin) ? <TaskReason kind="blocking">{guardMessage}</TaskReason>
              : guardBlocking ? <TaskReason kind="blocking">Des lignes sont bloquées par les contrôles : forcez leur application ci-dessus, chacune avec son motif et sa justification.</TaskReason>
                : data && sentCount === 0 ? <TaskReason kind="blocking">Aucune ligne retenue à envoyer.</TaskReason>
                  : null;
  const noteId = `takeoff-send-note-${jobId}`;
  const decisions = !!proposal || (!!data && !data.blocked && (guardBlocking || (jobLevel === "C" && !!guardResult?.medium_items.length)));
  // What is counted twice depends on the pages to decide: it follows them.
  const duplicates = data?.duplicates ? <SendDuplicates id={`takeoff-send-duplicates-${jobId}`} duplicates={data.duplicates} settling={settling}
    disabled={busy || loading} onCountOnce={() => void countOnce()} onPutBack={(lines) => void putBack(lines)} /> : null;
  const shownPlan = data?.plan_scope ? data.plan_scope.plan_name ?? "sans nom" : null;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange} closeOnOutsidePress={!busy}>
      <TaskDialogContent showCloseButton={!busy} title="Envoyer au devis" name={TAKEOFF_SEND_NAME}
        meta={shownPlan ? <OneLine>{shownPlan}</OneLine> : !data ? null : uncounted ? "Métré de l’affaire"
          : `Métré de l’affaire · ${plural(data.lines.length, "mesure retenue", "mesures retenues")}`}
        bodyLabel="Contenu de l’envoi" footerNote={note} footerNoteId={noteId}
        // A lost answer may have written: its own message says so, and the reassurance gives way to it.
        footerReassurance="Rien n’est écrit dans un devis avant votre confirmation : ni version, ni section, ni quantité."
        footerAlert={submitError ? (
          <p role="alert" className="m-0 flex items-start gap-2 text-sm text-danger">
            <StateSign kind="blocking" className="mt-1" /><span>{submitError}</span>
          </p>
        ) : null}
        actions={<>
          <Button variant="outline" className="h-10" onClick={() => handleOpenChange(false)} disabled={busy}>Annuler</Button>
          <Button className="h-10" onClick={() => void confirm(false)} disabled={!canConfirm} aria-describedby={noteId}>{confirmLabel}</Button>
        </>}>
        {reminder}
        {loading && !data ? <p className="m-0 text-sm text-muted-foreground">Calcul de l’aperçu de l’envoi…</p> : null}
        {current?.error ? (
          <Alert variant="danger">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="min-w-0">{current.error}</p>
              <Button type="button" variant="outline" size="sm" onClick={() => readAgain()}>Réessayer</Button>
            </div>
          </Alert>
        ) : null}
        {data ? <SendOutcome data={data} headline={headline} uncounted={uncounted} disabled={busy}
          onDestinationChange={(destination) => { setForcedDrafts({}); setPageChoices(NO_CONFIRMATION_CHOICES); readAgain({ destination }); }}
          onSectionChange={(section) => { readAgain({ destination: data.destination ?? undefined, section }); }} /> : null}
        {proposal ? null : duplicates}
        {/* The decisions come before the tables: the confirmation waits for them. */}
        {decisions ? (
          <TaskSection id={`takeoff-send-decisions-${jobId}`} title="Choix à faire avant l’envoi">
            {proposal ? (
              <TakeoffPageDecisionsPanel proposal={proposal} error={null} loading={false} draft={pageDraft} disabled={busy}
                onDraftChange={(next) => setPageChoices((choices) => recordConfirmationChoices(choices, next, proposal))}
                onRetry={() => readAgain()} />
            ) : null}
            {data && !data.blocked ? (
              <TakeoffApplyGuardSection guardBlocking={guardBlocking} guardResult={guardResult} isAdmin={isAdmin} canOverride={canOverride}
                forcedDrafts={forcedDrafts} onForcedDraftsChange={setForcedDrafts} onOverrideConfirm={() => void confirm(true)}
                onReturnToReview={() => handleOpenChange(false)} targetedReviewHref={targetedReviewHref} isLevelC={jobLevel === "C"}
                disabled={busy} />
            ) : null}
          </TaskSection>
        ) : null}
        {proposal ? duplicates : null}
        {data ? <SendLines data={data} /> : null}
        {data ? <SendLeftOut data={data} /> : null}
        {data?.plan_scope ? <PlanScope scope={data.plan_scope} /> : null}
      </TaskDialogContent>
    </Dialog>
  );
}

const UNREAD_LABELS: Record<TakeoffSendPlanScope["unread"][number]["state"], string> = {
  queued: "en attente de lecture", running: "en lecture", failed: "lecture en échec", canceled: "lecture arrêtée",
  not_started: "lecture non démarrée",
};

/** What the controls between takeoffs say for this destination, each one evaluated or not as it ran. */
function crossTakeoffSummary(data: TakeoffSendPreviewResponse) {
  const { controls } = data;
  if (controls.cross_takeoff === null) {
    return "Doublons et couverture entre métrés : comparaison au devis disponible à l’envoi, une fois la destination choisie.";
  }
  // The send of one plan is also compared with the affaire's other plans already read (« 2 autres plans déjà lus »), and
  // never with a plan not read or not compared, which the summary says.
  const scope = data.plan_scope ?? null;
  const peers = scope && scope.compared.length > 0 ? plural(scope.compared.length, "autre plan déjà lu", "autres plans déjà lus") : null;
  const outside = scope && scope.unread.length + scope.never_read.length + scope.uncompared.grouped + scope.uncompared.outside_request > 0
    ? ", hors plans non lus ou non comparés" : "";
  const where = (controls.evaluated_for === "existing_draft" ? `avec les métrés de ce brouillon${peers ? ` et ${peers}` : ""}`
    : controls.evaluated_for === "version_copy" ? `avec les métrés de la version copiée${peers ? ` et ${peers}` : ""}`
      : peers ? `avec ${peers} de l’affaire, ce nouveau devis ne portant encore aucun autre métré`
        : "pour ce nouveau devis, qui ne porte encore aucun autre métré") + outside;
  const { duplicates, coverage } = controls.cross_takeoff;
  if (duplicates === coverage) {
    return duplicates === "evaluated" ? `Doublons et couverture entre métrés : vérifiés ${where}.`
      : "Doublons et couverture entre métrés : non évalués : aucune ligne de ce métré ne porte les repères qu’ils comparent.";
  }
  const notEvaluated = "non évaluée : aucune ligne de ce métré ne porte les repères qu’elle compare";
  return duplicates === "evaluated"
    ? `Doublons entre métrés : vérifiés ${where}. Couverture entre métrés : ${notEvaluated}.`
    : `Couverture entre métrés : vérifiée ${where}. Doublons entre métrés : non évalués : aucune ligne de ce métré ne porte les repères qu’ils comparent.`;
}

/**
 * What the send leads to, read first: the lines of the takeoff that leave against those left out, and where they go (the
 * estimate, its status, the section), with the choices that change it under.
 */
function SendOutcome({ data, headline, uncounted, disabled, onDestinationChange, onSectionChange }: {
  data: TakeoffSendPreviewResponse;
  headline: string | null;
  /** The send is refused before its lines are read: none is counted. */
  uncounted: boolean;
  disabled: boolean;
  onDestinationChange: (destination: TakeoffSendDestination) => void;
  onSectionChange: (section: TakeoffSendSectionChoice) => void;
}) {
  const sent = data.impact.sent_count;
  const leftOut = data.left_out.length;
  const kind = data.destination?.kind ?? null;
  const version = sendVersionOf(data.destination_label);
  const accumulated = data.impact.accumulated_count;
  return (
    <TaskOutcome label="Résultat de l’envoi"
      figure={uncounted ? { label: "Lignes du métré", value: "—",
        note: data.destination ? "Lignes non comptées : ce devis ne peut pas recevoir ce métré."
          : "Lignes non comptées." }
      : { label: "Lignes du métré", value: String(sent), unit: sent > 1 ? "lignes partent" : "ligne part",
        note: [leftOut > 0 ? plural(leftOut, "ligne écartée", "lignes écartées") : null,
          accumulated > 0 ? `${plural(accumulated, "s’ajoute", "s’ajoutent")} à une ligne existante` : null]
          .filter(Boolean).join(" · ") || undefined }}
      segments={uncounted ? undefined : [{ value: sent, tone: "ink", label: "Partent" }, { value: leftOut, tone: "soft", label: "Écartées" }]}
      barLabel="Lignes du métré"
      details={[
        { term: "Devis", mono: false, value: kind === null ? "À choisir" : kind === "first_draft" ? "Nouveau devis"
          : kind === "version_copy" ? "Copie de la version émise" : version?.name ?? "Brouillon" },
        { term: "Statut", mono: false, value: kind === null ? "—" : kind === "existing_draft" ? "Brouillon" : "Créé à la confirmation" },
        { term: "Section", mono: false, value: !data.section ? "—" : data.section.kind === "new" && !data.section.outline ? "Nouvelle" : data.section.title },
      ]}>
        {data.destinations.length > 1 ? (
          <div>
            <label htmlFor="takeoff-send-destination-choice" className="block text-xs font-semibold text-foreground-secondary">
              Devis qui reçoit le métré
            </label>
            <NativeSelect id="takeoff-send-destination-choice" size="sm" className="mt-1 w-full" disabled={disabled}
              value={data.destination ? destinationKey(data.destination) : ""}
              onChange={(event) => {
                const chosen = data.destinations.find((option) => destinationKey(option.destination) === event.target.value);
                if (chosen) onDestinationChange(chosen.destination);
              }}>
              <option value="" disabled>Choisir la destination</option>
              {data.destinations.map((option) => (
                // Said before the choice: a draft made from the DPGF refuses a whole takeoff.
                <option key={destinationKey(option.destination)} value={destinationKey(option.destination)}>
                  {option.label}{option.blocked === "dpgf_reconciliation_required" ? " (lignes DPGF : envoi impossible)" : ""}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        {headline ? <p className="m-0 text-xs text-muted-foreground">{headline}</p> : null}
        {data.destination?.kind === "version_copy" ? (
          <p className="m-0 text-xs text-muted-foreground">La copie est créée à la confirmation ; la version émise n’est jamais modifiée.</p>
        ) : null}
        {data.outline_conflict || data.outline_available || (data.destination?.kind === "existing_draft" && data.section_options.length > 0) ? (
          <div>
            <label htmlFor="takeoff-send-section" className="block text-xs font-semibold text-foreground-secondary">Section cible</label>
            <NativeSelect id="takeoff-send-section" size="sm" className="mt-1 w-full" disabled={disabled}
              value={data.outline_conflict ? "" : data.section?.kind === "existing" ? data.section.id : data.section?.outline ? "outline" : "new"}
              onChange={(event) => onSectionChange(event.target.value === "outline" ? { kind: "new", outline: true } : event.target.value === "new" ? { kind: "new" } : { kind: "existing", id: event.target.value })}>
              {data.outline_conflict && <option value="" disabled>Choisir une section</option>}
              {data.outline_available && <option value="outline">Chapitres et sous-chapitres du métré</option>}
              {data.section_options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
              <option value="new">Nouvelle section « {data.new_section_title} »</option>
            </NativeSelect>
          </div>
        ) : data.section ? (
          <p className="m-0 text-xs text-muted-foreground">
            {data.section.kind === "new" ? `Section proposée : « ${data.section.title} », créée à la confirmation.` : `Section : ${data.section.title}`}
          </p>
        ) : null}
        {/* Nothing is compared for a draft the server refuses before reading it. */}
        {uncounted && data.destination ? null : <p className="m-0 text-xs text-muted-foreground">{crossTakeoffSummary(data)}</p>}
    </TaskOutcome>
  );
}

/**
 * The band two sheets of a level both draw: counted once by one gesture, put back by another as long as the takeoff is
 * not sent. The lengths are said before and after; the lines are listed on demand. What was taken for another estimate,
 * whose other line this one does not hold, is said apart: it is put back before the send. A line already sent whose other
 * copy this send replaces is only named: it is looked at in its own takeoff.
 */
function SendDuplicates({ id, duplicates: { open, settled, to_check: toCheck }, settling, disabled, onCountOnce, onPutBack }: {
  id: string; duplicates: TakeoffSendDuplicates; settling: boolean; disabled: boolean; onCountOnce: () => void;
  onPutBack: (lines: TakeoffSendDuplicates["settled"]) => void;
}) {
  const taken = (line: TakeoffSendDuplicates["settled"][number]) => line.restores === null ? line.quantity : line.restores - line.quantity;
  const metres = (lengths: number[]) => `${quantity.format(lengths.reduce((total, length) => total + length, 0))} m`;
  const settledRow = (counted: boolean) => {
    const lines = settled.filter((line) => line.counted === counted);
    return { key: counted ? "settled" : "elsewhere", figure: `−${metres(lines.map(taken))}`, action: "Rétablir", onAction: () => onPutBack(lines),
      says: counted ? plural(lines.length, "ligne comptée une seule fois", "lignes comptées une seule fois")
        : `${plural(lines.length, "ligne", "lignes")} dont la copie n’est pas comptée telle quelle dans ce devis`,
      label: counted ? "Lignes comptées une seule fois" : "Lignes à rétablir",
      lines: lines.map((line) => ({ ...line, from: line.restores ?? line.quantity, to: line.restores === null ? 0 : line.quantity })) };
  };
  const rows = [settledRow(false),
    { key: "open", figure: metres(open.map((line) => line.quantity - (line.keeps ?? 0))), says: plural(open.length, "ligne", "lignes"),
      action: "Compter une seule fois", onAction: onCountOnce, label: "Lignes en double",
      lines: open.map((line) => ({ ...line, from: line.quantity, to: line.keeps ?? 0 })) },
    settledRow(true)].filter((row) => row.lines.length > 0);
  return (
    <TaskSection id={id} title="En double sur une autre feuille">
      {rows.map((row) => (
        <div key={row.key} className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <p id={`${id}-${row.key}`} className="m-0 min-w-0 text-sm"><span className="font-medium text-foreground">{row.figure}</span>
              <span className="text-muted-foreground"> · {row.says}</span></p>
            <Button type="button" variant="outline" className="h-10" disabled={disabled} aria-describedby={`${id}-${row.key}`} onClick={row.onAction}>
              {settling ? "Enregistrement…" : row.action}
            </Button>
          </div>
          <DuplicateLines label={row.label} lines={row.lines.map((line) => ({ ...line, detail: line.other && `aussi ${line.other}`,
            figures: `${quantity.format(line.from)} → ${quantity.format(line.to)}` }))} />
        </div>
      ))}
      {toCheck.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 flex items-start gap-2 text-sm"><StateSign kind="proposed" className="mt-1" />
            <span><span className="font-medium text-foreground">{metres(toCheck.map((line) => line.length))}</span>
              <span className="text-muted-foreground"> · {plural(toCheck.length, "ligne", "lignes")} d’un métré déjà envoyé à revoir : cet envoi remplace la copie
                qui comptait cette longueur</span></span></p>
          <DuplicateLines label="Lignes à revoir" lines={toCheck.map((line) => ({ ...line, detail: line.other && `comptée par ${line.other}`,
            figures: quantity.format(line.length) }))} />
        </div>
      ) : null}
    </TaskSection>
  );
}

function DuplicateLines({ label, lines }: {
  label: string; lines: Array<{ item_id: string; designation: string; unit: string; detail: string | null; figures: string }>;
}) {
  return (
    <Disclosure label="Détail">
      <ul aria-label={label} className="m-0 flex list-none flex-col p-0 text-sm">
        {lines.map((line) => (
          <li key={line.item_id} className={ROW}>
            <span className="min-w-0"><span className="font-medium text-foreground">{line.designation}</span>
              {line.detail ? <span className="text-muted-foreground [overflow-wrap:anywhere]"> · {line.detail}</span> : null}</span>
            <span className={FIGURE}>{line.figures} {line.unit}</span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** A row of the send's lists: its name and facts at the start, its quantity in figures at the end, on the register's hairline. */
const ROW = "flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border-subtle py-2 first:border-t-0";
const FIGURE = "ms-auto font-mono text-sm whitespace-nowrap tabular-nums";

/**
 * « Ce qui part »: the estimate's lines as the send leaves them (its dry run), each with its quantity before → after, then
 * the measures of the takeoff that make them, then the reservations they carry.
 */
function SendLines({ data }: { data: TakeoffSendPreviewResponse }) {
  const added = data.lines.filter((line) => line.target.kind === "existing_line");
  if (data.lines.length === 0 && !data.estimate_lines?.length) return null;
  return (
    <TaskSection id={`takeoff-send-lines-${data.job_id}`} title="Ce qui part"
      count={data.estimate_lines ? plural(data.estimate_lines.length, "ligne du devis", "lignes du devis") : undefined}>
      {data.estimate_lines ? (
        <>
          <p className="m-0 text-xs text-muted-foreground">
            Ce que l’envoi écrit, tel quel : une longueur arrondie au mètre, des longueurs identiques réunies en une ligne.
          </p>
          <ul aria-label="Lignes du devis après l’envoi" className="m-0 flex list-none flex-col p-0 text-sm">
            {data.estimate_lines.map((line, index) => (
              <li key={`${line.change}-${index}`} aria-label={line.title} className={ROW}>
                <span className="min-w-0">
                  <span className={cn("font-medium text-foreground", line.change === "removed" && "line-through")}>{line.title}</span>
                  <span className="text-muted-foreground"> · {CHANGE_LABELS[line.change]}</span>
                  {line.section_title ? <span className="text-muted-foreground"> · {line.section_title}</span> : null}
                </span>
                <span className={FIGURE}>
                  {line.change === "changed" && line.quantity_before !== null
                    ? `${quantity.format(line.quantity_before)} → ${quantity.format(line.quantity)}`
                    : quantity.format(line.quantity)}{line.unit ? ` ${line.unit}` : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h4 className="m-0 flex items-baseline gap-2 pt-2 text-xs font-semibold text-foreground">
        Mesures envoyées <span className="typo-meta">{data.lines.length}</span>
      </h4>
      {added.length > 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {plural(added.length, "ligne s’ajoute", "lignes s’ajoutent")} à une ligne déjà mesurée par un autre métré : sa quantité augmente, son prix ne change pas.
        </p>
      ) : null}
      <ul aria-label="Lignes envoyées" className="m-0 flex list-none flex-col p-0 text-sm">
        {data.lines.map((line) => (
          <li key={line.takeoff_item_id} className={ROW}>
            <span className="min-w-0">
              <span className="font-medium text-foreground">{line.designation}</span>
              {line.renamed_from ? <span className="text-muted-foreground"> (renommée depuis « {line.renamed_from} »)</span> : null}
              {line.source_file_name ? <span className="text-muted-foreground [overflow-wrap:anywhere]"> · {line.source_file_name}</span> : null}
              {line.source_page ? <span className="text-muted-foreground"> · p. {line.source_page}</span> : null}
              {line.target.kind === "existing_line" ? (
                <span className="block text-xs text-muted-foreground">
                  S’ajoute à « {line.target.title} » : {quantity.format(line.target.quantity_before)} → {quantity.format(line.target.quantity_after)} {line.unit}
                </span>
              ) : null}
            </span>
            <span className={FIGURE}>{quantity.format(line.quantity)} {line.unit}</span>
          </li>
        ))}
      </ul>
      {data.reservations.length > 0 ? (
        <>
          <h4 className="m-0 pt-2 text-xs font-semibold text-foreground">Réserves</h4>
          <ul aria-label="Réserves" className="m-0 flex list-none flex-col p-0 text-sm">
            {data.reservations.map((reservation) => (
              <li key={reservation.takeoff_item_id} className={cn(ROW, "justify-start gap-x-2")}>
                <StateSign kind="proposed" />
                <span className="min-w-0">{reservation.designation} : {RESERVATION_LABELS[reservation.kind]}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </TaskSection>
  );
}

const LEFT_OUT_REASONS: Record<TakeoffSendPreviewResponse["left_out"][number]["reason"], string> = {
  excluded: "Exclue à la revue", rule_skip: "Laissée de côté par une règle",
};

/**
 * « Ce qui ne part pas »: the lines left out, one row per reason with its count, its lines listed under on demand; then the
 * mapping rules without effect here.
 */
function SendLeftOut({ data }: { data: TakeoffSendPreviewResponse }) {
  if (data.left_out.length === 0 && data.price_rules_ignored.length === 0) return null;
  const groups = new Map<string, TakeoffSendPreviewResponse["left_out"]>();
  for (const line of data.left_out) {
    const reason = line.reason === "rule_skip" && line.rule_name ? `Laissée de côté par la règle « ${line.rule_name} »` : LEFT_OUT_REASONS[line.reason];
    groups.set(reason, [...(groups.get(reason) ?? []), line]);
  }
  return (
    <TaskSection id={`takeoff-send-left-out-${data.job_id}`} title="Ce qui ne part pas"
      count={data.left_out.length > 0 ? plural(data.left_out.length, "ligne écartée", "lignes écartées") : undefined}>
      {groups.size > 0 ? (
        <ul aria-label="Lignes écartées" className="m-0 flex list-none flex-col p-0 text-sm">
          {[...groups].map(([reason, lines]) => (
            <li key={reason} className={cn(ROW, "justify-start")}>
              {lines.length === 1 ? (
                <span className="flex min-w-0 items-baseline gap-2">
                  <StateSign kind="manual" />
                  <span><span className="font-medium text-foreground">{lines[0]!.designation}</span>
                    <span className="text-muted-foreground"> · {reason}</span></span>
                </span>
              ) : (
                <details className="group w-full min-w-0">
                  <summary className="flex cursor-pointer list-none items-baseline gap-2 [&::-webkit-details-marker]:hidden">
                    <StateSign kind="manual" />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium text-foreground">{plural(lines.length, "ligne", "lignes")}</span>
                      <span className="text-muted-foreground"> · {reason}</span>
                    </span>
                    <span className="text-xs text-muted-foreground group-open:hidden">Voir la liste</span>
                    <span className="hidden text-xs text-muted-foreground group-open:inline">Masquer</span>
                  </summary>
                  <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 ps-6 text-muted-foreground">
                    {lines.map((line) => <li key={line.takeoff_item_id}>{line.designation}</li>)}
                  </ul>
                </details>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {data.price_rules_ignored.length > 0 ? (
        <p className="m-0 text-xs text-muted-foreground">
          {plural(data.price_rules_ignored.length, "règle de correspondance", "règles de correspondance")} fixerait un prix ou un ouvrage : sans effet ici, les prix ne sont jamais modifiés par l’envoi.
        </p>
      ) : null}
    </TaskSection>
  );
}

/** Whose reading a plan compared is, by when it was read: never « précédente » for a later request's reading. */
const COMPARED_REQUEST_LABELS: Record<TakeoffSendPlanScope["compared"][number]["request"], string | null> = {
  same: null, earlier: "par une demande précédente", later: "par une demande plus récente",
};
const readingDate = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
/** « lu le 22 novembre à 10:04 », or nothing when the time is unknown. */
function readOn(at: string | null) {
  const date = at ? new Date(at) : null;
  return date && !Number.isNaN(date.getTime()) ? `lu le ${readingDate.format(date)}` : null;
}

/**
 * The send of one plan of a request read plan by plan: this plan only, while the others may still be read. The readings
 * compared are named with when they were read (an earlier reading of a plan whose reread is pending is that earlier
 * reading, never the pending one); the plans not read, the dossier's plans never read and the analyses not compared are
 * not covered by the controls; a page whose own level contradicts the operator's is named, its own level kept.
 */
function PlanScope({ scope }: { scope: TakeoffSendPlanScope }) {
  const name = scope.plan_name ?? "sans nom";
  const uncompared = [scope.uncompared.grouped > 0
    ? plural(scope.uncompared.grouped, "analyse groupée", "analyses groupées") : null,
  scope.uncompared.outside_request > 0
    ? plural(scope.uncompared.outside_request, "analyse lancée hors demande", "analyses lancées hors demande") : null]
    .filter((part): part is string => part !== null);
  return (
    <section aria-labelledby="takeoff-send-plan-scope" className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      <h3 id="takeoff-send-plan-scope" className="m-0 text-xs font-semibold text-foreground">Envoi du plan « {name} »</h3>
      <p className="text-sm text-muted-foreground">
        Seules les lignes retenues de ce plan partent ; les autres plans de la demande s’envoient chacun depuis leur revue.
      </p>
      {scope.location && (scope.location.level || scope.location.building) ? (
        <p className="text-sm text-muted-foreground">
          {`Localisation du plan saisie par un opérateur : ${[scope.location.building ? `bâtiment ${scope.location.building}` : null,
            scope.location.level ? `niveau ${scope.location.level}` : null].filter(Boolean).join(", ")}.`}
          {scope.location.level ? " Une page sans niveau lu est comparée sous ce niveau." : ""}
        </p>
      ) : null}
      {scope.level_contradictions.length > 0 ? (
        <div className="text-sm">
          <p className="text-foreground">
            À vérifier : le niveau lu sur {scope.level_contradictions.length > 1 ? "ces pages contredit" : "cette page contredit"} la
            localisation saisie. Chaque page est comparée sous son propre niveau.
          </p>
          <ul aria-label="Niveaux contradictoires" className="mt-1 list-disc space-y-1 pl-6 text-muted-foreground">
            {scope.level_contradictions.map((page) => (
              <li key={`${page.source_file_name ?? ""}-${page.source_page}`}>
                {page.source_file_name ? `« ${page.source_file_name} », ` : ""}p. {page.source_page} : niveau lu « {page.read_level} »,
                localisation saisie « {page.operator_level} »
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {scope.compared.length > 0 ? (
        <div className="text-sm">
          <p className="text-muted-foreground">
            Comparé avec {scope.compared.length > 1 ? "les plans déjà lus" : "le plan déjà lu"} :
          </p>
          <ul aria-label="Plans comparés" className="mt-1 list-disc space-y-1 pl-6 text-muted-foreground">
            {scope.compared.map((plan) => (
              <li key={plan.job_id}>
                « {plan.plan_name ?? "sans nom"} »{[readOn(plan.read_at), COMPARED_REQUEST_LABELS[plan.request]]
                  .filter(Boolean).map((part) => `, ${part}`).join("")}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {scope.unread.length > 0 ? (
        <div className="text-sm">
          <p className="text-foreground">
            {plural(scope.unread.length, "plan de la demande n’est pas encore lu", "plans de la demande ne sont pas encore lus")} :
            les contrôles entre plans ne couvrent pas leur lecture à venir.
          </p>
          <ul aria-label="Plans non lus" className="mt-1 list-disc space-y-1 pl-6 text-muted-foreground">
            {scope.unread.map((plan, index) => (
              <li key={`${plan.plan_name ?? ""}-${index}`}>
                « {plan.plan_name ?? "sans nom"} » : {UNREAD_LABELS[plan.state]}
                {plan.compared_reading_at ? ` ; comparé avec sa lecture précédente${readOn(plan.compared_reading_at)
                  ? ` (${readOn(plan.compared_reading_at)})` : ""}` : ""}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {scope.never_read.length > 0 ? (
        <p className="text-sm text-foreground">
          {scope.never_read.length > 1 ? "Plans du dossier jamais lus un par un" : "Plan du dossier jamais lu un par un"} :{" "}
          {scope.never_read.map((planName) => `« ${planName ?? "sans nom"} »`).join(", ")} : les contrôles entre plans ne les couvrent pas.
        </p>
      ) : null}
      {uncompared.length > 0 ? (
        <p className="text-sm text-foreground">
          {uncompared.join(" et ")} de l’affaire, {scope.uncompared.grouped + scope.uncompared.outside_request > 1
            ? "lues et pas encore envoyées, ne sont pas comparées" : "lue et pas encore envoyée, n’est pas comparée"} avec ce plan.
        </p>
      ) : null}
    </section>
  );
}
