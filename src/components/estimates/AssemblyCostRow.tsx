import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";
import { isArticleToChooseLine, laborHoursForQuantity } from "@/lib/estimates/assembly-article-link";
import type { EstimateAssemblyLaborRole, EstimateAssemblySupplyType } from "@/lib/estimates/assemblies-client";
import { AssemblyCatalogueInput } from "./AssemblyCatalogueSearch";
import { AssemblyCostBar } from "./AssemblyCostBar";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { formatHours, type AssemblyCostPreview } from "./assembly-cost-preview";
import {
  formatDraftCost,
  formatHourlyRate,
  linkToCatalogueItem,
  metadataRecord,
  readLineQuantity,
  roundedArticleHoursNote,
  toCountedLine,
  UNLINKED,
  withoutLineHoursPerUnit,
  type AssemblyDraftItem,
} from "./assembly-editor-draft";
import style from "./assembly-composition.module.css";

type Props = {
  index: number;
  item: AssemblyDraftItem;
  cost: AssemblyCostPreview["lines"][number];
  selected: boolean;
  hidden: boolean;
  last: boolean;
  move?: (offset: number) => void;
  disabled: boolean;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  select: () => void;
  showArticle: () => void;
  update: (patch: Partial<AssemblyDraftItem>) => void;
  remove: () => void;
};

const numeric = { size: "sm", type: "number", min: 0, step: "any", className: style.number } as const;
const decimal = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 });

export function AssemblyCostRow({
  index,
  item,
  cost,
  selected,
  hidden,
  last,
  move,
  disabled,
  laborRoles,
  supplyTypes,
  select,
  showArticle,
  update,
  remove,
}: Props) {
  const [detail, setDetail] = useState(false);
  // Keep both drafts when switching between a supply price and a labour-only line.
  const [otherDraft, setOtherDraft] = useState<AssemblyDraftItem>();
  const number = index + 1;
  const id = "assembly-item-" + index;
  const laborOnly = item.costType === "labor";
  const article = item.linkedArticle;
  const metadata = metadataRecord(item.sourceMetadata);
  const manual = !cost.automatic;
  const kFoOrigin = manual ? "Manuel" : "Automatique · " + (cost.family?.name ?? "Par défaut") +
    (cost.transport === "included" ? " · transport inclus" : "");
  const reason = (key: string) => typeof metadata[key] === "string" ? metadata[key] : "";
  const family = cost.family;
  const role = cost.role;
  const counted = toCountedLine(item);
  const hoursNote = roundedArticleHoursNote(item);
  const foClass = cn(style.factor, "text-info");
  const moClass = cn(style.factor, "text-warning");

  return (
    <section
      id={id}
      hidden={hidden}
      data-testid="assembly-item-row"
      className={style.row}
      data-selected={selected}
      aria-labelledby={id + "-title"}
      onFocus={select}
    >
      <h3 id={id + "-title"} className="sr-only">
        Ligne {number}
      </h3>
      <div className={style.cells}>
        <div className={style.item}>
          <Button
            variant="ghost"
            type="button"
            className={cn("h-auto p-0 text-foreground", style.thumb)}
            onClick={item.productId ? showArticle : select}
            aria-pressed={selected}
            aria-label={item.productId ? `Afficher l’article de la ligne ${number}` : `Sélectionner la ligne ${number}`}
          >
            <span>{number}</span>
            <AssemblyIllustration
              title={item.title}
              type={item.costType}
              className={cn("size-auto", style.icon)}
            />
          </Button>
          <div className="min-w-0 grow">
            {item.productId ? (
              <div className="pl-1 font-semibold wrap-anywhere">
                <Button variant="link" type="button" className="max-w-full text-left whitespace-normal" disabled={disabled}
                  aria-haspopup="dialog" onClick={showArticle}>
                  {item.title || article?.designation || "Article"}
                </Button>
              </div>
            ) : (
              <>
                <FieldLabel className="sr-only" htmlFor={id + "-title-input"}>
                  Désignation *
                </FieldLabel>
                <AssemblyCatalogueInput
                  id={id + "-title-input"}
                  className={style.title}
                  value={item.title}
                  searchEnabled={!laborOnly}
                  onChange={(title) => update({ title })}
                  onSelect={(suggestion) => update(linkToCatalogueItem(item, suggestion, { laborRoles, supplyTypes }))}
                />
              </>
            )}
            <div className="flex flex-wrap items-center gap-x-2 pl-1 text-xs text-muted-foreground">
              {item.productId ? (
                <>
                  <span className="font-mono wrap-anywhere">
                    <Button variant="link" type="button" className="max-w-full text-left text-xs font-normal whitespace-normal"
                      disabled={disabled} aria-haspopup="dialog" onClick={showArticle}>
                      {article?.reference || "Article lié"}
                    </Button>
                  </span>
                  {article && !article.is_active && <span>Article archivé</span>}
                </>
              ) : (
                <span>
                  {laborOnly
                    ? "Main-d’œuvre"
                    : item.costType === "equipment"
                      ? "Matériel"
                      : item.costType === "subcontract"
                        ? "Sous-traitance"
                        : "Ligne libre"}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className={style.cell}>
          <FieldLabel className={style.mobile} htmlFor={id + "-quantity"}>
            Quantité par défaut
          </FieldLabel>
          <Input
            {...numeric}
            id={id + "-quantity"}
            value={item.defaultQuantity}
            placeholder="1"
            onChange={(event) => {
              const defaultQuantity = event.target.value;
              update(
                item.laborHoursPerUnit === null
                  ? { defaultQuantity }
                  : {
                      defaultQuantity,
                      laborHours: String(
                        laborHoursForQuantity(item.laborHoursPerUnit, readLineQuantity({ defaultQuantity })).hours,
                      ),
                    },
              );
            }}
          />
          <FieldLabel className="sr-only" htmlFor={id + "-unit"}>
            Unité
          </FieldLabel>
          <Input
            id={id + "-unit"}
            size="sm"
            className={style.unit}
            value={item.unit}
            placeholder="Unité"
            onChange={(event) => update({ unit: event.target.value })}
          />
        </div>
        <div className={style.cell}>
          {laborOnly ? (
            <span className="text-xs text-muted-foreground">Main-d’œuvre</span>
          ) : item.productId ? (
            <>
              <FieldLabel className={style.mobile} htmlFor={id + "-unit-cost"}>
                Prix de référence
              </FieldLabel>
              <output
                id={id + "-unit-cost"}
                aria-label={`Prix de référence de la ligne ${number}`}
                className={cn(style.value, cost.missingPrice && "rounded-control bg-warning-subtle px-2 text-xs text-warning")}
              >
                {cost.missingPrice ? "Sans prix" : formatEUR(counted.unit_cost_ht_cents)}
              </output>
            </>
          ) : (
            <>
              <FieldLabel className={style.mobile} htmlFor={id + "-unit-cost"}>
                Prix de revient FO (€)
              </FieldLabel>
              <Input
                {...numeric}
                id={id + "-unit-cost"}
                value={item.unitCostEuros}
                step="0.01"
                onChange={(event) => update({ unitCostEuros: event.target.value })}
              />
            </>
          )}
          {!laborOnly && (
            <>
              <FieldLabel className="sr-only" htmlFor={id + "-supply-type"}>
                Famille FO
              </FieldLabel>
              <NativeSelect
                id={id + "-supply-type"}
                size="sm"
                className={cn(style.choice, !family ? "text-warning" : "text-info")}
                title={family?.name ?? "Famille de fourniture à préciser"}
                value={item.supplyTypeId}
                onChange={(event) => update({ supplyTypeId: event.target.value })}
              >
                <option value="">Non classé</option>
                {item.supplyTypeId && !family && <option value={item.supplyTypeId}>Indisponible</option>}
                {supplyTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </NativeSelect>
            </>
          )}
        </div>
        <div className={style.cell}>
          <span className={style.mobile}>Fournitures</span>
          <span className={cn(style.value, "text-info")}>
            {laborOnly || cost.missingPrice ? "—" : formatDraftCost(cost.fo)}
          </span>
          {!laborOnly && (
            <div className={foClass} data-neutral={!manual && cost.kFo === 1}>
              <FieldLabel className="sr-only" htmlFor={id + "-k-fo"}>
                Coefficient FO
              </FieldLabel>
              <span aria-hidden="true">K FO</span>
              <Input
                {...numeric}
                id={id + "-k-fo"}
                value={manual ? item.kFo : ""}
                placeholder={String(cost.kFo)}
                title={"K FO " + decimal.format(cost.kFo) + " · " + kFoOrigin}
                onChange={(event) =>
                  update({
                    kFo: event.target.value,
                    sourceMetadata: {
                      ...metadataRecord(item.sourceMetadata),
                      k_fo_manual: event.target.value !== "",
                    },
                  })
                }
              />
            </div>
          )}
        </div>
        <div className={style.cell}>
          <FieldLabel className={style.mobile} htmlFor={id + "-labor-role"}>
            Rôle de main-d’œuvre
          </FieldLabel>
          <NativeSelect
            id={id + "-labor-role"}
            size="sm"
            value={item.laborRoleId}
            title={role?.name ?? "Choisir un métier"}
            className={cn(style.choice, cost.missingRate && "text-warning")}
            onChange={(event) => update({ laborRoleId: event.target.value })}
          >
            <option value="">Choisir un métier</option>
            {item.laborRoleId && !role && <option value={item.laborRoleId}>Indisponible</option>}
            {laborRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
                {r.id !== item.laborRoleId && " — " + formatHourlyRate(r.hourly_rate_cents)}
              </option>
            ))}
          </NativeSelect>
          <span
            className={cn(
              "text-xs tabular-nums",
              cost.missingRate ? "font-semibold text-warning" : "text-muted-foreground",
            )}
          >
            {role
              ? formatHourlyRate(role.hourly_rate_cents)
              : laborOnly && counted.unit_cost_ht_cents > 0
                ? "Ancien taux · " + formatHourlyRate(counted.unit_cost_ht_cents)
                : cost.missingRate
                  ? "Taux manquant"
                  : "—"}
          </span>
        </div>
        <div className={style.cell}>
          <FieldLabel className={style.mobile} htmlFor={id + "-labor-hours"}>
            Temps MO (h)
          </FieldLabel>
          <Input
            {...numeric}
            id={id + "-labor-hours"}
            value={item.laborHours}
            title="Heures de référence pour la quantité de la ligne"
            onChange={(event) =>
              update({
                laborHours: event.target.value,
                laborHoursPerUnit: null,
                sourceMetadata: withoutLineHoursPerUnit(item.sourceMetadata),
              })
            }
          />
          {cost.hasTime && !cost.hours && item.laborHoursPerUnit !== null &&
            <span className="text-xs text-muted-foreground">{decimal.format(item.laborHoursPerUnit)} h par unité · total arrondi</span>}
          <div className={moClass} data-neutral={Number(item.kMo || 1) === 1}>
            <FieldLabel className="sr-only" htmlFor={id + "-k-mo"}>
              Coefficient MO
            </FieldLabel>
            <span aria-hidden="true">K MO</span>
            <Input
              {...numeric}
              id={id + "-k-mo"}
              value={item.kMo}
              onChange={(event) => update({ kMo: event.target.value })}
            />
          </div>
        </div>
        <div className={style.cell}>
          <span className={style.mobile}>Pose avec K MO</span>
          <span className={cn(style.value, "text-warning")}>{formatHours(cost.adjusted)}</span>
          <span className="text-xs tabular-nums">
            {cost.missingRate && (!laborOnly || !counted.unit_cost_ht_cents) ? "—" : formatDraftCost(cost.mo)}
          </span>
        </div>
        <div className={style.cell}>
          <span className={style.mobile}>Coût direct HT</span>
          <output aria-label={`Coût direct de la ligne ${number}`} className={cn(style.value, "font-semibold")}>
            {(cost.missingPrice || cost.missingRate) && cost.cents === 0 ? "—" : formatDraftCost(cost.cents)}
          </output>
          <AssemblyCostBar index={index} cost={cost} />
        </div>
        <div className={style.actions}>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Détail de la ligne ${number}`}
            aria-expanded={detail}
            aria-controls={id + "-detail"}
            onClick={() => setDetail(!detail)}
          >
            <ChevronDown className={detail ? "rotate-180" : ""} aria-hidden="true" />
          </Button>
        </div>
      </div>
      {!laborOnly && item.title.trim() && ((!item.productId && !counted.unit_cost_ht_cents) || !cost.hasTime) && (
        <div className="flex flex-wrap items-center gap-2 px-4 pb-2 text-xs text-muted-foreground">
          {(!item.productId && !counted.unit_cost_ht_cents) && (
            <NativeSelect size="sm" className="w-auto max-w-full" aria-label={"Fourniture de la ligne " + number}
              disabled={disabled} value={reason("supply_reason")}
              onChange={e => update({ sourceMetadata: { ...metadata, supply_reason: e.target.value } })}>
              <option value="">Prix à renseigner</option>
              <option value="third">Fourniture par un tiers</option>
              <option value="included">Fourniture déjà incluse</option>
              <option value="zero">Fourniture gratuite confirmée</option>
            </NativeSelect>
          )}
          {!cost.hasTime && (
            <NativeSelect size="sm" className="w-auto max-w-full" aria-label={"Temps de la ligne " + number}
              disabled={disabled} value={reason("labor_reason")}
              onChange={e => update({ sourceMetadata: { ...metadata, labor_reason: e.target.value } })}>
              <option value="">Temps à renseigner</option>
              <option value="included">Pose incluse ailleurs</option>
              <option value="zero">Aucune pose nécessaire</option>
            </NativeSelect>
          )}
          {reason("supply_reason") === "third" &&
            <span>Pose conservée. Les autres fournitures restent à notre charge.</span>}
        </div>
      )}
      {isArticleToChooseLine(counted) && (
        <p className={style.notice}>
          Article à choisir : liez la ligne à un article du catalogue ou saisissez son coût.
        </p>
      )}
      {hoursNote && <p className={style.notice}>{hoursNote}</p>}
      {item.articleRoleNotTaken && !item.laborRoleId && (
        <p className={style.notice}>
          Rôle de main-d’œuvre de l’article non repris. Choisissez un rôle dans votre liste.
        </p>
      )}
      <div hidden={!detail} id={id + "-detail"} className={style.detail}>
        <div className="flex flex-wrap items-center gap-1">
          <Button type="button" variant="outline" size="icon-sm" disabled={disabled || !move || index === 0}
            aria-label="Monter la ligne" onClick={() => move?.(-1)}><ArrowUp aria-hidden="true" /></Button>
          <Button type="button" variant="outline" size="icon-sm" disabled={disabled || !move || last}
            aria-label="Descendre la ligne" onClick={() => move?.(1)}><ArrowDown aria-hidden="true" /></Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="hover:text-danger"
            onClick={remove}
            disabled={disabled}
            aria-label={`Retirer la ligne ${number}`}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
        {item.productId && <div>
            <FieldLabel htmlFor={id + "-title-input"}>
              Désignation de la ligne *
            </FieldLabel>
            <AssemblyCatalogueInput
              id={id + "-title-input"}
              className={style.title}
              value={item.title}
              searchEnabled={!laborOnly}
              onChange={(title) => update({ title })}
              onSelect={(suggestion) => update(linkToCatalogueItem(item, suggestion, { laborRoles, supplyTypes }))}
            />
            <Button
              type="button"
              size="xs"
              variant="link"
              disabled={disabled}
              onClick={() => update(UNLINKED)}
              aria-label={`Délier l’article de la ligne ${number}`}
            >
              Délier
            </Button>
        </div>}
        {!laborOnly && (item.productId || counted.unit_cost_ht_cents > 0) &&
          <div>
            <Button type="button" variant="outline" size="sm" disabled={disabled}
              onClick={() => update({ productId: null, linkedArticle: null, unitCostEuros: "0", sourceMetadata: { ...metadata, supply_reason: "third" } })}>
              Fourni par un tiers
            </Button>
            <p className="mt-1 text-xs text-muted-foreground">Délie l’article et retire son achat. La pose est conservée.</p>
          </div>}
        <div>
          <FieldLabel htmlFor={id + "-cost-type"}>Type de coût</FieldLabel>
          <NativeSelect
            id={id + "-cost-type"}
            size="sm"
            value={item.costType}
            onChange={(event) => {
              const costType = event.target.value as AssemblyDraftItem["costType"];
              if (laborOnly === (costType === "labor")) {
                update({ costType });
                return;
              }
              setOtherDraft(item);
              update(
                otherDraft
                  ? { ...otherDraft, costType }
                  : {
                      costType,
                      ...UNLINKED,
                      unitCostEuros: "0",
                      supplyTypeId: "",
                      sourceMetadata: withoutLineHoursPerUnit(item.sourceMetadata),
                    },
              );
            }}
          >
            <option value="material">Fourniture</option>
            <option value="labor">Main-d’œuvre</option>
            <option value="equipment">Matériel</option>
            <option value="subcontract">Sous-traitance</option>
          </NativeSelect>
        </div>
        {!laborOnly && (
          <div>
            <strong className="text-info">Fourniture · {family?.name ?? "Non classé"}</strong>
            <p>{article ? "Prix de référence" : "Prix saisi"} × quantité × K FO {decimal.format(cost.kFo)} · {kFoOrigin}.</p>
            <p>
              {manual
                ? "K FO manuel conservé au devis. Effacez le coefficient pour revenir au mode automatique."
                : "Le devis utilise cette base sauf si le transport ou une préférence du chiffreur change le coefficient."}
            </p>
            {family ? (
              <p>
                Base entreprise × {decimal.format(family.default_fo_provision)} ou, si le transport est compris, ×{" "}
                {decimal.format(family.transport_fo_coefficient ?? family.default_fo_provision)}.
              </p>
            ) : (
              <p className="text-warning">Choisissez une famille pour le suivi des achats.</p>
            )}
          </div>
        )}
        <div>
          <strong className="text-warning">Pose · {role?.name ?? "Métier à préciser"}</strong>
          <p>
            {item.laborHoursPerUnit !== null
              ? decimal.format(item.laborHoursPerUnit) +
                " h par unité × " +
                QUANTITY_FORMAT.format(readLineQuantity(item)) +
                " = "
              : "Temps de ligne saisi · "}
            {formatHours(cost.hours)} de référence.
          </p>
          <p>
            {formatHours(cost.hours)} × {item.kMo.replace(".", ",") || "1"} = {formatHours(cost.adjusted)} avec K
            MO{role ? " à " + formatHourlyRate(role.hourly_rate_cents) : ""}.
          </p>
          <p>Les taux se règlent dans « Rôles main-d’œuvre » du devis.</p>
        </div>
      </div>
    </section>
  );
}
