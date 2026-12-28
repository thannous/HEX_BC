"use client";

import { useEffect, useMemo, useState } from "react";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { takeoffScopeCoverage } from "@/lib/takeoff/scope-coverage";
import { quantitySourceComparison } from "@/lib/takeoff/quantity-review-policy";
import { takeoffReviewContextResponseSchema, type TakeoffReviewContext } from "@/lib/takeoff/review-context-contracts";
import type { TakeoffJobItem } from "@/lib/takeoff/types";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { plural } from "@/lib/text/plural";
import { formatEUR } from "@/lib/money";
import { asRecord } from "@/lib/value-guards";

const money = (value: number | null) => value === null ? "Montant inconnu" : formatEUR(value);

/**
 * The takeoff's review context (amounts of its posts, its lines' prices), read again once a line changed: the panel's
 * posts, the important lines of the targeted review and its « Gros montants » and « Non chiffré » filters (TI-701) read
 * the same answer. A read that fails keeps the last answer, with the error.
 */
export function useTakeoffReviewContext(jobId: string, items: readonly TakeoffJobItem[], enabled = true) {
  const [context, setContext] = useState<TakeoffReviewContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revision = items.map(item => item.updated_at).join("|");
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/review-context`, { signal: controller.signal, credentials: "same-origin" })
      .then(async response => {
        const envelope = await response.json() as { ok: boolean; data?: unknown };
        if (!response.ok || !envelope.ok) throw new Error("Montants de contrôle indisponibles.");
        const next = takeoffReviewContextResponseSchema.parse(envelope.data);
        if (controller.signal.aborted) return;
        setContext(next);
        setError(null);
      }).catch(() => { if (!controller.signal.aborted) setError("Montants de contrôle indisponibles : le risque financier reste à apprécier."); });
    return () => controller.abort();
  }, [enabled, jobId, revision]);
  return { context, error };
}

/** The lines of the posts the review recommends checking (TI-681). */
export function importantReviewItemIds(context: TakeoffReviewContext | null) {
  return reviewPostsToCheck(context).flatMap(post => post.item_ids);
}

/** The estimate's posts the review recommends checking, with their amounts. */
export function reviewPostsToCheck(context: TakeoffReviewContext | null) {
  return context?.posts.filter(post => post.recommend_review !== false || (post.impact_cents ?? 0) > 0) ?? [];
}

/** The lines whose two readings (vector, model) disagree, one per comparison group. */
export function reviewSourceGaps(items: readonly TakeoffJobItem[]) {
  return [...new Map(items.filter(item => !item.is_excluded).flatMap(item => {
    const comparison = quantitySourceComparison(item.metadata);
    return comparison?.delta ? [[comparison.group, { item, comparison }] as const] : [];
  })).values()];
}

export function TakeoffReviewPolicyPanel({ items, providerMeta, context, error, onFocusItem, hasDestination = true }: {
  items: TakeoffJobItem[]; providerMeta: Record<string, unknown> | null;
  hasDestination?: boolean; context: TakeoffReviewContext | null; error: string | null; onFocusItem: (id: string) => void;
}) {
  const coverage = useMemo(() => {
    const parsed = takeoffPreparationSchema.safeParse((asRecord((asRecord(providerMeta) ?? {}).preparation_snapshot) ?? {}).preparation);
    return takeoffScopeCoverage(parsed.success ? parsed.data : null, items);
  }, [items, providerMeta]);
  const highlighted = reviewPostsToCheck(context);
  const sourceGaps = reviewSourceGaps(items);
  return <section aria-label="Contrôle ciblé et couverture" className="min-w-0 space-y-4 break-words text-sm">
    {hasDestination ? <p>Contrôle recommandé dès 1 000 € HT ou 1 % du lot, et pour toute anomalie. L&apos;envoi reste possible.</p> : null}
    {error ? <p role="status" className="text-warning">{error}</p> : null}
    {context?.unlinked_item_ids.length ? <p data-review-policy="unlinked" className="text-warning">{plural(context.unlinked_item_ids.length, "ligne")} sans rattachement chiffré : enjeu financier inconnu.</p> : null}
    {sourceGaps.length ? <ul data-coverage-point="gaps" aria-label="Écarts entre les lectures" className="space-y-2">{sourceGaps.map(({ item, comparison }) =>
      <li key={comparison.group}>
        <strong>Écart de lecture : {item.designation}</strong> - vectoriel {comparison.vector} {comparison.unit},
        ChatGPT {comparison.model} {comparison.unit} - écart {Math.abs(comparison.delta)} {comparison.unit}.
        <span> {item.source_file_name}, page {item.source_page}.</span>
        <Button size="xs" variant="ghost" onClick={() => onFocusItem(item.id)}>Voir sur le plan</Button>
      </li>)}</ul> : null}
    {highlighted.length ? <ul data-coverage-point="posts" aria-label="Postes à contrôler" className="space-y-2">
      {highlighted.map(post => <li key={post.line_id}>
        <span className="font-medium">{post.title}</span> - {money(post.amount_cents)} HT
        {post.impact_cents !== null ? <span> - écart estimé : {money(post.impact_cents)} HT</span> : null}
        {post.item_ids[0] ? <Button size="xs" variant="ghost" onClick={() => onFocusItem(post.item_ids[0])}>Voir sur le plan</Button> : null}
      </li>)}
    </ul> : null}
    <Disclosure label="Couverture des bâtiments, étages, zones et réseaux" contentClassName="space-y-2">
      {!coverage.known ? <p className="text-warning">Périmètre attendu non renseigné : la complétude ne peut pas être établie.</p> :
        <RegisterTableScroll label="Comparaison avec le périmètre attendu">
        <table className="register-table" data-register="atelier"><caption className="sr-only">Comparaison avec le périmètre attendu</caption>
          <thead><tr><th scope="col">Périmètre</th><th scope="col">État</th><th scope="col" data-figure>Repérés</th></tr></thead>
          <tbody>{coverage.entries.map(entry => <tr key={`${entry.kind}:${entry.label}`}>
            <td>{entry.kind} - {entry.label}</td><td>{entry.status === "not_analysed" ? "Non analysé" : entry.status === "incomplete" ? "Incomplet" : "Analysé - à contrôler"}</td>
            <td data-figure>{entry.item_ids.length}</td>
          </tr>)}</tbody>
        </table>
        </RegisterTableScroll>}
      {coverage.known ? <p className="text-muted-foreground">Un poste repéré ne prouve pas que le métré est complet.</p> : null}
    </Disclosure>
    {hasDestination && <p className="text-muted-foreground">Longueurs vendues : cumul par ligne de devis, puis arrondi unique au mètre supérieur.</p>}
  </section>;
}
