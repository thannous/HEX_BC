import "server-only";

import { createHash } from "node:crypto";
import { readPriceGapReasons } from "@/lib/estimates/price-gap-actions";
import { priceGapFingerprint, priceGapSnapshot } from "@/lib/estimates/price-gaps";
import { referenceProductId, selectedReferenceWarning } from "@/lib/estimates/reference-quantity";
import { readSelectedReferencePrices } from "@/lib/estimates/reference-quantity-server";
import type { AuthenticatedContext } from "@/lib/estimates/server-context";
import type { SupportedEstimateCurrency } from "@/lib/money";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { crossCheck } from "./before-send-documents";
import { reviewPrices } from "./before-send-prices";
import { beforeSendSources } from "./before-send-sources-server";
import type { Analysis, Card } from "./contract";
import { moneyFor, type Item, type Line } from "./lines";

const rank = { alerte: 0, controle: 1, info: 2 };
type Input = {
  projectId: string; versionId: string; number: number; signal: AbortSignal; local: boolean;
  member: AuthenticatedContext; currency: SupportedEstimateCurrency; clauses: string; items: Item[]; lines: Line[];
  calculated: number; stored: number | null; missingRates: Set<string>;
};

async function reviewCatalogue(input: Input, cards: Card[]) {
  const ids = input.items.flatMap(item => referenceProductId(item, 3) ?? []);
  if (!ids.length) return;
  const prices = await readSelectedReferencePrices(input.member.supabase, input.member.tenantId, ids, { throwOnError: true });
  for (const item of input.items) {
    const warning = selectedReferenceWarning(item, 3, prices.get(item.product_id ?? ""));
    if (warning) cards.push({ titre: "Volume de référence · " + item.title, constat: warning, niveau: "controle", ligne: item.id });
  }
}

export async function beforeSend(input: Input): Promise<Analysis> {
  const { projectId, versionId, signal, items, lines, clauses, currency, calculated, stored, local } = input;
  const money = moneyFor(currency);
  const dossier = await beforeSendSources(projectId, versionId, items, signal, local);
  signal.throwIfAborted();
  const usable = lines.map(line => input.missingRates.has(line.id) ? { ...line, pu: undefined } : line);
  crossCheck(dossier, items, usable, clauses, money);
  const { cards, checks, notes, gapCards } = reviewPrices(items, usable, versionId, money, input.missingRates);
  if (local) {
    try {
      await reviewCatalogue(input, cards);
    } catch { notes.push("Lecture des volumes de référence indisponible."); }
    if (gapCards.size) {
      try {
        const byFingerprint = new Map(await Promise.all([...gapCards].map(async ([gap, card]) =>
          [await priceGapFingerprint(priceGapSnapshot(gap, currency)), card] as const)));
        const result = await selectInChunks([...byFingerprint.keys()], batch => readPriceGapReasons(versionId, batch));
        if (result.error) throw new Error();
        for (const row of result.data) {
          const card = byFingerprint.get(row.fingerprint);
          if (!card || !row.reason) continue;
          card.niveau = "info";
          card.constat = "Écart justifié · " + row.reason.slice(0, 360) + "\n" + card.constat;
        }
      } catch { notes.push("Motifs des écarts de prix à DN identique indisponibles."); }
    }
  }
  if (input.missingRates.size) notes.push("Taux horaire manquant. Le total est incomplet. Les lignes concernées sont exclues des comparaisons de prix.");
  if (!lines.length) notes.push("Aucune ligne de devis à comparer.");
  if (!input.missingRates.size && stored != null && stored !== calculated) cards.push({
    titre: "Total HT à contrôler", niveau: "alerte", impactHtCentimes: Math.abs(stored - calculated),
    constat: "Total du devis enregistré " + money(stored) + ", total recalculé " + money(calculated) + ". Vérifiez les paramètres et les remises.",
  });
  const all = [...cards, ...dossier.cards].sort((a, b) => rank[a.niveau] - rank[b.niveau] ||
    (b.impactHtCentimes ?? -1) - (a.impactHtCentimes ?? -1));
  const count = (level: Card["niveau"]) => all.filter(c => c.niveau === level).length;
  return { cards: all, notes: [...dossier.notes, ...notes],
    sourceRevision: createHash("sha256").update(JSON.stringify([dossier.revisions, dossier.demands,
      lines.map(l => [l.id, l.pu, l.qty, l.net])])).digest("hex"),
    bilan: { numero: input.number, montantHtCentimes: calculated, pieces: dossier.pieces, controles: [...checks, ...dossier.checks],
      alertes: count("alerte"), aVerifier: count("controle"), informations: count("info") },
  };
}
