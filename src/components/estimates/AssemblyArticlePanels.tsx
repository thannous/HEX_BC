import { useState } from "react";
import { ArrowRight, Layers, SlidersHorizontal } from "lucide-react";
import type { ProductRecord } from "@/components/products/ProductFormModal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import type { ProductPackagings } from "@/lib/catalogue/packagings";
import { describePackaging } from "@/lib/catalogue/packaging-display";
import { plural } from "@/lib/text/plural";
import type { EstimateAssemblyLaborRole, EstimateAssemblySupplyType } from "@/lib/estimates/assemblies-client";
import { readArticleLayingValues } from "@/lib/estimates/assembly-article-link";
import { PRECISE_FORMAT, QUANTITY_FORMAT } from "@/lib/format/fr";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { formatAssemblyAmount } from "./AssemblyComposition";
import { assemblyCostPreview, formatHours, type AssemblyCostPreview } from "./assembly-cost-preview";
import {
  formatDraftCost, formatHourlyRate, readFiniteNumber, readLineQuantity, selectedLayingValues, toCountedLine,
  toLinkedArticle, type AssemblyDraftItem, type LayingField,
} from "./assembly-editor-draft";
import style from "./assembly-composition.module.css";

type Line = {
  item: AssemblyDraftItem;
  cost: AssemblyCostPreview["lines"][number];
  unit: string;
};

const quantity = (item: AssemblyDraftItem, multiplier = 1) =>
  [QUANTITY_FORMAT.format(readLineQuantity(item) * multiplier), item.unit].join(" ").trim();
const partial = ({ missingPrice, missingHours, missingRate }: Line["cost"]) => missingPrice || missingHours || missingRate;
const price = ({ item, cost }: Line) => cost.missingPrice ? "Sans prix" : formatDraftCost(toCountedLine(item).unit_cost_ht_cents);
const factor = (value: string) => PRECISE_FORMAT.format(readFiniteNumber(value, 1));

function Fact({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-1 font-semibold wrap-anywhere">{value || "Non renseigné"}</dd>
  </div>;
}

function Notice({ cost }: Pick<Line, "cost">) {
  if (!partial(cost)) return null;
  return <Alert variant="warning" className="py-2">
    {cost.missingPrice && "Prix de référence manquant. "}
    {cost.missingHours && "Temps de pose à renseigner. "}
    {cost.missingRate && "Taux horaire manquant. "}
    Seuls les montants connus sont comptés.
  </Alert>;
}

export function ArticleFacts(props: Line & {
  product?: ProductRecord;
  packaging?: ProductPackagings | null;
  supplyTypes: EstimateAssemblySupplyType[];
}) {
  const { item, product, cost, packaging, unit, supplyTypes } = props;
  const pack = packaging?.items.find(entry => entry.is_usual) ?? packaging?.items[0];
  const family = supplyTypes.find(entry => entry.id === product?.supply_type_id);
  const known = cost.cents > 0 && Number.isSafeInteger(cost.cents);
  return <div className="grid gap-4 tabular-nums">
    <div className={cn(style.articleDrawing, "relative flex items-center justify-center rounded-card border border-border")}>
      <AssemblyIllustration title={item.title.trim() || product?.designation || ""} type={item.costType} className="h-full w-full" />
      {product?.dimensions && <span className="absolute right-2 bottom-2 max-w-full rounded-tag border border-border bg-surface px-2 py-1 font-mono text-xs wrap-anywhere text-primary">{product.dimensions}</span>}
    </div>
    <dl className="grid grid-cols-2 gap-4">
      <Fact label="Famille" value={family?.name ?? (product ? "Non classée" : cost.family?.name ?? "")} />
      <Fact label="Matière" value={[product?.material, product?.grade].filter(Boolean).join(" ")} />
      <Fact label={pack?.is_usual ? "Conditionnement usuel" : "Conditionnement"}
        value={pack ? describePackaging(pack, pack.unit) : packaging ? "Non renseigné" : "—"} />
      <Fact label="Prix unitaire HT" value={cost.missingPrice ? "Sans prix" : [price(props), displayUnit(item.unit)].filter(Boolean).join(" / ")} />
      {product?.product_type && <Fact label="Type" value={product.product_type} />}
      {product?.standard && <Fact label="Norme" value={product.standard} />}
    </dl>
    <div className="grid gap-2 border-t border-border pt-4">
      <h4 className="flex items-center gap-2 font-semibold"><Layers aria-hidden="true" className="size-4" />Dans ce kit
        <span className="ml-auto text-xs font-normal text-muted-foreground">pour 1 {displayUnit(unit)}</span>
      </h4>
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-2 text-right wrap-anywhere [&_dd]:font-medium [&_dt]:text-left [&_dt]:text-muted-foreground">
        <dt>Quantité</dt><dd>{quantity(item)}</dd>
        <dt>Temps de pose</dt><dd>{cost.missingHours ? "À renseigner" : formatHours(cost.adjusted)}{cost.role && " · " + cost.role.name}</dd>
        <dt>Coefficients</dt><dd>K FO {PRECISE_FORMAT.format(cost.kFo)} · K MO {factor(item.kMo)}</dd>
      </dl>
    </div>
    <Notice cost={cost} />
    <div className="grid gap-2 border-t border-border pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
        Coût direct HT <strong className="text-xl">{formatAssemblyAmount(cost.cents, partial(cost))}</strong>
      </div>
      {known && <div aria-hidden="true" className="flex h-1.5 gap-1 overflow-hidden rounded-full">
        <span style={{ flexGrow: cost.fo }} className="bg-info" />
        <span style={{ flexGrow: cost.mo }} className="bg-warning" />
      </div>}
      <div className="flex flex-wrap justify-between gap-2 text-xs">
        <span className="text-info">Fourniture <b>{cost.missingPrice ? "—" : formatDraftCost(cost.fo)}</b></span>
        <span className="text-warning">Pose <b>{cost.missingHours || cost.missingRate ? "—" : formatDraftCost(cost.mo)}</b></span>
      </div>
    </div>
  </div>;
}

export function ArticleCost(props: Line & { total: number }) {
  const { item, unit, cost, total } = props;
  const [length, setLength] = useState(10);
  const proportion = cost.cents > 0 && Number.isSafeInteger(cost.cents) ? cost.fo / cost.cents : null;
  return <div className="grid gap-6 tabular-nums">
    <Notice cost={cost} />
    <div className="flex flex-wrap items-center gap-4">
      {proportion !== null && <svg className="size-24 -rotate-90" viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="42" strokeWidth="10" stroke="var(--warning)" fill="none" />
        <circle cx="50" cy="50" r="42" strokeWidth="10" pathLength="100" strokeDasharray={100 * proportion + " 100"}
          stroke="var(--info)" fill="none" />
      </svg>}
      <div>
        <div className={style.eyebrow}>Coût de la ligne HT</div>
        <div className={style.total}>{formatAssemblyAmount(cost.cents, partial(cost))}</div>
        {total > 0 && Number.isSafeInteger(total) && <div className="text-xs text-muted-foreground">
          {Math.round(cost.cents / total * 100)} % du coût connu du kit
        </div>}
      </div>
    </div>
    <section className="grid gap-1 border-t border-border pt-4">
      <h4 className="flex justify-between font-semibold text-info">Fourniture <span>{cost.missingPrice ? "—" : formatDraftCost(cost.fo)}</span></h4>
      <p>{quantity(item)} pour 1 {displayUnit(unit)} · K FO {PRECISE_FORMAT.format(cost.kFo)}</p>
      {!cost.missingPrice && <p className="font-mono text-xs text-primary">{QUANTITY_FORMAT.format(readLineQuantity(item))} × {price(props)} × {PRECISE_FORMAT.format(cost.kFo)}</p>}
    </section>
    <section className="grid gap-1 border-t border-border pt-4">
      <h4 className="flex justify-between font-semibold text-warning">Main-d’œuvre <span>{cost.missingRate || cost.missingHours ? "—" : formatDraftCost(cost.mo)}</span></h4>
      <p>{cost.role?.name || "Métier non renseigné"} · K MO {factor(item.kMo)}</p>
      {cost.role && !cost.missingHours && <p className="font-mono text-xs text-primary">{formatHours(cost.hours)} × {factor(item.kMo)} × {formatHourlyRate(cost.role.hourly_rate_cents)}</p>}
    </section>
    <section className="grid gap-4 rounded-card border border-border bg-surface-subtle p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold">Simulation</h4>
        <div role="group" aria-label="Quantité de kits" className="flex flex-wrap gap-1">
          {[1, 10, 100].map(n => <Button key={n} size="xs" variant={n === length ? "outline" : "ghost"}
            aria-pressed={n === length} onClick={() => setLength(n)}>{n} {unit === "kit" && n > 1 ? "kits" : unit}</Button>)}
        </div>
      </div>
      <dl className="flex flex-wrap justify-between gap-2" aria-live="polite">
        <Fact label="Quantité" value={quantity(item, length)} />
        <Fact label="Pose" value={cost.missingHours ? "—" : formatHours(cost.adjusted * length)} />
        <Fact label="Coût HT de la ligne" value={formatAssemblyAmount(cost.cents * length, partial(cost))} />
      </dl>
      <p className="text-xs text-muted-foreground">Projection du coût arrondi de la ligne, sans modifier le kit.</p>
    </section>
  </div>;
}

export function ArticleComparison({ product, item, cost, laborRoles, supplyTypes, update, undo, excluded, setExcluded }: Line & {
  excluded: Partial<Record<LayingField, boolean>>;
  setExcluded: (fields: Partial<Record<LayingField, boolean>>) => void;
  product: ProductRecord;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  update: (patch: Partial<AssemblyDraftItem>) => void;
  undo?: () => void;
}) {
  const defaults = readArticleLayingValues(product);
  const linked = toLinkedArticle(product);
  const mismatch = item.unit.trim() !== (product.unit ?? "").trim();
  const role = laborRoles.find(entry => entry.id === defaults.labor_role_id);
  const differentPrice = linked.has_reference_price === cost.missingPrice ||
    linked.unit_price_cents !== toCountedLine(item).unit_cost_ht_cents;
  const rows = [
    ["Unité", product.unit, item.unit, mismatch, null],
    ["Prix HT", linked.has_reference_price ? formatDraftCost(linked.unit_price_cents) : "Sans prix",
      cost.missingPrice ? "Sans prix" : formatDraftCost(toCountedLine(item).unit_cost_ht_cents), differentPrice, null],
    ["Métier", role?.name ?? (defaults.labor_role_id ? "Indisponible" : null), cost.role?.name,
      !!defaults.labor_role_id && defaults.labor_role_id !== item.laborRoleId, role ? "labor_role_id" : null],
    ["Pose", defaults.labor_hours_per_unit === null ? null : PRECISE_FORMAT.format(defaults.labor_hours_per_unit) + " h / " + (product.unit || "unité"),
      item.laborHoursPerUnit === null ? formatHours(cost.hours) + " au total" :
        PRECISE_FORMAT.format(item.laborHoursPerUnit) + " h / " + (item.unit || "unité"),
      defaults.labor_hours_per_unit !== null && defaults.labor_hours_per_unit !== item.laborHoursPerUnit, "labor_hours_per_unit"],
    ["K FO", defaults.default_k_fo === null ? null : PRECISE_FORMAT.format(defaults.default_k_fo),
      PRECISE_FORMAT.format(cost.kFo), defaults.default_k_fo !== null && (cost.automatic || defaults.default_k_fo !== cost.kFo), "default_k_fo"],
    ["K MO", defaults.default_k_mo === null ? null : PRECISE_FORMAT.format(defaults.default_k_mo),
      factor(item.kMo), defaults.default_k_mo !== null && defaults.default_k_mo !== readFiniteNumber(item.kMo, 1), "default_k_mo"],
  ] as const;
  const count = rows.filter(row => row[3]).length;
  const choices = rows.flatMap(([, , , different, field]) => !mismatch && different && field ? [field] : []);
  const selected = new Set(choices.filter(field => !excluded[field]));
  const patch = selectedLayingValues(item, defaults, laborRoles, selected);
  const projected = assemblyCostPreview([{ ...item, ...patch }], laborRoles, supplyTypes).lines[0];
  const canApply = selected.size > 0;
  const delta = cost.cents - projected.cents;
  return <div className="grid gap-4 tabular-nums">
    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
      <h4>Catalogue et kit · {quantity(item)}</h4><span className="text-info">{plural(count, "écart")}</span>
    </div>
    <div className="overflow-hidden rounded-card border border-border">
      <table className="w-full table-fixed text-right text-sm wrap-anywhere [&_td]:p-2 [&_th]:p-2">
        <thead className="bg-surface-subtle text-xs text-muted-foreground">
          <tr><th className="text-left">Réglage</th><th>Catalogue</th><th>Ce kit</th></tr>
        </thead>
        <tbody>
          {rows.map(([name, model, line, different, field]) => (
            <tr key={name} className={cn("border-t border-border", different && "bg-info-subtle text-info")}>
              <th scope="row" className="text-left font-medium">
                {field && choices.includes(field) ? <label className="flex items-center gap-2">
                  <input type="checkbox" aria-label={`Reprendre ${name}`} checked={selected.has(field)}
                    onChange={event => setExcluded({ ...excluded, [field]: !event.target.checked })} />
                  {name}
                </label> : name}
              </th>
              <td>{model || "—"}</td>
              <td className="font-semibold">{different && <ArrowRight className="mr-1 inline size-3" aria-label="Écart" />}{line || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {mismatch && <Alert variant="warning">Les unités diffèrent. Vérifiez la quantité et l’unité de la ligne avant de reprendre les réglages.</Alert>}
    {differentPrice && <Alert variant="warning">Le prix du catalogue a changé. Les montants affichés utilisent le prix de la ligne.</Alert>}
    {defaults.labor_role_id && !role && <p className="text-warning">Métier indisponible. Le kit garde son métier actuel.</p>}
    {cost.automatic && <p className="text-xs text-muted-foreground">K FO automatique dans l’ouvrage et le devis. Reprendre celui de l’article le fixe sur la ligne.</p>}
    <Notice cost={cost} />
    <dl className="flex flex-wrap justify-between gap-2">
      {canApply && <Fact label="Après reprise" value={formatAssemblyAmount(projected.cents, partial(projected))} />}
      <Fact label="Coût actuel HT" value={formatAssemblyAmount(cost.cents, partial(cost))} />
      {canApply && !partial(cost) && !partial(projected) && <Fact label="Écart du kit" value={(delta > 0 ? "+" : "") + formatDraftCost(delta)} />}
    </dl>
    <p className="text-xs text-muted-foreground">
      {choices.length > 0
        ? "Seuls les réglages cochés seront repris dans ce kit. Le prix et la quantité restent inchangés."
        : "Les réglages absents du catalogue sont indiqués par un tiret et ne comptent pas comme des écarts."}
    </p>
    {choices.length > 0 && <Button variant="outline" disabled={!canApply} className="h-auto min-h-10 whitespace-normal"
      onClick={() => update(patch)}>
      <SlidersHorizontal aria-hidden="true" /> Reprendre les réglages du catalogue
    </Button>}
    {undo && <Button variant="outline" onClick={undo}>Annuler la reprise</Button>}
  </div>;
}
