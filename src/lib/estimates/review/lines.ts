import type { EstimateV3Breakdown } from "@/lib/estimates/engine-v3/types";
import { readFoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { isKitSection } from "@/lib/estimates/kit-presentation";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { foldWords } from "@/lib/text/fold";
import type { Database } from "@/types/database";
import type { Analysis, Card, ReviewQuery } from "./contract";

export type Item = Database["public"]["Tables"]["estimate_items"]["Row"];
export type Money = (cents: number) => string;
export const moneyFor = (currency: SupportedEstimateCurrency): Money => cents => formatCurrency(cents, currency);
export const figure = (value: number) => value.toLocaleString("fr-FR", { maximumFractionDigits: 4 });

export function lineCadence(item: Item, split: boolean) {
  const key = JSON.stringify([item.product_id || foldWords(item.title), item.unit_code, item.line_nature]);
  const cadence = split ? (item.h_mo_atelier_per_unit ?? 0) + (item.h_mo_chantier_per_unit ?? 0) : item.h_mo_per_unit;
  return { key, cadence };
}

export function reviewLines(items: Item[], breakdown: EstimateV3Breakdown) {
  const sections = new Map(items.filter(i => i.item_type === "section").map(i => [i.id, i]));
  const amounts = new Map(breakdown.lines.map(l => [l.id, l]));
  return items.filter(i => i.item_type === "line").map(item => {
    const section = item.parent_id ? sections.get(item.parent_id) : undefined;
    const visited = new Set<string>();
    let kitRoot: Item | undefined;
    for (let ancestor = section; ancestor && !visited.has(ancestor.id); ancestor = sections.get(ancestor.parent_id ?? "")) {
      visited.add(ancestor.id);
      if (isKitSection(ancestor)) kitRoot = ancestor;
    }
    const calculated = amounts.get(item.id);
    const priced = calculated?.pricing_status === "priced";
    const split = calculated?.labor_split ?? false;
    const origin = readFoPriceOrigin(item.fo_price_origin);
    const source = origin?.kind === "site" ? [origin.site.supplier, origin.site.offer_reference, origin.site.offer_date].filter(Boolean).join(" · ")
      : item.selected_supplier_price_id ? "Offre fournisseur retenue" : origin?.kind === "reference" ? "Prix de référence" : "Source à justifier";
    return {
      id: item.id, name: item.title, unit: item.unit_code ?? "", qty: item.quantity, parent: item.parent_id,
      section: section?.title, kit: !!kitRoot, kitId: kitRoot?.id, kitTitle: kitRoot?.title, status: item.pricing_status, priced, nature: item.line_nature,
      ...lineCadence(item, split), split, supplierPriceId: item.selected_supplier_price_id,
      supply: item.unit_price_ht_cents, source, stale: false, pu: calculated?.pu_ht_cents,
      hours: !priced ? null : split ? (Number(calculated.h_mo_atelier) + Number(calculated.h_mo_chantier)).toFixed(3) : calculated.h_mo,
      gross: priced ? calculated.gross_ht_cents : null, cost: priced ? calculated.cost_ht_cents : null, net: priced ? calculated.line_total_ht_cents : null,
      imposed: calculated?.pu_imposed ?? false, origin: item.source_file_name,
    };
  });
}
export type Line = ReturnType<typeof reviewLines>[number];

export function matches(text: string, filter?: string) {
  if (!filter) return true;
  const words = new Set(foldWords(text).match(/[a-z]+|[0-9]+/g));
  return (foldWords(filter).match(/[a-z]+|[0-9]+/g) ?? []).every(word => words.has(word));
}

const statusLabel: Record<string, string> = {
  included: "Inclus", not_priced: "Non chiffrée", out_of_scope: "Hors lot", for_memory: "Pour mémoire", not_applicable: "Sans objet",
};
const label = (l: Line) => [l.kitTitle !== l.section ? l.kitTitle : undefined, l.section, l.name].filter(Boolean).join(" › ");
const expectsSupply = (line: Line) => line.nature !== "pose_only" && line.nature !== "labor_only";
const expectsLabor = (line: Line) => line.nature !== "supply_only";
const info = (l: Line) => l.priced ? "Chiffrée" : statusLabel[l.status ?? ""] ?? "Sans montant";

export function examineLines(lines: Line[], query: ReviewQuery, money: Money, historical: Map<string, number[]> = new Map()): Analysis {
  const groups = Map.groupBy(lines, l => l.key);
  const ranked: { card: Card; rank: number; exposure: number }[] = [];
  if (query.theme === "ensembles" && !query.ligne) {
    const kits = Map.groupBy(lines.filter(l => l.kit), l => l.kitId ?? l.parent);
    const kitName = ([first]: Line[]) => foldWords(first.kitTitle ?? first.section ?? "");
    const byName = Map.groupBy(kits.values(), kitName);
    const pricedOutside = new Set(lines.filter(l => !l.kit && l.priced).map(l => l.key));
    for (const components of kits.values()) {
      const first = components[0];
      if (!components.some(l => matches(label(l), query.recherche))) continue;
      const priced = components.filter(l => l.priced);
      const total = priced.reduce((sum,l) => sum + (l.gross ?? 0), 0);
      const missing = components.filter(l => l.status === "not_priced" || (l.priced && !l.pu));
      const outside = components.filter(l => l.priced && pricedOutside.has(l.key));
      const present = new Set(components.map(l => l.key));
      const absent = new Set<string>();
      for (const peer of byName.get(kitName(components))!) {
        if (peer === components) continue;
        for (const part of peer) if (!present.has(part.key)) absent.add(part.name);
      }
      const alerts = [
        missing.length && "Prix manquant ou nul · " + missing.map(l => l.name).join(", "),
        outside.length && "Aussi facturé hors kit · " + outside.map(l => l.name).join(", "),
        absent.size && "Présent dans un kit de même nom uniquement · " + [...absent].join(", "),
      ].filter(Boolean);
      ranked.push({ rank: alerts.length ? 3 : 2, exposure: total, card: {
        titre: first.kitTitle || first.section || "Kit", niveau: alerts.length ? "controle" : "info", ligne: first.id,
        constat: [components.length + " composant(s) · avant remise " + money(total), ...alerts].join("\n"),
      } });
    }
  }
  for (const l of lines) {
    if (!matches(label(l), query.recherche) || (query.ligne && l.id !== query.ligne)) continue;
    const peers = groups.get(l.key)!;
    const missing = l.status === "not_priced";
    const supply = expectsSupply(l) && l.priced && !l.supply;
    const labor = expectsLabor(l) && l.priced && !l.cadence;
    const loss = l.cost !== null && l.net !== null ? l.cost - l.net : 0;
    const duplicates = l.priced && peers.some(p => p.id !== l.id && p.parent === l.parent && p.priced && p.qty === l.qty);
    const warnings = [l.stale && "Tarif à revoir", missing && "Prix manquant", supply && "Coût de fourniture nul ou absent", labor && "Cadence absente ou nulle",
      duplicates && "Même composant et quantité dans la rubrique, vérifier le cumul"];
    const add = (niveau: Card["niveau"], constat: string, rank = 0, exposure = 0) =>
      ranked.push({ card: { titre: label(l), ligne: l.id, niveau, constat }, rank, exposure });
    if (query.theme === "risques") {
      if (loss > 0) add("alerte", `Perte sur la ligne de ${money(loss)} après remise. Vente nette ${money(l.net!)} pour ${money(l.cost!)} de déboursé.${l.imposed ? " PU imposé." : ""}`, 3, loss);
      if (warnings.some(Boolean)) add(missing ? "alerte" : "controle",
        `${warnings.filter(Boolean).join(" · ")}. ${l.net == null ? "Impact non chiffrable." : "Vente concernée " + money(l.net) + ", perte inconnue."}`, missing ? 2 : 1, l.net ?? 0);
    } else if (query.theme === "pose") {
      if (!expectsLabor(l) && !l.cadence) continue;
      const others = peers.filter(p => p.id !== l.id && p.priced && p.cadence != null).map(p => p.cadence!);
      const past = historical.get(l.key) ?? [];
      const references = [...others, ...past].sort((a,b) => a-b);
      const min = references[0], max = references.at(-1);
      const unusual = l.cadence != null && max != null && (l.cadence < min || l.cadence > max);
      const compare = max == null ? "Aucune autre cadence comparable." :
        `Plage observée de ${figure(min)} à ${figure(max)} h/${l.unit} (${others.length} dans ce devis, ${past.length} en référence).`;
      add(labor || unusual || duplicates ? "controle" : "info",
        `${info(l)} · ${l.cadence == null ? "Cadence absente" : figure(l.cadence) + " h/" + l.unit} × ${l.qty ?? "?"} ${l.unit}${l.split ? " (atelier + chantier)" : ""}. Temps total du moteur ${l.hours ?? "—"} h. ${compare}${duplicates ? " Vérifier la double pose." : ""}`, Number(labor || unusual || duplicates));
    } else {
      const flags = warnings.filter(Boolean).join(" · ");
      const amount = l.priced && l.supply != null ? money(l.supply) + "/" + l.unit : "—";
      add(flags ? "controle" : "info", [l.kit ? "Composant du kit" : "Ligne de la rubrique", info(l),
        `${l.qty ?? "?"} ${l.unit}`, `Fourniture ${amount}`, l.source, l.origin, flags].filter(Boolean).join(" · "), Number(Boolean(flags)));
    }
  }
  const cards = ranked.sort((a,b) => b.rank - a.rank || b.exposure - a.exposure).map(r => r.card);
  const notes = query.theme === "risques" ? ["Pertes par ordre décroissant, puis postes non chiffrés et autres contrôles. Ne pas additionner les alertes."]
    : query.theme === "pose" ? ["Comparaison par article ou libellé identique, unité et nature de prestation. Vérifiez les conditions de pose."]
    : ["Composition enregistrée. Un intitulé ne suffit pas à prouver que les accessoires sont compris."];
  return { cards, notes };
}
