"use client";
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { useRef, useState } from "react";
import Link from "next/link";
import { readPlanReadingReceiptAction, relaunchTakeoffAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { affaireTakeoffZoneHref } from "@/lib/affaires/hub-panels";
import { formatAiCeiling } from "@/lib/ai/request-ceilings";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import {
  beginTakeoffLaunch,
  readOutstandingTakeoffLaunch,
  isSameTakeoffLaunch,
  type TakeoffLaunchCommand,
  settleTakeoffLaunch,
  sha256Hex,
} from "@/lib/takeoff/launch-intent-key";
import { recoveryLabel } from "@/lib/takeoff/reading-recovery";
import { retainedReading } from "@/lib/takeoff/reading-interruption";
import { TAKEOFF_NANO_USD_PER_CENT } from "@/lib/takeoff/payment-choice";
import { readingObjectives, type PlanReadingChoices } from "@/lib/takeoff/plan-reading-choices";
import type { PlanSheet, PlanSheetRow } from "@/lib/takeoff/plan-sheet";
import { formatTakeoffObjectives, TAKEOFF_PREPARATION_OBJECTIVES } from "@/lib/takeoff/preparation";
import { useTakeoffPaymentSettings } from "./useTakeoffPaymentSettings";
import { TakeoffPaymentFields } from "./TakeoffPaymentFields";

function pagesFromText(text: string) {
  if (!text.trim()) return [];
  const pages = text
    .trim()
    .split(/[ ,]+/)
    .map((token) => (/^\d+$/.test(token) ? Number(token) : NaN));
  return [...new Set(pages)].sort((a, b) => a - b);
}

export function PlanReadingDialog({
  projectId,
  sheet: liveSheet,
  openedWith,
  beforeLaunch,
  rows: liveRows,
  all,
  title,
  inlineResume,
  onClose,
  onDone,
}: {
  projectId: string;
  sheet: PlanSheet;
  openedWith?: PlanSheet;
  beforeLaunch?: (intent: string, file: string, revision: number) => Promise<void>;
  rows: PlanSheetRow[];
  all: boolean;
  title: string;
  inlineResume?: { onBusyChange: (sending: boolean) => void };
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [rows] = useState(liveRows);
  const [sheet] = useState(openedWith ?? liveSheet);
  const stale =
    sheet.revision !== liveSheet.revision ||
    sheet.listRevisionId !== liveSheet.listRevisionId ||
    sheet.planSetId !== liveSheet.planSetId;
  const latest = all ? undefined : rows[0]?.attempts.find(a => a.state !== "hand");
  const saved = latest?.recovery;
  const [resume, setResume] = useState(Boolean(saved));
  const prior = latest?.choices ?? null;
  const [objective, setObjective] = useState(prior?.objective ?? null);
  const [items, setItems] = useState<string[] | null>(prior?.itemIds ?? null);
  const [pages, setPages] = useState<Record<string, string>>(() =>
    Object.fromEntries(rows.map((r) => [r.id, (prior?.pages[r.id] ?? (saved ? latest?.pages : null) ?? r.pages).join(", ")])),
  );
  const [instruction, setInstruction] = useState(prior?.instruction ?? "");
  const [error, setError] = useState("");
  const [planChanged, setPlanChanged] = useState(false);
  const [busy, setPending] = useState(false);
  function setBusy(value: boolean) {
    setPending(value);
    inlineResume?.onBusyChange(value);
  }
  const sending = useRef(false);
  const user = useOptionalUserContext();
  const scope = {
    projectId,
    tenantId: user?.tenantId ?? null,
    userId: user?.profile?.id ?? null,
  };
  const [unanswered, setUnanswered] = useState(() => readOutstandingTakeoffLaunch(scope));
  const payment = useTakeoffPaymentSettings(projectId, "relance-par-plan", true);
  const parsed = rows.map((row) => ({
    row,
    selected: pagesFromText(pages[row.id] ?? ""),
  }));
  const invalidPages = parsed.some(({ row, selected }) =>
    selected.some((p) => !Number.isInteger(p) || p < 1 || p > (row.pageCount ?? 2000)),
  );
  const canLaunch =
    (!inlineResume || (resume && !!saved && !all && rows.length === 1)) &&
    !stale &&
    (!resume || !!saved && liveRows[0]?.attempts.some(attempt => attempt.recovery?.jobId === saved.jobId)) &&
    !planChanged &&
    sheet.revision &&
    sheet.planSetId &&
    rows.every((r) => r.confirmed) &&
    payment.ready &&
    payment.choice &&
    !invalidPages &&
    (!items || (items.length && items.every((id) => sheet.items.some((i) => i.id === id))));
  function reset() {
    setObjective(null);
    setItems(null);
    setPages(Object.fromEntries(rows.map((r) => [r.id, r.pages.join(", ")])));
    setInstruction("");
    setError("");
  }
  function showOutcome(outcome: string, key: string, recovered: boolean) {
    settleTakeoffLaunch(scope, key);
    setUnanswered(null);
    if (outcome === "admitted" || outcome === "replayed") {
      wakeAnalysisProgress();
      onDone(recovered ? "Reçu retrouvé. Votre demande de lecture a déjà été enregistrée."
        : inlineResume ? "Reprise enregistrée." : "Demande de lecture enregistrée.");
    } else if (outcome === "stale") {
      setPlanChanged(true);
      setError("Un des plans a été relancé entre-temps. Rouvrez la lecture pour vérifier la dernière demande.");
    } else {
      setError(outcome === "already_running" ? "Une analyse est déjà en cours. Vous pourrez confirmer après sa fin."
        : outcome === "plans_to_choose" ? "Certaines copies ont changé. Vérifiez les plans à relire."
        : "La demande de lecture a été refusée. Vous pouvez la confirmer à nouveau.");
    }
  }
  async function recover(key: string, unrelated = false) {
    const result = await readPlanReadingReceiptAction(projectId, key);
    if (!result.ok) throw new Error(result.error.message);
    if (!result.data) return false;
    if (unrelated) {
      settleTakeoffLaunch(scope, key);
      setUnanswered(null);
      setPlanChanged(true);
      setError("Reçu retrouvé pour une autre demande. Ce plan n’a pas été relancé. Rouvrez sa reprise depuis le suivi.");
      wakeAnalysisProgress();
      return true;
    }
    showOutcome(result.data.outcome, key, true);
    return true;
  }
  async function readReceipt() {
    if (!unanswered || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const unrelated = Boolean(inlineResume && differs);
      if (!(await recover(unanswered.intentKey, unrelated))) setError(unrelated
        ? "Le reçu de l’autre demande n’est pas encore disponible."
        : "Aucun reçu pour le moment. Une nouvelle confirmation reprendra la même demande.");
    } catch {
      setError("Le reçu de la lecture est indisponible. Réessayez pour le retrouver.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const choices: PlanReadingChoices = {
    ...(resume && saved && { resumeFrom: saved }),
    objective,
    itemIds: items?.toSorted() ?? null,
    listRevisionId: sheet.listRevisionId,
    pages: Object.fromEntries(parsed.map(({ row, selected }) => [row.id, selected])),
    instruction: instruction.trim(),
  };
  const draft = sheet.planSetId && sheet.revision && payment.choice ? {
    projectId, planSetId: sheet.planSetId, preparationRevision: sheet.revision,
    predecessorJobId: sheet.predecessor,
    expectedPlanRequests: Object.fromEntries(rows.map((r) =>
      [r.id, r.attempts.find((a) => a.state !== "hand" && a.requestId)?.requestId ?? null])),
    planFileIds: rows.map((r) => r.id).sort(), choices, paymentChoice: payment.choice,
  } : null;
  const fingerprint = sha256Hex(JSON.stringify([payment.choice, choices]));
  function matchesChoices(command: TakeoffLaunchCommand) {
    if (inlineResume && (!command.originalReading || command.originalReading.projectId !== projectId ||
      command.originalReading.choices.resumeFrom?.jobId !== saved?.jobId)) return false;
    return draft !== null && isSameTakeoffLaunch(command, {
      ...draft, predecessorJobId: inlineResume ? draft.predecessorJobId : command.predecessorJobId, paymentFingerprint: fingerprint,
    });
  }
  const differs = unanswered !== null && !matchesChoices(unanswered);
  async function submit(retryOriginal = false) {
    if (sending.current || (inlineResume && (!canLaunch || retryOriginal))) return;
    const previous = readOutstandingTakeoffLaunch(scope);
    if (inlineResume && previous && !matchesChoices(previous)) {
      setUnanswered(previous);
      return;
    }
    if (!previous && (!canLaunch || !draft || retryOriginal)) {
      setUnanswered(null);
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      if (previous) {
        setUnanswered(previous);
        if (await recover(previous.intentKey)) return;
        if (!previous.originalReading || previous.originalReading.projectId !== projectId) {
          setError("Une demande attend encore son reçu. Retrouvez-le avant de confirmer une nouvelle lecture.");
          return;
        }
        // A retry explicitly confirms the displayed outstanding key, even if another tab acts meanwhile.
        if (!matchesChoices(previous) && !(retryOriginal && previous.intentKey === unanswered?.intentKey)) return;
      }
      // The panel retries only the displayed, freshly checked scope. Storage can supply the key, never the payload.
      const payload = previous && !inlineResume ? previous.originalReading : draft;
      if (!payload) return;
      const command = previous ?? beginTakeoffLaunch(scope, {
        planSetId: payload.planSetId, preparationRevision: payload.preparationRevision,
        predecessorJobId: payload.predecessorJobId, planFileIds: payload.planFileIds,
        planReading: true, paymentFingerprint: fingerprint, originalReading: payload,
      });
      setUnanswered(command);
      if (beforeLaunch) {
        try {
          if (payload.planFileIds.length !== 1) throw new Error("Un seul plan attendu");
          await beforeLaunch(command.intentKey, payload.planFileIds[0], payload.preparationRevision);
        } catch {
          if (!previous) { settleTakeoffLaunch(scope, command.intentKey); setUnanswered(null); }
          setError("Rattachement non confirmé. Vérifiez la version du plan, le classement et la liste des postes.");
          return;
        }
      }
      const result = await relaunchTakeoffAction({ ...payload, intentKey: command.intentKey });
      if (!result.ok) {
        if (!previous && result.error.status < 500 && !result.error.retryable) {
          settleTakeoffLaunch(scope, command.intentKey);
          setUnanswered(null);
        }
        setError(result.error.message);
        return;
      }
      showOutcome(result.data.outcome, command.intentKey, false);
    } catch {
      setError("Le reçu de la lecture est indisponible. Réessayez pour le retrouver.");
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const heading = resume && saved ? recoveryLabel(saved) : title;
  const ceiling = payment.choice?.expectedMaxCostCents;
  const paymentFields = <TakeoffPaymentFields settings={payment} disabled={busy} />;
  const body = <>
        <DialogBody>
          <fieldset disabled={busy} className="space-y-4">
            {saved && inlineResume && <div className="space-y-2">
              <p className="font-medium text-success">{retainedReading(saved).next}</p>
              <p>Si le plan ou ses réglages ont changé, la reprise s’arrête.</p>
            </div>}
            {saved && !inlineResume && <div className="space-y-2 rounded-control border border-border p-4">
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={resume} onChange={event => {
                  setResume(event.target.checked);
                  if (event.target.checked) {
                    setObjective(prior?.objective ?? null);
                    setPages({ [rows[0].id]: (prior?.pages[rows[0].id] ?? latest?.pages ?? rows[0].pages).join(", ") });
                    setInstruction(prior?.instruction ?? "");
                    setItems(prior?.itemIds ?? null);
                  }
                }} />
                Réutiliser le relevé enregistré
              </label>
              <p className="text-sm">{resume
                ? "La reprise s’arrête si le plan ou ses réglages ont changé."
                : "Le plan sera relu et facturé depuis le début."}</p>
              {resume && <p className="text-sm text-muted-foreground">
                Les contrôles et repérages restants peuvent être facturés dans la limite confirmée.
              </p>}
            </div>}
            {!inlineResume && <fieldset disabled={resume} hidden={resume} className="space-y-4">
            <label className="grid gap-1">
              Que mesurer ?
              <NativeSelect
                className="rounded border p-2"
                value={objective ?? ""}
                onChange={(e) => setObjective((e.target.value as PlanReadingChoices["objective"]) || null)}
              >
                <option value="">
                  Réglage de l’affaire · {formatTakeoffObjectives(sheet.objective) || "À confirmer"}
                </option>
                {readingObjectives.map((o) => (
                  <option key={o} value={o}>
                    {TAKEOFF_PREPARATION_OBJECTIVES[o]}
                  </option>
                ))}
              </NativeSelect>
            </label>
            {sheet.items.length > 0 && (
              <fieldset>
                <legend>Postes à mesurer</legend>
                <label>
                  <input
                    type="checkbox"
                    checked={items === null}
                    onChange={(e) => setItems(e.target.checked ? null : [])}
                  />{" "}
                  Toute la liste
                </label>
                {items && (
                  <div className="max-h-48 overflow-auto rounded border p-2">
                    {sheet.items.map((item) => (
                      <label key={item.id} className="block">
                        <input
                          type="checkbox"
                          checked={items.includes(item.id)}
                          onChange={(e) =>
                            setItems(e.target.checked ? [...items, item.id] : items.filter((id) => id !== item.id))
                          }
                        />{" "}
                        {item.label}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}
            <fieldset>
              <legend>Pages à lire</legend>
              <p className="text-sm text-muted-foreground">
                Séparez les pages par des virgules. Un champ vide sélectionne toutes les pages de ce plan.
              </p>
              {rows.map((r) => (
                <label key={r.id} className="grid gap-1">
                  {r.name}
                  {r.pageCount ? ` · ${r.pageCount} page(s)` : ""}
                  <Input
                    className="rounded border p-2"
                    value={pages[r.id] ?? ""}
                    onChange={(e) => setPages({ ...pages, [r.id]: e.target.value })}
                  />
                </label>
              ))}
              {invalidPages && <p role="alert">Choisissez des numéros de page présents dans ce plan.</p>}
            </fieldset>
            <label className="grid gap-1">
              Consigne du chiffreur
              <Textarea
                className="rounded border p-2"
                rows={3}
                maxLength={2000}
                value={instruction}
                onChange={(e) => setInstruction(e.target.value)}
              />
              <span className="text-sm text-muted-foreground">
                Elle complète les règles de mesure de MergeOne et ne peut pas les contredire. 2 000 caractères maximum.
              </span>
            </label>
            <Button type="button" variant="link" onClick={reset}>
              Repartir des réglages de l’affaire
            </Button>
            </fieldset>}
            {inlineResume && payment.ready && payment.choice && !payment.error && !payment.notice &&
              !payment.defaultSourceChanged && (payment.value.source === "chatgpt_plan" || ceiling) ? <>
              {payment.value.source === "personal_api_key" && ceiling && <p>
                Les opérations restantes utiliseront votre clé API OpenAI, avec un plafond de{" "}
                <strong>{formatAiCeiling(ceiling * TAKEOFF_NANO_USD_PER_CENT)}</strong> pour cette reprise.
              </p>}
              <Disclosure label="Réglages IA">{paymentFields}</Disclosure>
            </> : paymentFields}
            {payment.value.source === "chatgpt_plan" && (
              <p>
                Cette demande utilise votre forfait ChatGPT. Coût facturé par clé API : 0 €.
                {!sheet.listRevisionId &&
                  ` Plafond de la demande : ${sheet.tokenCeiling.toLocaleString("fr-FR")} jetons.`}
              </p>
            )}
          </fieldset>
          {rows.some((r) => !r.confirmed) && (
            <p>
              Confirmez les nouveaux plans dans les{" "}
              <Link className="underline" href={affaireTakeoffZoneHref(projectId, { openOptions: true })}>
                paramètres du métré
              </Link>
              .
            </p>
          )}
          {differs && <p role="status">{inlineResume
            ? "Une autre demande attend son reçu. Retrouvez-le avant de confirmer la reprise."
            : "Les choix affichés diffèrent de la demande en attente. Réessayez la demande initiale ou attendez son reçu avant de confirmer ces changements."}</p>}
          {error && <p role="alert">{error}</p>}
          {planChanged && !inlineResume && (
            <Button variant="link" onClick={() => {
              const url = new URL(window.location.href);
              url.searchParams.delete("relirePlan");
              url.searchParams.set("relire", all ? "tous" : rows[0].id);
              window.location.assign(url.href);
            }}>Rouvrir la lecture</Button>
          )}
          {stale && (
            <p role="alert">
              Les réglages de l’affaire ou la liste des postes ont changé. Fermez puis rouvrez la lecture pour vérifier
              et confirmer les nouveaux réglages.
            </p>
          )}
        </DialogBody>
        <DialogFooter>
          {unanswered && <Button variant="link" disabled={busy} onClick={() => void readReceipt()}>Retrouver le reçu</Button>}
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Annuler
          </Button>
          <Button disabled={busy || (inlineResume && (differs || !canLaunch)) || (unanswered ? !unanswered.originalReading : !canLaunch)} onClick={() => void submit(differs)}>
            {differs && !inlineResume ? "Réessayer la demande initiale" : resume ? "Confirmer la reprise" : "Confirmer la lecture"}
          </Button>
        </DialogFooter>
  </>;
  if (inlineResume) return <>
    <h4 className="text-base font-semibold">{heading}</h4>
    <p>{rows[0].name}</p>
    {body}
  </>;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>
            {all ? `Les ${rows.length} plans du dossier seront relus.` : rows[0].name}
          </DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
