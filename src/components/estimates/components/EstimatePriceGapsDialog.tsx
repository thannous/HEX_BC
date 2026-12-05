"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { ESTIMATE_LINE_NATURE_LABELS } from "@/lib/estimates/line-nature";
import { findPriceGaps, priceGapFingerprint, priceGapSnapshot, type PriceGapItem } from "@/lib/estimates/price-gaps";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { readPriceGapReasons, savePriceGapReason } from "@/lib/estimates/price-gap-actions";
import { selectInChunks } from "@/lib/supabase/in-chunks";

type Review = { fingerprint: string; reason?: string };

async function readReviews(snapshots: string[], versionId: string) {
  const fingerprints = await Promise.all(snapshots.map(priceGapFingerprint));
  const { data, error } = await selectInChunks(fingerprints, (chunk) => readPriceGapReasons(versionId, chunk));
  if (error) throw new Error("Lecture des motifs indisponible.");
  const reasons = new Map(data.map((row) => [row.fingerprint, row.reason]));
  return new Map(snapshots.map((snapshot, index) => {
    const fingerprint = fingerprints[index];
    return [snapshot, { fingerprint, reason: reasons.get(fingerprint) }] as const;
  }));
}

function Reason({ review, versionId, readOnly }: { review: Review; versionId: string; readOnly: boolean }) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState<string>();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const reason = review.reason ?? saved;
  if (reason) return <p role="status"><strong>Écart justifié</strong> · {reason}</p>;
  if (readOnly) return <p>Écart à examiner</p>;

  async function save() {
    setPending(true);
    setMessage("");
    try {
      const { data, error } = await savePriceGapReason({
        versionId, sessionId: getEstimateDraftLockSessionId(versionId),
        fingerprint: review.fingerprint, reason: text.trim(),
      });
      if (error || !data) {
        setMessage(error === "42501"
          ? "Reprenez la main sur ce brouillon pour enregistrer le motif."
          : "Le motif n’a pas pu être enregistré. Réessayez.");
      } else {
        setSaved(data);
      }
    } catch {
      setMessage("Connexion interrompue. Réessayez pour enregistrer le motif.");
    } finally {
      setPending(false);
    }
  }

  return <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <Label htmlFor={review.fingerprint}>Motif de l’écart</Label>
    <Textarea id={review.fingerprint} maxLength={1000} value={text} onChange={(event) => setText(event.target.value)} />
    <Button type="submit" className="justify-self-start" variant="outline" disabled={pending || !text.trim()}>
      {pending ? "Enregistrement…" : "Enregistrer le motif"}
    </Button>
    {message && <p role="alert">{message}</p>}
  </form>;
}

export default function EstimatePriceGapsDialog({ items, versionId, currency, v3, readOnly, numbers, onClose }: {
  items: readonly PriceGapItem[]; versionId: string; currency: SupportedEstimateCurrency;
  v3: boolean; readOnly: boolean; numbers: Readonly<Record<string, string>>; onClose: () => void;
}) {
  const entries = useMemo(() => findPriceGaps(items, versionId, v3)
    .map((group) => ({ group, snapshot: priceGapSnapshot(group, currency) })), [items, versionId, v3, currency]);
  // Identical displayed prices keep their reason and unsaved form across unrelated editor refreshes.
  const snapshotList = JSON.stringify(entries.map(({ snapshot }) => snapshot).sort());
  const [reviews, setReviews] = useState<Map<string, Review>>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    const snapshots: string[] = JSON.parse(snapshotList);
    if (snapshots.length) {
      void readReviews(snapshots, versionId).then(
        (saved) => { if (current) { setReviews(saved); setError(false); } },
        () => { if (current) setError(true); },
      );
    }
    return () => { current = false; };
  }, [snapshotList, versionId, attempt]);

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent size="lg">
      <DialogHeader>
        <DialogTitle>Écarts de prix</DialogTitle>
        <DialogDescription>Prix unitaires de vente HT de postes du devis ayant le même article, le même DN, la même unité et la même prestation.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        {error && <div role="alert">Lecture des motifs indisponible. <Button variant="outline"
          onClick={() => { setError(false); setAttempt((n) => n + 1); }}>Réessayer</Button></div>}
        {!entries.length && <p>Aucun écart de prix entre les postes comparables.</p>}
        {entries.map(({ group, snapshot }) => {
          const review = reviews?.get(snapshot);
          return <section key={snapshot} className="space-y-4 rounded-control border border-border p-4">
            <h3 className="font-semibold">{group.title}</h3>
            <p className="text-sm text-muted-foreground">{ESTIMATE_LINE_NATURE_LABELS[group.nature]}</p>
            <ul className="space-y-2">{group.occurrences.map((line) => <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span>{line.path.join(" › ") || "Racine du devis"} · {numbers[line.id] && `${numbers[line.id]} `}{line.title}</span>
              <strong className="tabular-nums">{formatCurrency(line.cents, currency)} / {group.unit}</strong>
            </li>)}</ul>
            {review ? <Reason review={review} versionId={versionId} readOnly={readOnly} />
              : !error && <p role="status">Lecture du motif…</p>}
          </section>;
        })}
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
