"use client";

import { useEffect, useMemo, useState } from "react";
import { ScaleIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { ESTIMATE_LINE_NATURE_LABELS } from "@/lib/estimates/line-nature";
import { useEstimateV3AmountsUnavailable } from "@/components/estimates/v3/V3LineCells";
import { comparePrices, priceComparisonShortfalls, priceGapFingerprint, priceGapSnapshot, type PriceGapItem } from "@/lib/estimates/price-gaps";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { readPriceGapReasons, savePriceGapReason } from "@/lib/estimates/price-gap-actions";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";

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
  if (reason) return <p role="status"><strong>Écart justifié</strong> - {reason}</p>;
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
          : "Le motif n'a pas pu être enregistré. Réessayez.");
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
    <Label htmlFor={review.fingerprint}>Motif de l&apos;écart</Label>
    <Textarea id={review.fingerprint} maxLength={1000} value={text} onChange={(event) => setText(event.target.value)} />
    <Button type="submit" className="justify-self-start" variant="outline" disabled={pending || !text.trim()}>
      {pending ? "Enregistrement…" : "Enregistrer le motif"}
    </Button>
    {message && <p role="alert">{message}</p>}
  </form>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "success" | "warning" }) {
  // A phone has no room for three tiles side by side: each figure takes a row, its name before it.
  return <div className="flex items-baseline justify-between gap-2 rounded-control border border-border bg-surface-subtle px-4 py-2 sm:block">
    <p className="text-xs text-muted-foreground">{label}</p>
    <p className={cn("text-xl font-semibold tabular-nums", tone === "success" && "text-success", tone === "warning" && "text-warning")}>{value}</p>
  </div>;
}

export default function EstimatePriceGapsDialog({ items, versionId, currency, v3, readOnly, numbers, onClose }: {
  items: readonly PriceGapItem[]; versionId: string; currency: SupportedEstimateCurrency;
  v3: boolean; readOnly: boolean; numbers: Readonly<Record<string, string>>; onClose: () => void;
}) {
  const comparison = useMemo(() => comparePrices(items, versionId, v3), [items, versionId, v3]);
  // Sale prices that could not be read are not missing from the estimate.
  const amountsUnavailable = useEstimateV3AmountsUnavailable();
  const shortfalls = priceComparisonShortfalls(comparison).filter(({ key }) => !amountsUnavailable || key !== "salePrice");
  const entries = useMemo(() => comparison.gaps
    .map((group) => ({ group, snapshot: priceGapSnapshot(group, currency) })), [comparison, currency]);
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
        <DialogDescription>PU de vente HT des postes identiques : même article, DN, unité et prestation.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        {error && <div role="alert">Lecture des motifs indisponible. <Button variant="outline"
          onClick={() => { setError(false); setAttempt((n) => n + 1); }}>Réessayer</Button></div>}
        {/* What was compared comes before any gap: « no gap » without a comparison is not a passed control (TI-855). */}
        <div className="space-y-2" data-testid="estimate-price-gap-summary" data-comparisons={comparison.comparisons}>
          {comparison.comparisons > 0 ? <div className="grid gap-2 sm:grid-cols-3">
            <Stat label="Rapprochements" value={String(comparison.comparisons)} />
            <Stat label="Postes comparés" value={`${comparison.comparedLines}/${comparison.pricedLines}`} />
            <Stat label="Écarts" value={String(comparison.gaps.length)} tone={comparison.gaps.length ? "warning" : "success"} />
          </div> : <div className="flex flex-col items-center gap-1 rounded-control border border-dashed border-border px-4 py-6 text-center">
            <ScaleIcon aria-hidden="true" className="size-6 text-muted-foreground" />
            <p className="font-semibold">Aucun poste comparable</p>
            <p className="text-xs text-muted-foreground">{plural(comparison.pricedLines, "poste chiffré", "postes chiffrés")}</p>
          </div>}
          {shortfalls.length > 0 && <div className="flex flex-wrap items-center gap-2" data-testid="estimate-price-gap-shortfalls">
            <span className="text-xs font-semibold uppercase tracking-widest text-warning">Données insuffisantes</span>
            {shortfalls.map(({ key, label }) => <Badge key={key} variant="warning">{label}</Badge>)}
          </div>}
        </div>
        {entries.map(({ group, snapshot }) => {
          const review = reviews?.get(snapshot);
          return <section key={snapshot} className="space-y-4 rounded-control border border-border p-4">
            <h3 className="font-semibold">{group.title}</h3>
            <p className="text-sm text-muted-foreground">{ESTIMATE_LINE_NATURE_LABELS[group.nature]}</p>
            <ul className="space-y-2">{group.occurrences.map((line) => <li key={line.id} className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span>{line.path.join(" › ") || "Racine du devis"} - {numbers[line.id] && `${numbers[line.id]} `}{line.title}</span>
              <strong className="tabular-nums">{formatCurrency(line.cents, currency)} / {displayUnit(group.unit)}</strong>
            </li>)}</ul>
            {review ? <Reason review={review} versionId={versionId} readOnly={readOnly} />
              : !error && <p role="status">Lecture du motif…</p>}
          </section>;
        })}
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
