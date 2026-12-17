"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { frenchDateOnly } from "@/lib/date-only";
import { decision, quantityOf, type Workspace } from "@/lib/estimates/consultation/drafts";
import { needReviews, type Need, type Supply } from "@/lib/estimates/consultation/needs";
import { PRICE_STATES } from "@/lib/estimates/consultation/prices";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";

type Props = {
  reviewLines?: string[];
  groups: Supply[]; needs: Need[]; currency: SupportedEstimateCurrency; today: string;
  work: Workspace; change: (patch: Partial<Workspace>) => void;
  focus?: (id: string) => void; numbers: Readonly<Record<string, string>>;
};
const amount = (quantity: number | null, unit: string) => quantity == null ? "—" : formatDecimalInput(quantity) + " " + unit;
const signed = new Intl.NumberFormat("fr-FR", { signDisplay: "always", maximumFractionDigits: 6 });

function Sources({ need, reviews, currency, focus, numbers }: Pick<Props, "currency" | "focus" | "numbers"> & {
  need: Need; reviews: ReturnType<typeof needReviews>["reviews"];
}) {
  return <Disclosure className="mt-1 text-xs text-foreground-secondary" label="Sources et conditions d’achat">
    {need.measures.map(m => <div key={m.id} className="mt-2">
      <a href={m.href} target="_blank" rel="noreferrer" className="underline">{[...m.path, m.title].join(" › ")}</a>
      {" · "}{amount(m.quantity, m.unit)} {m.provisional && "· provisoire"}
      {m.plans.map(p => <a key={p.href} className="mt-1 block underline" href={p.href} target="_blank" rel="noreferrer">
        {p.name} · {p.index ? "indice " + p.index : "indice inconnu"} · {amount(p.quantity, p.unit)}
      </a>)}
      {m.vertical != null && <p>Dont liaisons verticales · {amount(m.vertical, m.unit)}</p>}
    </div>)}
    {need.lines.map((line, i) => {
      const cost = line.cost;
      const name = [numbers[line.id], ...line.path, line.title].filter(Boolean).join(" › ");
      return <div key={line.id} className="mt-2 border-t border-border pt-2">
        {focus ? <Button type="button" variant="link" className="whitespace-normal text-left underline" onClick={() => focus(line.id)}>{name}</Button> : name}
        {" · "}{amount(line.quantity, line.unit)}
        {line.kit && <span> · {formatDecimalInput(line.kit.quantity)} kits × {amount(line.coefficient, line.unit)}</span>}
        <p>{PRICE_STATES[reviews[i].state]} · {reviews[i].reasons.join(" · ")}</p>
        <p>{cost.origin} · {cost.supplier ?? "Fournisseur inconnu"} · {cost.cents == null ? "Sans prix" : formatCurrency(cost.cents, currency) + " HT / " + line.unit}
          {" · "}{frenchDateOnly(cost.date) ?? "Date inconnue"}</p>
        {cost.from && <p>Validité du {frenchDateOnly(cost.from)} au {frenchDateOnly(cost.until) ?? "—"}</p>}
        {cost.reference && <p>Référence validée pour {amount(cost.reference.quantity, cost.reference.unit)}</p>}
        {cost.tariff?.min_quantity != null && <p>Minimum de {amount(cost.tariff.min_quantity, cost.tariff.unit ?? "")}</p>}
      </div>;
    })}
    {!need.lines.length && <p className="mt-1">Sans ligne de devis · aucun coût d’achat</p>}
  </Disclosure>;
}

export function SupplyNeeds({ groups, reviewLines, needs, currency, today, work, change, ...links }: Props) {
  const [fromStudy, setFromStudy] = useState(Boolean(reviewLines?.length));
  const requested = new Set(reviewLines);
  const [lot, setLot] = useState("*");
  const [state, setState] = useState("");
  const [adding, setAdding] = useState(false);
  const [manual, setManual] = useState({ title: "", unit: "", amount: "" });
  const kits = new Map(groups.filter(g => lot === "*" || g.lot === lot)
    .flatMap(g => g.lines.flatMap(l => l.kit && (!fromStudy || requested.has(l.id)) ? [[l.kit.id, l.kit] as const] : [])));
  const rows = needs.map(need => {
    const choice = decision(need, work.choices);
    const quantity = quantityOf(choice.amount);
    const review = needReviews(need, quantity, { currency, today });
    return { need, choice, quantity, ...review };
  });
  const visible = rows.filter(r => (!fromStudy || r.need.lines.some(line => requested.has(line.id))) && (lot === "*" || r.need.lot === lot) &&
    (!state || r.state === state || r.reviews.some(review => review.state === state)));
  const shown = new Set(visible);
  const hidden = rows.filter(r => r.choice.selected && !shown.has(r));
  function selectAll(selected: boolean) {
    const choices = { ...work.choices };
    for (const { need, choice } of visible) choices[need.key] = { ...choice, selected };
    change({ choices });
  }
  const manualQuantity = quantityOf(manual.amount);
  const title = manual.title.trim(), unit = manual.unit.trim();
  return <div className="space-y-4">
    {reviewLines && <div className="space-y-1 rounded-control bg-surface-subtle p-2 text-sm">
      <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={fromStudy}
        onChange={e => setFromStudy(e.target.checked)} />Besoins liés à la revue · {requested.size} ligne(s) d’origine</label>
      <p>Les besoins regroupés peuvent inclure d’autres lignes. Vérifiez les sources et les quantités avant la sélection.</p>
      {fromStudy && <p>{new Set(visible.flatMap(r => r.need.lines.filter(l => requested.has(l.id)).map(l => l.id))).size} ligne(s) retrouvée(s) dans les besoins visibles.</p>}
    </div>}
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-xs">Lot<NativeSelect value={lot} className="max-w-60" onChange={e => setLot(e.target.value)}>
        <option value="*">Tous les lots</option>
        {[...new Set(needs.map(n => n.lot))].map(l => <option key={l} value={l}>{l || "Sans lot"}</option>)}
      </NativeSelect></label>
      <label className="text-xs">Prix d’achat<NativeSelect value={state} onChange={e => setState(e.target.value)}>
        <option value="">Tous les prix</option>
        {Object.entries(PRICE_STATES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
      </NativeSelect></label>
      <Button type="button" variant="outline" onClick={() => selectAll(true)}>{state || fromStudy ? "Inclure les résultats" : lot === "*" ? "Tout inclure" : "Inclure tout le lot"}</Button>
      <Button type="button" variant="ghost" onClick={() => selectAll(false)}>{state || fromStudy ? "Décocher les résultats" : lot === "*" ? "Tout décocher" : "Décocher le lot"}</Button>
      <Button type="button" className="ml-auto" variant="outline" aria-expanded={adding}
        onClick={() => setAdding(!adding)}>{adding ? "Fermer l’ajout" : "Ajouter hors catalogue"}</Button>
    </div>
    {!!hidden.length && <div className="rounded-control border border-warning p-4" role="status">
      <strong>Hors filtre · {hidden.length} sélection(s) dans la demande</strong>
      <Button type="button" variant="ghost" onClick={() => { setFromStudy(false); setLot("*"); setState(""); }}>Revoir tous les besoins</Button>
      {hidden.map(({ need, choice }) => <label key={need.key} className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked onChange={() => change({ choices: { ...work.choices, [need.key]: { ...choice, selected: false } } })} />
        {need.title} · {choice.amount} {need.unit} · {need.lot}
      </label>)}
    </div>}
    {adding && <div className="flex flex-wrap items-end gap-2 rounded-control border border-border p-4">
      <label className="grow text-xs">Article hors catalogue<Input maxLength={240} value={manual.title} onChange={e => setManual({ ...manual, title: e.target.value })} /></label>
      <label className="w-24 text-xs">Unité<Input maxLength={16} value={manual.unit} onChange={e => setManual({ ...manual, unit: e.target.value })} /></label>
      <label className="w-28 text-xs">Quantité<Input inputMode="decimal" value={manual.amount} onChange={e => setManual({ ...manual, amount: e.target.value })} /></label>
      <Button type="button" variant="outline" disabled={!title || !unit || !manualQuantity} onClick={() => {
        if (!manualQuantity) return;
        change({ manual: [...work.manual, { key: crypto.randomUUID(), title, unit, quantity: manualQuantity, lot: lot === "*" ? "" : lot }] });
        setManual({ title: "", unit: "", amount: "" });
        setState("");
        setFromStudy(false);
        setAdding(false);
      }}>Ajouter l’article</Button>
    </div>}
    {[...kits.values()].map(kit => {
      const whole = work.whole.includes(kit.id);
      const issues = groups.flatMap(g => g.lines.filter(l => l.kit?.id === kit.id).flatMap(line => {
        const { state } = needReviews({ lines: [line], kind: "Composant", unit: line.unit }, line.quantity, { currency, today });
        return state === "current" ? [] : [line.title + " · " + PRICE_STATES[state]];
      }));
      return <div key={kit.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-subtle p-4">
        <div><strong>{kit.title} · {formatDecimalInput(kit.quantity)} kits</strong>
          {!!issues.length && <p className="text-xs">Kit à compléter ou à vérifier · {issues.join(", ")}</p>}</div>
        <NativeSelect wrapperClassName="w-auto" aria-label={"Consulter " + kit.title} value={whole ? "kit" : "detail"}
          onChange={() => change({ whole: whole ? work.whole.filter(id => id !== kit.id) : [...work.whole, kit.id] })}>
          <option value="detail">Composants détaillés</option><option value="kit">Kit complet</option>
        </NativeSelect>
      </div>;
    })}
    <div className="divide-y divide-border rounded-control border border-border">
      {!visible.length && <p className="p-4">Aucune fourniture dans cette sélection.</p>}
      {visible.map(({ need, choice, quantity, reviews, state }) => {
        const patch = (value: Partial<typeof choice>) => change({ choices: { ...work.choices, [need.key]: { ...choice, ...value } } });
        const delta = need.measured != null && need.estimate != null ? need.measured - need.estimate : null;
        const reasons = [...new Set(reviews.flatMap(r => r.reasons))];
        return <article aria-label={need.title} key={need.key} className="grid gap-4 p-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_9rem]">
          <div className="min-w-0 break-words">
            <label className="flex items-start gap-2 font-semibold"><input className="mt-1" type="checkbox" checked={choice.selected}
              aria-label={"Inclure " + need.title} onChange={e => patch({ selected: e.target.checked })} />{need.title || "Sans désignation"}</label>
            <p className="text-xs text-muted-foreground">{need.kind} · {need.lot || "Sans lot"}</p>
            <p className="mt-1 tabular-nums">Métré {amount(need.measured, need.unit)} · Devis {amount(need.estimate, need.unit)}</p>
            {delta != null && delta !== 0 && <p className="font-medium">Écart {signed.format(delta)} {need.unit}</p>}
            {need.issue && <p className="font-medium text-warning">{need.issue} · saisir la quantité retenue</p>}
            <Sources need={need} reviews={reviews} currency={currency} {...links} />
          </div>
          <div className="space-y-1">
            <Badge variant={state === "current" ? "success" : state === "missing" ? "danger" : "warning"}>{PRICE_STATES[state]}</Badge>
            <p className="text-xs">{reasons.join(" · ") || "Aucun coût d’achat"}</p>
            {need.lines.map(({ id, cost, title, unit }) => <p key={id} className="text-xs">
              {need.lines.length > 1 && title + " · "}{cost.cents != null && formatCurrency(cost.cents, currency) + " HT / " + unit + " · "}
              {cost.supplier || cost.origin}</p>)}
          </div>
          <div>
            <label className="text-xs">À consulter ({need.unit || "unité absente"})
              <Input aria-label={"Quantité à consulter pour " + need.title} value={choice.amount} inputMode="decimal"
                onChange={e => patch({ amount: e.target.value, selected: true })} /></label>
            {choice.selected && (!quantity || !need.unit || !need.title.trim()) &&
              <p className="text-xs text-danger">{!need.unit || !need.title.trim() ? "Compléter le poste source" : "Quantité positive, 3 décimales maximum"}</p>}
            {quantity && need.proposed != null && quantity !== need.proposed &&
              <p className="text-xs">Ajustement {signed.format(quantity - need.proposed)} {need.unit}</p>}
          </div>
        </article>;
      })}
    </div>
  </div>;
}
