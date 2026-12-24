"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { readEstimateOutlineAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { settleReviewDecisionAction } from "@/app/dashboard/affaires/_actions/review-outline";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard } from "@/components/ui/register-card";
import { plural } from "@/lib/text/plural";
import { REVIEW_DECISION_UNITS, remainingWarnings, reviewDecisions, type ReviewDecision, type ReviewDecisionUnit } from "@/lib/takeoff/review-decisions";
import { TakeoffUnmeasuredQuantities } from "./TakeoffUnmeasuredQuantities";

type Props = ComponentProps<typeof TakeoffUnmeasuredQuantities> & {
  project: string; job: string; viewer: string; editable: boolean; onPending: (pending: boolean) => void; onAdded: () => Promise<void>;
};

export function ReviewArbitrations({ project, job, viewer, editable, messages, items, onAdded, onPending }: Props) {
  const [snapshot, setSnapshot] = useState<{ revision: number; rows: ReviewDecision[] }>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!viewer) return;
    let active = true;
    void readEstimateOutlineAction(project, { kind: "job", id: job }, viewer).then(result => {
      if (!active) return;
      if (result.ok) {
        const rows = reviewDecisions(result.data, job);
        setSnapshot({ revision: result.data.revision, rows });
        onPending(rows.some(row => !row.reviewed));
      }
      else setError(result.error.message);
    }).catch(() => { if (active) setError("Décisions momentanément indisponibles."); });
    return () => { active = false; };
  }, [project, job, viewer, refresh, onPending]);
  const rows = snapshot?.rows ?? [];
  const waiting = rows.filter(row => !row.reviewed).length;

  async function submit(row: ReviewDecision, form: FormData | null) {
    if (!snapshot || busy || !editable) return;
    setBusy(true);
    setError("");
    try {
      const result = await settleReviewDecisionAction({ project, job, viewer, revision: snapshot.revision, key: row.key,
        measure: form ? { quantity: Number(form.get("quantity")), unit: form.get("unit") as ReviewDecisionUnit } : null });
      if (!result.ok) return setError(result.error.message);
      if (form) await onAdded();
      setRefresh(n => n + 1);
    } catch {
      setError("Actualisez la revue pour vérifier l’enregistrement.");
    } finally { setBusy(false); }
  }
  return <>
    {rows.length > 0 && <RegisterCard title="Quantités à confirmer" fact={waiting > 0 ? plural(waiting, "ouvrage") : undefined}>
    {rows.map(row => <div key={row.key} className="space-y-2 border-t border-border-subtle py-4 text-sm last:pb-0">
      <p className="font-semibold">{row.title} · {row.source} {row.page && "p. " + row.page}</p>
      <p>{row.text}</p>
      {row.reviewed ? <p role="status">{row.reviewed === "dismissed" ? "Écarté en revue" : "Décision reportée dans les ouvrages"}</p>
        : editable ? <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          void submit(row, new FormData(event.currentTarget));
        }}>
          {row.page && <>
            <Label className="grid w-32 gap-1">Quantité vérifiée<Input required type="number" size="sm" step="0.001" min="0.001"
              max="999999999" name="quantity" /></Label>
            <Label className="grid w-28 gap-1">Unité<NativeSelect required name="unit" size="sm" defaultValue="">
              <option value="" disabled>Choisir</option>
              {REVIEW_DECISION_UNITS.map(unit => <option key={unit}>{unit}</option>)}
            </NativeSelect></Label>
            <Button type="submit" variant="outline" size="sm" disabled={busy}>Confirmer la quantité</Button>
          </>}
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void submit(row, null)}>Écarter cet ouvrage</Button>
        </form> : <p>Quantité à confirmer</p>}
    </div>)}
    </RegisterCard>}
    {error && <Alert variant="danger">{error}</Alert>}
    <TakeoffUnmeasuredQuantities messages={remainingWarnings(messages, rows)} items={items} />
  </>;
}
