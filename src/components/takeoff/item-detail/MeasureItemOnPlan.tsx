"use client";

import { describeMarkCoverage } from "@/lib/takeoff/count-mark-schedule";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { CHATGPT_REASONING_EFFORT_LABELS, type ChatGptReasoningEffort } from "@/lib/ai/chatgpt-model-preferences";
import { isTakeoffReadRefusal } from "@/components/takeoff/useTakeoffRequestActivity";
import { TakeoffPaymentFields } from "@/components/takeoff/TakeoffPaymentFields";
import { useTakeoffPaymentSettings } from "@/components/takeoff/useTakeoffPaymentSettings";
import { usePosteMenuEntry } from "@/components/takeoff/item-detail/ItemDetailPosteWindow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { ItemDetailAddress } from "@/lib/takeoff/item-detail-address";
import type { ItemDetailPlanView } from "@/lib/takeoff/item-detail-contracts";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { fetchItemMeasureReadings, previewItemRemeasure, sendItemRemeasure } from "@/lib/takeoff/item-table-client";
import { ITEM_REVIEW_COMMAND_VERSION, type ItemMeasureReadings, type ItemRemeasureCommand, type ItemRemeasurePreview } from "@/lib/takeoff/item-table-contracts";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { TAKEOFF_NANO_USD_PER_CENT, TAKEOFF_PAYMENT_SETTINGS_CHANGED } from "@/lib/takeoff/payment-choice";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";

type Props = { projectId: string; line: ItemDetailLine; plan: ItemDetailPlanView["plan"]; page: number; listRevisionId: string | null;
  receipt: ItemDetailAddress["receipt"]; onFollow: (receipt: NonNullable<ItemDetailAddress["receipt"]>) => void;
  onOpenComparison: (jobId: string, page: number) => void;
  /** The poste is to be read again; `replacement` is the job whose answer a measure just put in place of the plan's reading. */
  onRefresh: (replacement?: string) => void; onOpenCurrent: () => void; onRefused: (error: unknown) => boolean;
  /** A new value opens the dialog for the whole plan with « Proposer des repères à vérifier » ticked (« Trouver dans les pièces »). */
  ask?: number | null };
type Summary = { preview: ItemRemeasurePreview; command: Omit<ItemRemeasureCommand, "setting"> };
const effects = { first: "Cette mesure donnera une première réponse au poste sur ce plan.",
  compare: "La lecture précédente est indivisible. Vous pourrez comparer les deux lectures. Pour la remplacer, mesurez tout le plan.",
  replace: "La nouvelle lecture remplacera la lecture précédente sur cette portée." };
const states = { queued: "En attente de lecture", running: "Lecture en cours", succeeded: "Lecture terminée", failed: "Lecture échouée",
  canceled: "Lecture arrêtée", not_started: "Lecture non démarrée" };
const failure = (error: unknown) => isTakeoffApiError(error) ? error.message : "La mesure du poste est momentanément indisponible.";

function Reading({ title, reading }: { title: string; reading: NonNullable<ItemMeasureReadings>["latest"] }) {
  if (!reading) return <p>{title} · Aucune réponse</p>;
  const value = reading.outcome === "measured" ? `${reading.quantity?.toLocaleString("fr-FR")} ${reading.unit ?? ""}`
    : reading.outcome === "not_found" ? "Non trouvé" : "Incertain";
  return <div className="min-w-0 space-y-1">
    <p>{title} · {value}{reading.pages.length > 0 ? ` · pages ${reading.pages.join(", ")}` : ""}</p>
    {reading.unreadablePages.length > 0 && <p>Pages illisibles · {reading.unreadablePages.join(", ")}</p>}
    {reading.coverage?.map((sheet) => <p key={sheet.page}>{describeMarkCoverage(sheet)}</p>)}
    {reading.reasons.map((reason, index) => <p key={index}>{reason}</p>)}
    {reading.observations.length > 0 && <details><summary>Observations ({reading.observations.length})</summary>
      <ul>{reading.observations.map((o) => <li key={o.id}>Page {o.page} · {o.evidence || "Preuve absente"}</li>)}</ul>
    </details>}
  </div>;
}

export function MeasureItemOnPlan({ projectId, line, plan, page, listRevisionId, receipt, onFollow, onRefresh, onOpenCurrent, onOpenComparison, onRefused, ask = null }: Props) {
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [message, setMessage] = useState("");
  const [model, setModel] = useState("");
  const [effort, setEffort] = useState<ChatGptReasoningEffort | null>(null);
  const [busy, setBusy] = useState(false);
  const [proposeMarks, setProposeMarks] = useState(false);
  const [singlePage, setSinglePage] = useState(false);
  const [readings, setReadings] = useState<ItemMeasureReadings>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [watch, setWatch] = useState(0);
  const [changedCopy, setChangedCopy] = useState(false);
  const [needsPreview, setNeedsPreview] = useState(false);
  const [unsure, setUnsure] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const [paymentStale, setPaymentStale] = useState(false);
  const payment = useTakeoffPaymentSettings(projectId, open ? `measure:${line.itemId}:${plan.key}` : null);
  const operation = useRef(0);
  const submitting = useRef(false);
  const readGeneration = useRef(0);
  const refreshWhenDone = useRef<string | null>(null);
  const follow = useEffectEvent(onFollow);
  const requestId = receipt?.requestId;
  const jobId = receipt?.jobId;
  const refreshed = useEffectEvent(onRefresh);
  useEffect(() => () => { operation.current++; }, []);
  useEffect(() => {
    let live = true;
    const generation = readGeneration.current;
    const followed = requestId && jobId ? { requestId, jobId } : undefined;
    setReadings(null);
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const result = await fetchItemMeasureReadings(projectId, line.itemId, plan.key, followed);
        if (!live || generation !== readGeneration.current) return;
        setReadFailed(false);
        setReadings(result);
        if (!result) return;
        const pending = result.state === "queued" || result.state === "running";
        if (pending) refreshWhenDone.current = result.jobId;
        if (!followed) {
          follow({ requestId: result.requestId, jobId: result.jobId });
        } else if (pending) {
          timer = setTimeout(read, 2500);
        } else if (refreshWhenDone.current === result.jobId) {
          refreshWhenDone.current = null;
          // A comparison replaces nothing: the reading it was asked beside stays the poste's.
          refreshed(result.latest && !result.latest.comparisonOnly ? result.jobId : undefined);
        }
      } catch (error) {
        if (!live || generation !== readGeneration.current) return;
        if (isTakeoffReadRefusal(error) && onRefused(error)) return;
        setReadFailed(true);
        setMessage(failure(error));
      }
    }
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [projectId, line.itemId, plan.key, requestId, jobId, watch, onRefused]);

  function show(onlyPage: boolean, keepSetting = false, marks = keepSetting && proposeMarks) {
    if (submitting.current || !plan.planFileId) return;
    operation.current++;
    if (!open) payment.reload();
    if (!keepSetting) setModel("");
    setSinglePage(onlyPage);
    setProposeMarks(marks);
    setOpen(true);
    setSummary(null);
    setMessage("");
    setNeedsPreview(false);
    setChangedCopy(false);
    setUnsure(false);
    setPaymentStale(false);
    setPreviewAttempt((value) => value + 1);
  }
  // An ask made before this dialog was mounted (another poste or plan) opens nothing: only a new one does.
  const asked = useRef(ask);
  const openWithMarks = useEffectEvent(() => show(false, false, true));
  useEffect(() => {
    if (ask === null || ask === asked.current) return;
    asked.current = ask;
    openWithMarks();
  }, [ask]);
  const loadPreview = useEffectEvent(async () => {
    if (!plan.planFileId) return;
    const id = ++operation.current;
    const scope = { kind: "plan" as const, planKey: plan.key };
    const detail = { ...(proposeMarks && { proposeMarks: true as const }), fileId: plan.planFileId, generation: plan.generation, contentSha256: plan.contentSha256, page: singlePage ? page : null };
    const prior = line.readings.find((r) => r.planKey === plan.key)?.answer;
    const seen = { list_revision_id: listRevisionId, targets: [{ ...line.targets, answers: line.targets.answers.filter((a) => a.answerId === prior?.answerId) }] };
    const choice = payment.choice;
    try {
      const preview = choice
        ? await previewItemRemeasure(projectId, scope, [line.itemId], seen, detail, undefined, choice)
        : await previewItemRemeasure(projectId, scope, [line.itemId], seen, detail);
      if (operation.current !== id) return;
      if (!model || payment.data) {
        setModel(preview.subscription.state === "ready" ? preview.subscription.model : "");
        setEffort(preview.subscription.state === "ready" ? preview.subscription.reasoningEffort : null);
      }
      setSummary({ preview, command: { command_version: ITEM_REVIEW_COMMAND_VERSION, intent_key: crypto.randomUUID(),
        scope, detail, ...(choice && { payment_choice: choice }), ...(preview.detail?.markSchedule && { mark_schedule: preview.detail.markSchedule }), host_proof: preview.detail?.hostProof ?? undefined, item_ids: [line.itemId], plan_keys: [plan.key], seen, preview_digest: preview.previewDigest } });
    } catch (error) {
      if (isTakeoffReadRefusal(error) && onRefused(error)) return;
      if (operation.current === id) {
        setMessage(failure(error));
        setChangedCopy(isTakeoffApiError(error) && error.code === "TAKEOFF_ITEM_MEASURE_COPY_CHANGED");
        setPaymentStale(isTakeoffApiError(error) && error.code === TAKEOFF_PAYMENT_SETTINGS_CHANGED);
        setNeedsPreview(true);
        onRefresh();
      }
    }
  });
  useEffect(() => {
    const generation = operation;
    if (open && payment.ready && !paymentStale) void loadPreview();
    return () => { generation.current++; };
  }, [open, payment.ready, payment.choice, paymentStale, previewAttempt]);

  async function confirm() {
    if (!summary || summary.command.payment_choice !== payment.choice || !payment.ready || paymentStale || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    const id = operation.current;
    try {
      const result = await sendItemRemeasure(projectId, { ...summary.command,
        setting: summary.command.payment_choice ? null : { model, reasoning_effort: effort } });
      if (id !== operation.current) return;
      setUnsure(false);
      if (result.outcome === "already_running") {
        setMessage("Une demande de métré est déjà active sur cette affaire. Votre sélection est conservée.");
        setNeedsPreview(true);
      } else {
        // A new request reads the plans: the affaire's takeoff check follows it at once.
        wakeAnalysisProgress();
        if (result.receipt && result.requestId) {
          readGeneration.current++;
          refreshWhenDone.current = result.receipt.jobId;
          onFollow({ requestId: result.requestId, jobId: result.receipt.jobId });
        }
        setReadings(null);
        setOpen(false);
        const sourceLabel = summary.command.payment_choice?.source === "personal_api_key" ? "avec votre clé API" : "sur votre forfait";
        setMessage(`Demande enregistrée ${sourceLabel}. Reçu ${result.requestId}.`);
        if (result.receipt?.jobId === jobId) setWatch((n) => n + 1);
      }
    } catch (error) {
      if ((isTakeoffReadRefusal(error) && onRefused(error)) || id !== operation.current) return;
      setMessage(failure(error));
      const lost = !isTakeoffApiError(error) || !error.status || error.status === 200 || error.status >= 500;
      setChangedCopy(isTakeoffApiError(error) && error.code === "TAKEOFF_ITEM_MEASURE_COPY_CHANGED");
      setPaymentStale(isTakeoffApiError(error) && error.code === TAKEOFF_PAYMENT_SETTINGS_CHANGED);
      setUnsure(lost);
      setNeedsPreview(!lost);
      if (!lost) onRefresh();
    } finally {
      submitting.current = false;
      if (id === operation.current) setBusy(false);
    }
  }
  const preview = payment.ready && summary?.command.payment_choice === payment.choice ? summary?.preview : null;
  const selected = preview?.models?.find((m) => m.id === model);
  // A key's request is bounded by its dollar ceiling alone (the one the server planned it with): no token budget is announced.
  const viaKey = preview?.payment?.source === "personal_api_key";
  const keyCeilingCents = viaKey ? preview?.payment?.maxCostCents ?? payment.data?.maxCostCents : undefined;
  const label = readings?.latest?.comparisonOnly ? "Mesurer tout le plan" : "Mesurer ce poste";
  // In the « Poste sélectionné » window, the window's ⋯ menu opens the dialog; this section says what the measure asked.
  const inWindow = usePosteMenuEntry({ id: "measure", label, run: () => show(false) });
  const said = readFailed || (message && !open) || readings;
  return <>{!inWindow || said ? <section className="shrink-0 space-y-1 border-t border-border px-4 py-2 text-xs">
    {inWindow ? null : <Button size="xs" variant="outline" onClick={() => void show(false)}>{label}</Button>}
    {readFailed && <Button size="xs" variant="outline" onClick={() => setWatch((n) => n + 1)}>Actualiser le résultat</Button>}
    {message && !open ? <p role="status">{message}</p> : null}
    {readings ? <div aria-live="polite" data-testid="poste-mesure-resultat">
      <p>{states[readings.state]} {readings.reason}</p>
      <p>Reçu de la demande · {readings.requestId}</p>
      {readings.latest ? <><div className="grid gap-2 sm:grid-cols-2">
        <Reading title={readings.previous && line.readings.some((r) => r.answer?.answerId === readings.previous!.answerId) ? "Lecture précédente · actuelle" : "Lecture précédente"} reading={readings.previous} /><Reading title="Nouvelle lecture" reading={readings.latest} /></div>
        {readings.latest.comparisonOnly && <div>
          <p>La nouvelle lecture est une comparaison en lecture seule. Vos corrections restent sur la lecture actuelle.</p>
          {readings.latest.coverage?.length ? <>
            <Button size="xs" variant="outline" onClick={() => onOpenComparison(readings.latest!.jobId, readings.latest!.coverage![0].page)}>
              Voir les propositions de la comparaison
            </Button>
            <p>Pour obtenir des propositions à vérifier, choisissez « Mesurer tout le plan », puis cochez « Proposer des repères à vérifier ».</p>
          </> : <p>Mesurez tout le plan pour remplacer la lecture actuelle.</p>}
        </div>}</> : null}
    </div> : null}
  </section> : null}
    <Dialog open={open} onOpenChange={(value) => { if (!value && !submitting.current && !unsure) { operation.current++; setOpen(false); } }}>
      <DialogContent><DialogHeader><DialogTitle>Mesurer ce poste</DialogTitle>
        <DialogDescription>{line.label} · {line.expectedUnit ?? "Unité non renseignée"} · {plan.name}</DialogDescription></DialogHeader>
        <TakeoffPaymentFields settings={payment} disabled={busy || unsure} stale={paymentStale} onReload={() => {
          payment.reload({ live: true });
          show(singlePage, true);
        }} />
        <label className="grid gap-1 text-sm">Portée <NativeSelect size="sm" value={singlePage ? "page" : "plan"} disabled={busy || unsure} onChange={(e) => void show(e.target.value === "page", true)}>
          <option value="plan">Toutes les pages admises du plan</option><option value="page">Page affichée seule · {page}</option>
        </NativeSelect></label>
        <label><input type="checkbox" checked={proposeMarks} disabled={busy || unsure}
          onChange={(e) => void show(singlePage, true, e.target.checked)} /> Proposer des repères à vérifier</label>
        {proposeMarks && preview?.detail?.markSchedule && <p>
          {preview.detail.markSchedule.tile_calls} appels de repérage en série et {preview.detail.markSchedule.other_calls} autres appels,
          soit {preview.detail.markSchedule.total_calls} appels au maximum. Lecteurs non qualifiés.
          {" "}Un appel par bloc sanitaire du type cité là où les schémas « TYPE » du poste sont repérés sur le plan, dans cette limite.
        </p>}
        {proposeMarks && preview?.detail?.effect === "compare" && <p>
          Ces propositions seront en lecture seule et ne pourront pas être adoptées. Pour les vérifier, mesurez tout le plan.
          <Button size="xs" variant="outline" disabled={busy || unsure} onClick={() => void show(false,true)}>Mesurer tout le plan</Button>
        </p>}
        {preview ? <>
          <p>Indice du document · {preview.detail?.revision ?? "Non renseigné"}</p>
          {preview.detail ? <><p>Pages admises · {preview.detail.pages.length ? preview.detail.pages.join(", ") : `Tout le plan (${preview.detail.pageCount ?? "nombre inconnu"} pages)`}</p>
            <p>Couverture précédente · {preview.detail.previousPages.join(", ") || "Aucune page connue"}</p>
            <p>{effects[preview.detail.effect]}</p></> : null}
          <p>Niveau · Détaillé</p><p>{preview.payment?.source === "personal_api_key" ? "Clé API" : "Forfait"} de {preview.payer.name ?? "la personne connectée"}</p>
          {preview.subscription.state === "unavailable" ? <p role="alert">{preview.subscription.reason}</p> : !payment.explicitChoice && <>
            <label className="grid gap-1 text-sm">Modèle <NativeSelect size="sm" value={model} disabled={busy || unsure} onChange={(e) => { setModel(e.target.value); setEffort(null); }}>
              {!selected ? <option value={model}>{model} (indisponible)</option> : null}
              {preview.models?.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</NativeSelect></label>
            <label className="grid gap-1 text-sm">Niveau de raisonnement <NativeSelect size="sm" value={effort ?? ""} disabled={busy || unsure}
              onChange={(e) => setEffort(e.target.value as ChatGptReasoningEffort || null)}>
              <option value="">Automatique</option>{selected?.reasoningEfforts.map((f) => <option key={f} value={f}>{CHATGPT_REASONING_EFFORT_LABELS[f]}</option>)}
            </NativeSelect></label></>}
          {preview.reading.state === "ready" ? <p>{preview.detail?.markSchedule && "Hors repérage · "}{preview.reading.summary} {keyCeilingCents
            ? `Plafond de cette demande · ${formatUsdCeiling(keyCeilingCents * TAKEOFF_NANO_USD_PER_CENT)}.`
            : viaKey ? "Plafond de cette demande · celui de votre clé API OpenAI."
            : `Budget réservé · ${preview.reading.budgetTokens.toLocaleString("fr-FR")} jetons.`}</p>
            : <p role="alert">{preview.reading.reason}</p>}
          {preview.running ? <p>Une demande de métré est déjà active sur cette affaire. Votre sélection est conservée.</p> : null}
        </> : !message ? <p role="status">Préparation du récapitulatif…</p> : null}
        {message ? <p role="alert">{message}</p> : null}
        <DialogFooter><Button variant="outline" disabled={busy || unsure} onClick={() => { operation.current++; setOpen(false); }}>Fermer</Button>
          {changedCopy ? <Button onClick={onOpenCurrent}>Ouvrir la copie actuelle du plan</Button>
            : (needsPreview || preview?.running) && !paymentStale ? <Button disabled={busy} onClick={() => show(singlePage, true)}>Relire le récapitulatif</Button>
            : <Button disabled={!preview?.detail || (!payment.choice && (!selected || (effort !== null && !selected.reasoningEfforts.includes(effort)))) || preview.reading.state !== "ready" || busy || paymentStale}
              onClick={() => void confirm()}>{unsure ? "Retrouver le reçu" : payment.value.source === "personal_api_key" ? "Mesurer avec ma clé API" : "Mesurer avec mon forfait"}</Button>}</DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
