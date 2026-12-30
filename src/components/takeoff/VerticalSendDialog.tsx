"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { readVerticalReceiptAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste";
import { EmptyState } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import { NativeSelect } from "@/components/ui/native-select";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TaskDialogContent } from "@/components/ui/task-dialog";
import { releaseEstimateDraftLock } from "@/lib/estimates/client-locks";
import { COUNT_FORMAT } from "@/lib/format/fr";
import { ensureTakeoffApplyDraftLock } from "@/lib/takeoff/apply-draft-lock";
import { takeoffItemSendLandingHref } from "@/lib/takeoff/apply-landing";
import { callTakeoffApi, isTakeoffApiError, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { verticalConfirmRequest, verticalPreviewResponse, verticalReceipt, verticalStatusLabels,
  type VerticalConfirmRequest, type VerticalPreview, type VerticalSendChoice } from "@/lib/takeoff/vertical-send-contracts";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";

const amount = (cents: number, currency: string) =>
  (cents / 100).toLocaleString("fr-FR", { style: "currency", currency });
const number = (value: number | null) => value === null ? "-" : COUNT_FORMAT.format(value);

const receiptDecision = {
  set: "Part verticale envoyée",
  withdraw: "Part retirée et ligne recomposée",
  keep: "Ligne et quantité conservées comme saisie",
  delete: "Part retirée et ligne supprimée",
  detach: "Part détachée sans recalcul",
} satisfies Record<VerticalPreview["lines"][number]["action"], string>;

const LOST_ANSWER = "La réponse est incertaine. Retrouvez le reçu de cette confirmation.";

function send<T>(project: string, action: "preview" | "confirm", body: unknown, schema: z.ZodType<T>, signal?: AbortSignal) {
  return callTakeoffApi(`/api/affaires/${project}/takeoff/verticals/${action}`, {
    method: "POST", body: JSON.stringify(body), signal,
  }, schema, action === "preview" ? "Impossible de lire l'aperçu de l'envoi." : "La réponse de l'envoi n'a pas été reçue.",
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
}

export function VerticalSendDialog({ projectId, disabled, readOnly }: { projectId: string; disabled: boolean; readOnly: boolean }) {
  const [open, setOpen] = useState(false);
  const [version, setVersion] = useState<string>();
  const [choices, setChoices] = useState<VerticalSendChoice[]>([]);
  const [preview, setPreview] = useState<VerticalPreview | null>(null);
  const [receipt, setReceipt] = useState<z.infer<typeof verticalReceipt> | null>(null);
  const [error, setError] = useState("");
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<VerticalConfirmRequest | null>(null);
  const submitting = useRef(false);
  const key = `takeoff-vertical-confirmation:${projectId}`;
  const [receiptCurrency,setReceiptCurrency] = useState<string>();
  const [copyReceipt,setCopyReceipt] = useState<{id:string;copied_from_receipt_id:string} | null>(null);
  const currency = receiptCurrency ?? receipt?.currency ?? preview?.versions.find(v => v.id === preview.version_id)?.currency ?? "EUR";

  useEffect(() => {
    if (!open || readOnly || receipt || copyReceipt || pending) return;
    const controller = new AbortController();
    void send(projectId,"preview",{ version_id:version, choices },verticalPreviewResponse,controller.signal)
      .then(result => { if (!controller.signal.aborted) setPreview(result); })
      .catch((failure: Error) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [open, readOnly, receipt, copyReceipt, pending, projectId, choices, version, revision]);

  const requestedReceipt = useSearchParams()?.get("recu");
  useEffect(() => {
    if (!requestedReceipt) return;
    let active = true;
    void readVerticalReceiptAction(projectId,requestedReceipt).then(unwrapTakeoffActionResult).then(found => {
      if (!active) return;
      setOpen(true);
      if (found?.kind === "send") { setCopyReceipt(null); setReceiptCurrency(found.currency); setReceipt(found.receipt); }
      else if (found?.kind === "copy") { setReceipt(null); setCopyReceipt(found); }
      else setError("Ce reçu d'envoi est indisponible dans cette affaire.");
    }).catch(() => { if (active) { setOpen(true); setError("Impossible de lire le reçu."); } });
    return () => { active = false; };
  }, [projectId,requestedReceipt]);

  function select(next: VerticalSendChoice[]) {
    setPreview(null);
    setChoices(next);
    setError("");
  }

  function openDialog() {
    setCopyReceipt(null); setReceiptCurrency(undefined);
    // A draft or a part chosen earlier may have been sealed, deleted or removed since: the server offers both again. A
    // confirmation whose answer was lost keeps its own choices in the pending request.
    setVersion(undefined);
    setChoices([]);
    setReceipt(null);
    setPreview(null);
    setError("");
    try {
      const previous = verticalConfirmRequest.safeParse(JSON.parse(sessionStorage.getItem(key) ?? "null"));
      setPending(previous.success ? previous.data : null);
    } catch { setPending(null); }
    setOpen(true);
  }

  async function confirm() {
    if (submitting.current) return;
    const command = pending ?? (preview?.version_id && preview.digest && preview.amounts ? {
      version_id:preview.version_id, choices, digest:preview.digest, amounts:preview.amounts, request_id:crypto.randomUUID(),
    } : null);
    if (!command) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    let release = false;
    try {
      // Replaying first can recover a committed result after the version was sealed or the lease was lost.
      if (!pending) {
        const lock = await ensureTakeoffApplyDraftLock(command.version_id);
        release = lock.shouldRelease || Boolean(lock.acquireAttempted && !lock.lockedByOther);
        if (!lock.acquired) { setError(lock.errorMessage ?? "Le brouillon est déjà réservé."); return; }
      }
      sessionStorage.setItem(key, JSON.stringify(command));
      const result = await send(projectId,"confirm",command,verticalReceipt);
      sessionStorage.removeItem(key);
      setPending(null);
      setReceipt(result);
      setChoices([]);
    } catch (failure) {
      if (!isTakeoffApiError(failure) || failure.status < 400 || failure.status === 408 || failure.status >= 500) {
        setPending(command);
        setError(LOST_ANSWER);
      } else {
        sessionStorage.removeItem(key);
        setPending(null);
        setError(failure.message);
        setPreview(null);
        setChoices(command.choices.map(({ item_id,action }) => ({ item_id,action })));
        refresh(value => value+1);
      }
    } finally {
      if (release) await releaseEstimateDraftLock(command.version_id).catch(() => false);
      submitting.current=false;
      setBusy(false);
    }
  }

  const finished = Boolean(copyReceipt || receipt);
  // Nothing to choose from: the failure, or the answer still to find, is the dialog's content, not a note beside a confirmation.
  const unread = !finished && (Boolean(pending) || (Boolean(error) && !preview));
  const totals = copyReceipt ? null : receipt ? receipt.amounts : pending ? null : preview?.amounts;

  return <>
    {!readOnly && <Button size="sm" variant="outline" disabled={disabled} onClick={openDialog}>Envoyer les liaisons verticales au devis</Button>}
    <Dialog open={open} onOpenChange={next => { if (!submitting.current) setOpen(next); }}>
      <TaskDialogContent title="Envoyer les liaisons verticales au devis" bodyLabel="Parts verticales du devis"
        footerAlert={error && !unread ? <Alert variant="danger">{error}</Alert> : undefined}
        footerNote={totals && `Total HT du brouillon ${amount(totals.before,currency)} → ${amount(totals.after,currency)}`}
        actions={<>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(false)}>{finished ? "Fermer" : "Annuler"}</Button>
          {pending ? <Button disabled={busy} onClick={() => void confirm()}>Retrouver le reçu</Button>
            : !finished && preview && <Button disabled={busy || !preview.digest || !choices.length || preview.lines.some(line=>line.selected && line.reason)}
              onClick={()=>void confirm()}>{busy ? "Envoi en cours…" : "Confirmer la sélection"}</Button>}
        </>}>
        {unread && <Alert variant="danger">{error || LOST_ANSWER}</Alert>}
        {copyReceipt ? <section role="status" className="space-y-2 text-sm">
          <h3 className="font-semibold">Reçu de duplication</h3>
          <p>La version a repris la part verticale envoyée. Reçu {copyReceipt.id}.</p>
          <Link className="underline" href={`?recu=${copyReceipt.copied_from_receipt_id}`}>Consulter le reçu d&apos;origine</Link>
        </section> : receipt ? <section role="status" className="space-y-2 text-sm">
          <h3 className="font-semibold">Envoi confirmé</h3>
          <p className="text-muted-foreground">Reçu {receipt.receipt_id}</p>
          {receipt.lines.map(line => <p key={line.item_id}>
            <strong>{line.label ? `${line.label} - ` : ""}{receiptDecision[line.action]}</strong>{line.usage ? ` - Usage : ${line.usage}` : ""}<br />
            {number(line.quantity_before)} → {number(line.quantity_after)} {displayUnit(line.line_unit)} - HT net {amount(line.ht_before,currency)} → {amount(line.ht_after,currency)}
            {line.estimate_item_id && line.action!=="delete" && <Link className="ml-2 underline" href={takeoffItemSendLandingHref(receipt.version_id,{
              lines_written:[line.estimate_item_id],sections_created:[],
            })}>Ouvrir la ligne du devis</Link>}
          </p>)}
        </section> : !pending && preview ? <>
          {preview.versions.length ? <label className="grid gap-1 text-sm font-medium">Brouillon du devis
            <NativeSelect size="sm" value={preview.version_id ?? ""} disabled={busy}
              onChange={event => { setVersion(event.target.value); select([]); }}>
              {!preview.version_id && <option value="">Choisir un brouillon</option>}
              {preview.versions.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
            </NativeSelect>
          </label> : <EmptyState variant="compact" title="Aucun brouillon de devis"
            action={<Link className={buttonVariants({ variant: "outline", size: "sm" })} href={`/dashboard/estimates/new?projectId=${projectId}`}>Créer un brouillon</Link>} />}
          {preview.version_id && !preview.lines.length && <p className="text-sm text-muted-foreground">Aucune part verticale retenue pour ce brouillon.</p>}
          {preview.lines.length > 0 && <div className="divide-y divide-border-subtle border-t border-border-subtle">{preview.lines.map(line => {
            const choice=choices.find(c => c.item_id===line.item_id);
            const update=(next?: VerticalSendChoice) => select([...choices.filter(c => c.item_id!==line.item_id), ...(next ? [next] : [])]);
            const q=choice ?? {item_id:line.item_id,action:"set" as const};
            const source=line.source ?? line.previous?.selection;
            const marks=source?.marks?.filter(m => m.counted);
            const prices=preview.amounts?.lines[line.item_id];
            const unit=displayUnit(line.unit);
            const box="flex items-start gap-2 pointer-coarse:min-h-11 pointer-coarse:items-center";
            return <fieldset key={line.item_id} className="min-w-0 space-y-1 py-4 text-sm" disabled={busy}>
              <legend className="float-left w-full pb-1 font-semibold">{line.label}</legend>
              <p className="clear-both text-muted-foreground">{verticalStatusLabels[line.status]} - {line.estimate_item_id ? line.title : "Ligne à créer"} - {line.sections.map(s=>s.title).join(" / ")}</p>
              <p>Plans {number(line.plan_quantity)} - part verticale {number(line.previous?.quantity ?? null)} → {number(choice?.action==="withdraw" ? 0 : line.source?.quantity ?? null)} {unit}</p>
              {source && <p className="text-muted-foreground">{source.scope_kind==="shaft" ? `GT ${source.shaft_number} - ` : ""}{source.lines.map(l=>[l.nature,l.material,l.diameter].filter(Boolean).join(" ")).join(", ")}
                {marks?.length ? ` - ${marks.slice(0,8).map(m=>m.name).join(", ")} (${plural(marks.length,"repère")})` : ` - ${plural(source.verticals_count,"liaison")}`}
                {source.left_out_count ? ` - ${plural(source.left_out_count,"tronçon omis","tronçons omis")}` : ""}</p>}
              <p>Quantité de ligne {number(line.quantity_before)} → {number(line.quantity_after)} {displayUnit(line.line_unit)}
                {prices ? ` - HT net ${amount(prices[0],currency)} → ${amount(prices[1],currency)}` : ` - HT net actuel ${amount(line.ht_before,currency)}`}</p>
              {line.reference!==null && <p className="text-muted-foreground">Référence DPGF {number(line.reference)} {unit}</p>}
              {line.usage && <p>Usage de la ligne : {line.usage}</p>}
              {line.reason && <p className="text-warning">{line.reason}</p>}
              {line.receipt_id && <Link className="underline" href={`?recu=${line.receipt_id}`}>Consulter le dernier reçu</Link>}
              {line.source?.active && line.status!=="sent" && <label className={box}><input type="checkbox" checked={choice?.action==="set"}
                onChange={e=>update(e.target.checked ? {item_id:line.item_id,action:"set"} : undefined)} /> Envoyer la part de ce poste</label>}
              {line.previous && <label className={box}><input type="checkbox" checked={choice?.action==="withdraw"}
                onChange={e=>update(e.target.checked ? {item_id:line.item_id,action:"withdraw"} : undefined)} /> Retirer la part du devis</label>}
              {choice && (line.action==="keep" || line.action==="detach" && line.estimate_item_id) && <label className={box}><input type="checkbox" checked={Boolean(q.keep)}
                onChange={e=>update({...q,keep:e.target.checked})} /> Conserver cette ligne et sa quantité comme saisie</label>}
              {choice && (line.reason?.includes("rattachement") || q.reattach) && <label className={box}><input type="checkbox" checked={Boolean(q.reattach)}
                onChange={e=>update({...q,reattach:e.target.checked})} /> Rattacher de nouveau cette ligne</label>}
              {choice && line.quantity_before!==null && line.quantity_before!==line.expected_quantity && <label className={box}><input type="checkbox" checked={Boolean(q.recompose)}
                onChange={e=>update({...q,recompose:e.target.checked})} /> Utiliser la quantité recomposée</label>}
              {choice && line.review_gap && <label className={box}><input type="checkbox" checked={Boolean(q.accept_gap)}
                onChange={e=>update({...q,accept_gap:e.target.checked})} /> Accepter l&apos;écart de {number(line.gap)} {unit}</label>}
              {line.action==="delete" && <p className="text-warning">La ligne sans prix ni usage sera supprimée.</p>}
            </fieldset>;
          })}</div>}
        </> : !pending && !error && <p role="status" className="text-sm text-muted-foreground">Lecture de l&apos;aperçu…</p>}
      </TaskDialogContent>
    </Dialog>
  </>;
}
