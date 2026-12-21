"use client";

import { useEffect, useState, type ComponentProps } from "react";
import { readEstimateOutlineAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";
import { settleReviewDecisionAction } from "@/app/dashboard/affaires/_actions/review-outline";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { remainingWarnings, reviewDecisions, type ReviewDecision } from "@/lib/takeoff/review-decisions";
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

  async function submit(row: ReviewDecision, form: FormData | null) {
    if (!snapshot || busy || !editable) return;
    setBusy(true);
    setError("");
    try {
      const result = await settleReviewDecisionAction({ project, job, viewer, revision: snapshot.revision, key: row.key,
        measure: form ? { quantity: Number(form.get("quantity")), unit: form.get("unit") as NonNullable<Parameters<typeof settleReviewDecisionAction>[0]["measure"]>["unit"] } : null });
      if (!result.ok) return setError(result.error.message);
      if (form) await onAdded();
      setRefresh(n => n + 1);
    } catch {
      setError("Actualisez la revue pour vérifier l’enregistrement.");
    } finally { setBusy(false); }
  }
  return <>
    {rows.map(row => <div key={row.key} className="space-y-2 border-b border-border py-4 text-sm">
      <p className="font-semibold">{row.title} · {row.source} {row.page && "p. " + row.page}</p>
      <p>{row.text}</p>
      {row.reviewed ? <p role="status">{row.reviewed === "dismissed" ? "Écarté en revue" : "Décision reportée dans les ouvrages"}</p>
        : editable ? <form className="flex flex-wrap items-end gap-4" onSubmit={event => {
          event.preventDefault();
          void submit(row, new FormData(event.currentTarget));
        }}>
          {row.page && <>
            <label>Quantité vérifiée<Input required type="number" step="0.001" min="0.001" max="999999999" name="quantity"
              className="mt-1 block w-28 rounded border bg-background p-2" /></label>
            <label>Unité<NativeSelect required name="unit" defaultValue="" className="mt-1 block rounded border bg-background p-2">
              <option value="" disabled>Choisir</option>
              {["u", "ml", "m²", "m³", "ens", "kg", "t", "h"].map(unit => <option key={unit}>{unit}</option>)}
            </NativeSelect></label>
            <Button type="submit" variant="primary" disabled={busy}>Confirmer la quantité</Button>
          </>}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => void submit(row, null)}>Écarter cet ouvrage</Button>
        </form> : <p>Quantité à confirmer</p>}
    </div>)}
    {error && <p role="alert">{error}</p>}
    <TakeoffUnmeasuredQuantities messages={remainingWarnings(messages, rows)} items={items} />
  </>;
}
