"use client";

import { ProductEditLink } from "@/components/products/ProductEditLink";

import { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { takeoffMayBeEnabled, useTakeoffEnabled } from "@/hooks/useTakeoffEnabled";
import { useUserContext } from "@/lib/auth/user-context";
import { affaireSectionHref, affaireShowsTakeoff } from "@/lib/affaires/sections";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { frenchDateOnly } from "@/lib/date-only";
import {
  decision, matchesSupplySelection, quantityOf, type SupplySelection, type Workspace,
} from "@/lib/estimates/consultation/drafts";
import { needReviews, type Need, type Supply } from "@/lib/estimates/consultation/needs";
import { PRICE_STATES } from "@/lib/estimates/consultation/prices";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";

export const emptyArticle = { title: "", unit: "", amount: "", lot: "*" };
export function hasArticleInput(article: typeof emptyArticle) {
  return !!(article.title.trim() || article.unit.trim() || article.amount.trim());
}

type Props = {
  manual: typeof emptyArticle;
  setManual: (article: typeof emptyArticle) => void;
  inline?: boolean; projectId?: string; note?: string;
  reviewLines?: string[];
  groups: Supply[]; needs: Need[]; currency: SupportedEstimateCurrency; today: string;
  work: Workspace; change: (patch: Partial<Workspace>) => void;
  focus?: (id: string) => void; numbers: Readonly<Record<string, string>>;
};
const amount = (quantity: number | null, unit: string) => quantity == null ? "-" : formatDecimalInput(quantity) + " " + displayUnit(unit);
const signed = new Intl.NumberFormat("fr-FR", { signDisplay: "always", maximumFractionDigits: 6 });

function Sources({ need, reviews, currency, focus, numbers }: Pick<Props, "currency" | "focus" | "numbers"> & {
  need: Need; reviews: ReturnType<typeof needReviews>["reviews"];
}) {
  return <Disclosure className="mt-1 text-xs text-foreground-secondary" label="Sources et conditions d'achat">
    {need.measures.map(m => <div key={m.id} className="mt-2">
      <a href={m.href} target="_blank" rel="noreferrer" className="underline">{[...m.path, m.title].join(" › ")}</a>
      {" - "}{amount(m.quantity, m.unit)} {m.provisional && "- provisoire"}
      {m.plans.map(p => <a key={p.href} className="mt-1 block underline" href={p.href} target="_blank" rel="noreferrer">
        {p.name} - {p.index ? "indice " + p.index : "indice inconnu"} - {amount(p.quantity, p.unit)}
      </a>)}
      {m.vertical != null && <p>Dont liaisons verticales - {amount(m.vertical, m.unit)}</p>}
    </div>)}
    {need.lines.map((line, i) => {
      const cost = line.cost;
      const name = [numbers[line.id], ...line.path, line.title].filter(Boolean).join(" › ");
      return <div key={line.id} className="mt-2 border-t border-border pt-2">
        {focus ? <Button type="button" variant="link" className="whitespace-normal text-left underline" onClick={() => focus(line.id)}>{name}</Button> : name}
        {" - "}{amount(line.quantity, line.unit)}
        {line.kit && <span> - {formatDecimalInput(line.kit.quantity)} kits × {amount(line.coefficient, line.unit)}</span>}
        <p>{PRICE_STATES[reviews[i].state]} - {reviews[i].reasons.join(" - ")}</p>
        <p>{cost.origin} - {cost.supplier ?? "Fournisseur inconnu"} - {cost.cents == null ? "Sans prix" : formatCurrency(cost.cents, currency) + " HT / " + displayUnit(line.unit)}
          {" - "}{frenchDateOnly(cost.date) ?? "Date inconnue"}</p>
        {cost.from && <p>Validité du {frenchDateOnly(cost.from)} au {frenchDateOnly(cost.until) ?? "-"}</p>}
        {cost.reference && <p>Référence validée pour {amount(cost.reference.quantity, cost.reference.unit)}</p>}
        {cost.tariff?.min_quantity != null && <p>Minimum de {amount(cost.tariff.min_quantity, cost.tariff.unit ?? "")}</p>}
      </div>;
    })}
    {!need.lines.length && <p className="mt-1">Sans ligne de devis - aucun coût d&apos;achat</p>}
  </Disclosure>;
}

const selectionOptions = [
  { value: "missing", label: "Sans prix" },
  { value: "review", label: "Sans prix ou à revoir" },
  { value: "all", label: "Toutes les fournitures" },
] as const;

function SelectionMenu({ visible, scoped, select }: {
  visible: Array<{ state: Need["state"]; choice: { selected: boolean } }>;
  scoped: boolean;
  select: (mode: SupplySelection) => void;
}) {
  // Two rules can match exactly the same rows. Keep the user's label while it still fits.
  const [preferred, setPreferred] = useState<SupplySelection>("review");
  const options = selectionOptions.map(({ value, label }) => {
    let count = 0, matches = true;
    for (const row of visible) {
      const include = matchesSupplySelection(value, row.state);
      if (include) count++;
      if (include !== row.choice.selected) matches = false;
    }
    return { value, label, count, matches };
  });
  const active = options.find(o => o.matches && o.value === preferred) ?? options.find(o => o.matches && o.count);
  const someChecked = visible.some(row => row.choice.selected);
  return <label className="min-w-0 text-xs font-medium">
    {scoped ? "Sélection dans les résultats" : "Fournitures à consulter"}
    <NativeSelect value={visible.length ? active?.value ?? "" : ""} disabled={!visible.length}
      onChange={event => {
        const option = options.find(o => o.value === event.target.value);
        if (!option) return;
        setPreferred(option.value);
        select(option.value);
      }}>
      <option value="" disabled>{!visible.length ? "Aucun résultat" : someChecked ? "Sélection personnalisée" : "Aucun article coché"}</option>
      {options.map(option =>
        <option key={option.value} value={option.value}>{option.label} ({option.count})</option>)}
    </NativeSelect>
  </label>;
}

function searchable(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr").replace(/\s+/gu, "");
}

function QuantitySources({ projectId }: { projectId: string }) {
  const { profile } = useUserContext();
  const showTakeoff = affaireShowsTakeoff({
    takeoffEnabled: takeoffMayBeEnabled(useTakeoffEnabled()),
    readOnlyReview: profile?.tenant_role === "director",
    active: "purchasing",
  });
  return <p className="border-t border-border pt-4 text-sm text-muted-foreground">
    Pour reprendre des quantités, complétez le <NavigationLink className="text-primary underline" href={affaireSectionHref(projectId, "estimate")}>chiffrage</NavigationLink>
    {showTakeoff && <> ou les <NavigationLink className="text-primary underline" href={affaireSectionHref(projectId, "takeoff")}>métrés</NavigationLink></>} de l&apos;affaire.
  </p>;
}

export function SupplyNeeds({ groups, reviewLines, needs, currency, today, work, change, inline, projectId, note, manual, setManual, ...links }: Props) {
  const [fromStudy, setFromStudy] = useState(Boolean(reviewLines?.length));
  const requested = new Set(reviewLines);
  const { lot } = manual;
  const setLot = (value: string) => setManual({ ...manual, lot: value });
  const [state, setState] = useState("");
  const [adding, setAdding] = useState(hasArticleInput(manual));
  const [search, setSearch] = useState("");
  const query = searchable(search);
  // What the search reads of each need, normalised once per list rather than at each render.
  const haystacks = useMemo(() => needs.map(need =>
    [need.title, need.lot, need.details, need.catalogue?.reference, ...need.lines.flatMap(l => [l.title, l.code, l.kit?.title, l.cost.supplier])]
      .flatMap(value => value ? [searchable(value)] : [])), [needs]);
  const empty = inline && needs.length === 0;
  const manualOnly = inline && groups.length === 0;
  const filtered = state || fromStudy || query;
  function clearFilters() {
    setFromStudy(false);
    setLot("*");
    setState("");
    setSearch("");
  }
  const rows = needs.map(need => {
    const choice = decision(need, work.choices);
    const quantity = quantityOf(choice.amount);
    const review = needReviews(need, quantity, { currency, today });
    return { need, choice, quantity, ...review };
  });
  const visible = rows.filter((r, i) => (!fromStudy || r.need.lines.some(line => requested.has(line.id))) && (lot === "*" || r.need.lot === lot) &&
    (!state || r.state === state || r.reviews.some(review => review.state === state)) &&
    (!query || haystacks[i].some(value => value.includes(query))));
  const kitSources = inline ? visible.map(row => row.need) : groups.filter(g => lot === "*" || g.lot === lot);
  const kits = new Map(kitSources.flatMap(g =>
    g.lines.flatMap(l => l.kit && (!fromStudy || requested.has(l.id)) ? [[l.kit.id, l.kit] as const] : [])));
  const shown = new Set(visible);
  const hidden = rows.filter(r => r.choice.selected && !shown.has(r));
  function selectSupplies(mode: SupplySelection | "none", articles = visible) {
    const choices = { ...work.choices };
    for (const { need, choice, state } of articles) {
      const selected = mode !== "none" && matchesSupplySelection(mode, state);
      choices[need.key] = { ...choice, selected };
    }
    change({ choices });
  }
  const manualQuantity = quantityOf(manual.amount);
  const title = manual.title.trim(), unit = manual.unit.trim();
  return <div className="space-y-4">
    {reviewLines && <div className="space-y-1 rounded-control bg-surface-subtle p-2 text-sm">
      <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={fromStudy}
        onChange={e => setFromStudy(e.target.checked)} />Besoins liés à la revue - {plural(requested.size, "ligne")} d&apos;origine</label>
      <p>Un besoin regroupé peut couvrir d&apos;autres lignes : vérifiez sa quantité.</p>
      {fromStudy && <p>{plural(new Set(visible.flatMap(r => r.need.lines.filter(l => requested.has(l.id)).map(l => l.id))).size, "ligne retrouvée", "lignes retrouvées")} dans les besoins visibles.</p>}
    </div>}
    {inline && !empty && <div className="space-y-1">
      <h2 className="text-lg font-semibold">Pour quels articles souhaitez-vous un prix ?</h2>
      <p className="text-sm text-muted-foreground">{manualOnly
        ? "Les articles ajoutés sont cochés."
        : "« À revoir » : prix expirés ou à vérifier."}</p>
      {!manualOnly && <p className="text-xs text-muted-foreground">{note || "Quantité du métré, sinon celle du devis."}</p>}
    </div>}
    {!empty && <div className="flex flex-wrap items-end gap-2">
      {!manualOnly && <SelectionMenu visible={visible} scoped={!!filtered || lot !== "*"} select={selectSupplies} />}
      {inline && <label className="relative min-w-0 flex-1 basis-48">
        <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" aria-label="Rechercher un article" placeholder={manualOnly ? "Rechercher un article" : "Article, kit ou fournisseur…"}
          value={search} className="pl-8" onChange={e => setSearch(e.target.value)} />
      </label>}
      {!manualOnly && <>
        <label className="text-xs">Lot<NativeSelect value={lot} className="max-w-60" onChange={e => setLot(e.target.value)}>
          <option value="*">Tous les lots</option>
          {[...new Set(needs.map(n => n.lot))].map(l => <option key={l} value={l}>{l || "Sans lot"}</option>)}
        </NativeSelect></label>
        <label className="text-xs">{inline ? "Filtrer par prix" : "Prix d'achat"}<NativeSelect value={state} onChange={e => setState(e.target.value)}>
          <option value="">Tous les prix</option>
          {Object.entries(PRICE_STATES).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </NativeSelect></label>
      </>}
      {(!inline || visible.length > 1) && <>
        {manualOnly && <Button type="button" variant="outline" onClick={() => selectSupplies("all")}>{filtered ? "Inclure les résultats" : "Tout inclure"}</Button>}
        <Button type="button" variant="ghost" onClick={() => selectSupplies("none")}>{filtered ? "Décocher les résultats" : lot === "*" ? "Tout décocher" : "Décocher le lot"}</Button>
      </>}
      <Button type="button" className="ml-auto" variant="outline" aria-expanded={adding} leftIcon={!adding && <Plus aria-hidden="true" />}
        onClick={() => setAdding(!adding)}>{adding ? "Fermer l'ajout" : hasArticleInput(manual) ? "Reprendre la saisie" : "Ajouter hors catalogue"}</Button>
    </div>}
    {!!hidden.length && <div className="rounded-control border border-warning p-4" role="status">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <strong>Hors filtre - {plural(hidden.length, "sélection")} dans la demande</strong>
        <Button type="button" variant="ghost" onClick={clearFilters}>Revoir tous les besoins</Button>
        {inline && hidden.length > 1 &&
          <Button type="button" variant="outline" onClick={() => selectSupplies("none", hidden)}>Décocher les articles masqués</Button>}
      </div>
      <Disclosure label="Articles sélectionnés hors filtre" folds={!!inline && hidden.length > 3} contentClassName="max-h-52 overflow-y-auto">
        {hidden.map(({ need, choice }) => <label key={need.key} className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked onChange={() => change({ choices: { ...work.choices, [need.key]: { ...choice, selected: false } } })} />
          {need.title} - {choice.amount} {displayUnit(need.unit)}{need.lot && " - " + need.lot}
        </label>)}
      </Disclosure>
    </div>}
    {(empty || adding) && <div className="space-y-4 rounded-card border border-border bg-surface p-4">
      {empty && <div className="space-y-1">
        <h2 className="text-lg font-semibold">Ajoutez votre premier article</h2>
        <p className="text-sm text-muted-foreground">Aucune fourniture sans prix dans ce devis.</p>
      </div>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 grow basis-64 text-sm">{inline ? "Désignation" : "Article hors catalogue"}
          <Input placeholder="Ex. Vanne à bille DN 20" maxLength={240} value={manual.title} onChange={e => setManual({ ...manual, title: e.target.value })} /></label>
        <label className="w-24 text-sm">Quantité<Input inputMode="decimal" placeholder="Ex. 12" value={manual.amount} onChange={e => setManual({ ...manual, amount: e.target.value })} /></label>
        <label className="w-24 text-sm">Unité<Input maxLength={16} placeholder="u, m, kg" value={manual.unit} onChange={e => setManual({ ...manual, unit: e.target.value })} /></label>
        <Button type="button" variant={inline ? "primary" : "outline"} leftIcon={<Plus aria-hidden="true" />} disabled={!title || !unit || !manualQuantity} onClick={() => {
          if (!manualQuantity) return;
          change({ manual: [...work.manual, { key: crypto.randomUUID(), title, unit, quantity: manualQuantity, lot: lot === "*" ? "" : lot }] });
          setManual({ ...emptyArticle, lot });
          setSearch("");
          setState("");
          setFromStudy(false);
          setAdding(false);
        }}>Ajouter l&apos;article</Button>
      </div>
      {manual.amount && !manualQuantity && <p role="alert" className="text-xs text-danger">Indiquez une quantité positive avec trois décimales maximum.</p>}
      {empty && projectId && <QuantitySources projectId={projectId} />}
    </div>}
    {[...kits.values()].map(kit => {
      const whole = work.whole.includes(kit.id);
      const issues = groups.flatMap(g => g.lines.filter(l => l.kit?.id === kit.id).flatMap(line => {
        const { state } = needReviews({ lines: [line], kind: "Composant", unit: line.unit }, line.quantity, { currency, today });
        return state === "current" ? [] : [line.title + " - " + PRICE_STATES[state]];
      }));
      return <div key={kit.id} className="flex flex-wrap items-center justify-between gap-2 rounded-control bg-surface-subtle p-4">
        <div><strong>{kit.title} - {formatDecimalInput(kit.quantity)} kits</strong>
          {!!issues.length && <p className="text-xs">Kit à compléter ou à vérifier - {issues.join(", ")}</p>}</div>
        <NativeSelect wrapperClassName="w-auto" aria-label={"Consulter " + kit.title} value={whole ? "kit" : "detail"}
          onChange={() => change({ whole: whole ? work.whole.filter(id => id !== kit.id) : [...work.whole, kit.id] })}>
          <option value="detail">Composants détaillés</option><option value="kit">Kit complet</option>
        </NativeSelect>
      </div>;
    })}
    {!empty && <div className="divide-y divide-border rounded-control border border-border bg-surface">
      {!visible.length && <div className="flex flex-wrap items-center gap-2 p-4">
        <p>Aucun article ne correspond aux filtres.</p>
        {!hidden.length && <Button type="button" variant="link" onClick={clearFilters}>Effacer les filtres</Button>}
      </div>}
      {visible.map(({ need, choice, quantity, reviews, state }) => {
        const patch = (value: Partial<typeof choice>) => change({ choices: { ...work.choices, [need.key]: { ...choice, ...value } } });
        const delta = need.measured != null && need.estimate != null ? need.measured - need.estimate : null;
        const reasons = [...new Set(reviews.flatMap(r => r.reasons))];
        return <article aria-label={need.title} key={need.key} className="grid gap-4 p-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_9rem]">
          {inline && need.kind === "Hors catalogue" ? <div className="min-w-0 self-center break-words md:col-span-2">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={choice.selected}
              aria-label={"Inclure " + need.title} onChange={e => patch({ selected: e.target.checked })} />{need.title}</label>
            <p className="text-xs text-muted-foreground">{need.catalogue
              ? <ProductEditLink productId={need.catalogue.id}>{need.catalogue.reference}</ProductEditLink>
              : "Saisie manuelle"}{need.lot && " - " + need.lot}</p>
          </div> : <>
          <div className="min-w-0 break-words">
            <label className="flex items-start gap-2 font-semibold"><input type="checkbox" checked={choice.selected}
              aria-label={"Inclure " + need.title} onChange={e => patch({ selected: e.target.checked })} />{need.title || "Sans désignation"}</label>
            <p className="text-xs text-muted-foreground">{need.kind !== "Kit" && need.lines[0]?.code && <span className="font-mono text-primary">{need.lines[0].code} - </span>}{need.catalogue ? <ProductEditLink productId={need.catalogue.id}>{need.catalogue.reference}</ProductEditLink> : need.kind} - {need.lot || "Sans lot"}</p>
            <p className="mt-1 tabular-nums">Métré {amount(need.measured, need.unit)} - Devis {amount(need.estimate, need.unit)}</p>
            {delta != null && delta !== 0 && <p className="font-medium">Écart {signed.format(delta)} {displayUnit(need.unit)}</p>}
            {need.issue && <p className="font-medium text-warning">{need.issue} - saisir la quantité retenue</p>}
            <Sources need={need} reviews={reviews} currency={currency} {...links} />
          </div>
          <div className="space-y-1">
            <Badge variant={state === "current" ? "success" : state === "missing" ? "danger" : "warning"}>{PRICE_STATES[state]}</Badge>
            <p className="text-xs">{reasons.join(" - ") || "Aucun coût d'achat"}</p>
            {need.lines.map(({ id, cost, title, unit }) => <p key={id} className="text-xs">
              {need.lines.length > 1 && title + " - "}{cost.cents != null && formatCurrency(cost.cents, currency) + " HT / " + displayUnit(unit) + " - "}
              {cost.supplier || cost.origin}</p>)}
          </div>
          </>}
          <div>
            <label className="text-xs">À consulter ({displayUnit(need.unit) || "unité absente"})
              <Input aria-label={"Quantité à consulter pour " + need.title} value={choice.amount} inputMode="decimal"
                onChange={e => patch({ amount: e.target.value, selected: true })} /></label>
            {choice.selected && (!quantity || !need.unit || !need.title.trim()) &&
              <p className="text-xs text-danger">{!need.unit || !need.title.trim() ? "Compléter le poste source" : "Quantité positive, 3 décimales maximum"}</p>}
            {quantity && need.proposed != null && quantity !== need.proposed &&
              <p className="text-xs">Ajustement {signed.format(quantity - need.proposed)} {displayUnit(need.unit)}</p>}
          </div>
        </article>;
      })}
    </div>}
  </div>;
}
