"use client";

import { useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { sameTakeoffDpgfUnit } from "@/lib/takeoff/dpgf-unit";
import { describeDpgfGapBetween, formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { measureRefusals, type MeasureReview } from "@/lib/takeoff/measure-review-contracts";
import { sendMeasureRetention } from "@/lib/takeoff/item-table-client";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { CONFIDENCE_LEVEL_LABELS, quantityConfidence } from "@/lib/takeoff/quantity-review-policy";

/** Exposes the same confirmation as the button. Never exposes the checks, the intent key, or submit. */
export type MeasureRetentionControl = { prepare(answerId: string, revision: string): boolean };

/** Bind the tool's read-only summary and the opening gesture to the same mounted review. */
export function useMeasureRetentionTool(review: MeasureReview | null) {
  const control = useRef<MeasureRetentionControl>(null);
  const retention = useMemo(() => review ? {
    answerId: review.answer_id,
    revision: review.revision,
    quantity: review.quantity,
    unit: review.unit,
    checks: [
      review.gap_required && "écart à la DPGF",
      review.rules_required && "contrôles",
      review.proof_required && "preuve",
    ].filter((value): value is string => Boolean(value)),
    justification: review.reason === "justification_required",
  } : undefined, [review]);
  return { control, retention };
}

type Props = {
  control?: Ref<MeasureRetentionControl>;
  projectId: string; jobId: string; label: string; planName: string;
  review: MeasureReview; canReview: boolean; onRefresh: () => void; onRefused: (error: unknown) => boolean;
  canRetainVerifiedCount?: boolean;
  canValidate?: boolean;
};

export function MeasureRetention({
  control, projectId, jobId, label, planName, review, canReview, onRefresh, onRefused, canRetainVerifiedCount, canValidate,
}: Props) {
  const [intent, setIntent] = useState<{ id: string; useCount: boolean } | null>(null);
  const [checks, setChecks] = useState({ gap_checked: false, rules_checked: false, proof_checked: false });
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const expired = review.previously_retained && review.effective_decision === null;
  const settledAcceptance = review.effective_decision === "accepted" && (review.reason === "already_decided" || review.reason === "quantity_choice");
  const offeredCount = canReview && canRetainVerifiedCount ? review.verified_count : undefined;
  const selectedCount = intent?.useCount ? offeredCount : undefined;
  const selected = selectedCount ?? review;
  const requirements = [
    { key: "gap_checked", needed: selected.gap_required, text: "J’ai vérifié l’écart à la DPGF." },
    { key: "rules_checked", needed: selected.rules_required, text: "J’ai vérifié les justifications des contrôles en échec." },
    { key: "proof_checked", needed: selected.proof_required, text: "J’ai vérifié la preuve de la mesure." },
  ] as const;
  const ready = (intent?.useCount ? Boolean(selectedCount) : !review.reason) && requirements.every(({ key, needed }) => !needed || checks[key]);
  const actionable = canReview && (review.reason === null || review.reason === "justification_required");
  const location = (page: number | null) => page === null ? "" : ` · page ${page}`;
  const links = review.rows.filter(row => row.needs_justification && row.id).map(row => {
    const href = takeoffReviewHref({ projectId, jobId, targeted: true, line: row.id! });
    const params = new URLSearchParams({ reponse: review.answer_id, contribution: row.id! });
    return <Link key={row.id} className="block underline" href={href + "&" + params}>Justifier la contribution{location(row.page)}</Link>;
  });
  const amount = (value: number | null, unit = review.unit) => value === null ? "Aucune" : formatItemQuantity(value, unit);
  // The gap in the poste's words (N60), « 3 u de plus · +300 % »; between two units the referential codes otherwise, its size.
  const gapText = selected.gap === null ? null : selected.quantity !== null && review.reference !== null
    && sameTakeoffDpgfUnit(selected.unit, review.expected_unit)
    ? describeDpgfGapBetween(selected.quantity, review.reference, review.expected_unit) : amount(selected.gap, selected.unit);
  const facts = <div className="space-y-2">
    <p>Quantité observée · {amount(review.quantity)}</p>
    {selectedCount && <><p>Comptage vérifié · {amount(selectedCount.quantity, selectedCount.unit)}</p>
      <p>Pages avec repères retenus · {selectedCount.pages.join(", ")}</p></>}
    <p>Référence DPGF · {amount(review.reference, review.expected_unit)}</p>
    {gapText && <p>Écart à la DPGF · {gapText}</p>}
    {selected.proof_required && <p>Confiance sous le seuil qui demande de vérifier la preuve.</p>}
    {review.rows.map(row => <div key={row.observation_id}>
      <p className="font-medium">Contribution{location(row.page)}</p>
      <p>Quantité de la contribution · {amount(row.quantity, row.unit)}</p>
      {row.evidence && <p>Preuve · {row.evidence}</p>}
      {row.confidence !== null && <p>Confiance · {CONFIDENCE_LEVEL_LABELS[quantityConfidence(row.confidence, row.failures)].toLowerCase()}</p>}
      {row.low_confidence && <p>La preuve de cette contribution doit être vérifiée.</p>}
      {row.failures.map((failure, index) => <p key={index}>Contrôle en échec · {failure}</p>)}
      {row.justification.length > 0 && <p>Justification de {row.author ?? "l’auteur"} · {row.justification.join(" · ")}</p>}
    </div>)}
  </div>;
  function open(useCount: boolean) {
    setChecks({ gap_checked: false, rules_checked: false, proof_checked: false });
    setError("");
    setIntent({ id: crypto.randomUUID(), useCount });
  }
  useImperativeHandle(control, () => ({
    prepare(answerId, revision) {
      if (!actionable || intent || sending.current || answerId !== review.answer_id || revision !== review.revision) return false;
      open(false);
      return true;
    },
  }));
  async function submit() {
    if (!intent || !ready || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      await sendMeasureRetention(projectId, review.answer_id, { intent_key: intent.id, acknowledgement: {
        revision: selected.revision, ...checks, ...(selectedCount && { quantity_source: "verified_count" as const }),
      } });
      setIntent(null);
      onRefresh();
    } catch (caught) {
      if (onRefused(caught)) return;
      setError(isTakeoffApiError(caught) ? caught.message : "Impossible de retenir la mesure.");
      if (isTakeoffApiError(caught) && caught.status === 409) { setIntent(null); onRefresh(); }
    } finally { sending.current = false; setBusy(false); }
  }
  return <div className="space-y-2">
    {expired && <><p role="status">Les éléments sur lesquels vous aviez retenu cette mesure ont changé. Vérifiez la mesure à nouveau.</p>{facts}</>}
    {review.retained && <p>Retenu sur ce plan · {amount(review.retained.quantity, review.retained.unit)}</p>}
    {review.reason && !settledAcceptance && !offeredCount && <p>{measureRefusals[review.reason]}</p>}
    {canReview && review.reason === "justification_required" && links}
    {actionable && <>
      <Button variant="outline" size="sm" onClick={() => open(false)}>Retenir cette mesure</Button>
      {canValidate && <p className="text-xs text-muted-foreground">
        Retenir ouvre le contrôle de cette mesure sur ce plan. Valider accepte la quantité du poste. L’envoi au devis reste séparé.
      </p>}
    </>}
    {offeredCount && <Button variant="outline" size="sm" onClick={() => open(true)}>
      Retenir le comptage vérifié ({amount(offeredCount.quantity, offeredCount.unit)})
    </Button>}
    {!intent && error && <p role="alert">{error}</p>}
    {intent && <Dialog open onOpenChange={open => { if (!open && !busy) setIntent(null); }}>
      <DialogContent data-agent-confirm="Le métreur vérifie et confirme la mesure" data-assistant-retention={review.revision}>
        <DialogHeader><DialogTitle>Retenir cette mesure</DialogTitle><DialogDescription>{label} · {planName}</DialogDescription></DialogHeader>
        {facts}
        {review.reason && !selectedCount && <p>{measureRefusals[review.reason]}</p>}
        {links}
        {requirements.filter(check => check.needed).map(({ key, text }) => <label key={key} className="flex items-start gap-2">
          <input type="checkbox" checked={checks[key]} disabled={busy} onChange={event => setChecks({ ...checks, [key]: event.target.checked })} />{text}
        </label>)}
        {error && <p role="alert">{error}</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => setIntent(null)}>Annuler</Button>
          <Button disabled={!ready || busy} onClick={() => void submit()}>Retenir cette mesure</Button></DialogFooter>
      </DialogContent>
    </Dialog>}
  </div>;
}
