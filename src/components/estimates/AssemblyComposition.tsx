import { useEffect, useId, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChartNoAxesColumn, ChevronDown, Plus } from "lucide-react";
import { ProductEditLink } from "@/components/products/ProductEditLink";
import { Button } from "@/components/ui/button";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { KFO_HELP } from "@/lib/estimates/unified-kfo";
import { cn } from "@/lib/utils";
import { ComponentKind } from "./AssemblyKitContents";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { formatDraftCost, readFiniteNumber, readLineQuantity, type AssemblyDraftItem } from "./assembly-editor-draft";
import { formatHours, type AssemblyCostPreview, type CostGroup } from "./assembly-cost-preview";
import style from "./assembly-composition.module.css";

type SubKit = { key: string; title: string; quantity: string; cost: number; incomplete: boolean };

type StripProps = {
  kits: SubKit[];
  items: AssemblyDraftItem[];
  index: number;
  disabled: boolean;
  canAdd: boolean;
  select: (index: number) => void;
  move: (offset: number) => void;
  addArticles: () => void;
};

export function AssemblyStrip({ kits, items, index, disabled, canAdd, select, move, addArticles }: StripProps) {
  const item = items[index];
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const area = strip.current;
    const button = area?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!area || !button) return;
    area.scrollLeft +=
      button.getBoundingClientRect().left -
      area.getBoundingClientRect().left -
      (area.clientWidth - button.clientWidth) / 2;
  }, [index, items.length]);
  return (
    <section className={style.strip} aria-label="Composition illustrée">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h3 className="font-semibold">
          Composition <span className="ml-1 rounded bg-muted px-2 py-1 font-mono text-xs">{items.length}</span>
          {kits.length > 0 && <span className="ml-2 text-xs text-info">· {kits.length} sous-kit{kits.length > 1 ? "s" : ""}</span>}
        </h3>
        <Button type="button" variant="outline" size="sm" onClick={addArticles} disabled={disabled || !canAdd}>
          <Plus aria-hidden="true" />
          Ajouter plusieurs articles
        </Button>
      </div>
      {item || kits.length ? (
        <>
          <div className={style.stripRail} ref={strip}>
            {items.map((part, i) => (
              <div key={part.key} className={cn("text-center", style.piece)} data-selected={i === index}>
                <Button
                  variant="ghost"
                  type="button"
                  className="h-auto w-full flex-col gap-1 p-0 font-normal text-foreground"
                  aria-pressed={i === index}
                  aria-label={`Repère ${i + 1} · ${part.title || "Nouvelle ligne"}`}
                  title={part.title}
                  onClick={() => select(i)}
                >
                  <span>{i + 1}</span>
                  <AssemblyIllustration
                    type={part.costType}
                    title={part.title}
                    className={cn("size-auto", style.drawing)}
                  />
                </Button>
                <span className="block w-full truncate font-mono text-xs">
                  <ProductEditLink productId={part.productId}>
                    {part.linkedArticle?.reference || part.title || "À définir"}
                  </ProductEditLink>
                  <span className={style.stripQuantity}>
                    {" "}
                    · {QUANTITY_FORMAT.format(readLineQuantity(part))} {part.unit}
                  </span>
                </span>
                {part.costType === "material" && <ComponentKind />}
              </div>
            ))}
            {kits.map((kit, i) => (
              <Button key={kit.key} type="button" variant="ghost"
                className={cn(style.piece, style.kitPiece, "h-auto font-normal")}
                onClick={() => document.getElementById("assembly-member-" + i)?.focus()}>
                <span>{items.length + i + 1}</span>
                <AssemblyIllustration type="material" title={kit.title} className={cn("size-auto", style.drawing)} />
                <span className="block w-full truncate font-mono text-xs">{kit.quantity} × {kit.title}</span>
                <ComponentKind kit />
              </Button>
            ))}
          </div>
          {item && <div className="flex items-center gap-2 border-t border-border px-4 py-1">
            <span className="min-w-0 grow truncate text-xs" aria-live="polite">
              <span className="mr-2 font-mono text-muted-foreground">Repère {index + 1}</span>
              <strong><ProductEditLink productId={item.productId}>{item.title || "Nouvelle ligne"}</ProductEditLink></strong>
            </span>
            <span className="hidden text-xs text-muted-foreground sm:inline">Déplacer</span>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Déplacer le composant vers la gauche"
              disabled={disabled || index === 0}
              onClick={() => move(-1)}
            >
              <ArrowLeft aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label="Déplacer le composant vers la droite"
              disabled={disabled || index === items.length - 1}
              onClick={() => move(1)}
            >
              <ArrowRight aria-hidden="true" />
            </Button>
          </div>}
        </>
      ) : (
        <p className="m-auto p-4 text-muted-foreground">Ajoutez des articles ou un sous-ouvrage.</p>
      )}
    </section>
  );
}

export function formatAssemblyAmount(cents: number, incomplete: boolean) {
  if (!incomplete) return formatDraftCost(cents);
  return cents === 0 ? "À compléter" : formatDraftCost(cents) + " (partiel)";
}

function Groups({
  groups,
  label,
  showHours = false,
}: {
  groups: Map<string, CostGroup>;
  label: string;
  showHours?: boolean;
}) {
  return (
    <div>
      <h4 className={cn("mb-2 font-medium", showHours ? "text-warning" : "text-info")}>{label}</h4>
      <dl className="divide-y divide-border">
        {[...groups].map(([key, row]) => (
          <div key={key} className="flex flex-wrap justify-between gap-2 py-1 tabular-nums">
            <dt className="min-w-0 wrap-anywhere">{row.label}</dt>
            <dd className="ml-auto">
              {showHours && <span className="mr-2 text-muted-foreground">{formatHours(row.hours)}</span>}
              {formatAssemblyAmount(row.amount, row.incomplete)}
            </dd>
          </div>
        ))}
        {!groups.size && (
          <div>
            <dt>Aucune ligne</dt>
          </div>
        )}
      </dl>
    </div>
  );
}

type SummaryProps = {
  costs: AssemblyCostPreview;
  total: number;
  hours: number;
  kits: SubKit[];
  membersCost: number;
  unit: string;
  missingPrices: number;
  children: React.ReactNode;
};

export function AssemblyComposition({
  costs,
  total,
  hours,
  kits,
  membersCost,
  unit,
  missingPrices,
  children,
}: SummaryProps) {
  const [detail, setDetail] = useState(false);
  const id = useId();
  const { missingTrades, incompleteTime, incompleteFO } = costs;
  const incompleteKits = kits.some((kit) => kit.incomplete);
  const automatic = costs.lines.some((line) => line.automatic);
  return (
    <>
      <div className={style.overview}>
        {children}
        <section className={style.summary} aria-label="Chiffrage de l’ouvrage">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <dl>
              <dt className={style.eyebrow}>Coût direct estimé</dt>
              <dd className={style.total}>{formatAssemblyAmount(total, costs.partial || incompleteKits)}</dd>
            </dl>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-info"
              aria-expanded={detail}
              aria-controls={id}
              onClick={() => setDetail(!detail)}
            >
              <ChartNoAxesColumn aria-hidden="true" />
              Ventilation
              <ChevronDown className={detail ? "rotate-180" : ""} aria-hidden="true" />
            </Button>
          </div>
          <div className="mb-2 text-xs text-muted-foreground">HT pour 1 {unit || "unité"} · avant marge</div>
          <dl className={style.figures}>
            <div className="text-info">
              <dt>Fournitures</dt>
              <dd>{formatAssemblyAmount(costs.supplies, incompleteFO)}</dd>
            </div>
            <div className="text-warning">
              <dt>Pose</dt>
              <dd>{formatAssemblyAmount(costs.labor, incompleteTime || missingTrades > 0)}</dd>
            </div>
            <div>
              <dt>{kits.length ? "Heures directes" : "Heures avec K MO"}</dt>
              <dd>{formatHours(costs.adjustedHours)}</dd>
            </div>
          </dl>
          <div className="mt-4 space-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
            {kits.length > 0 && <p>Sous-kits inclus · {formatAssemblyAmount(membersCost, incompleteKits)}</p>}
            <p>Heures-personne de référence · {formatHours(hours)}</p>
            {incompleteTime && <p>Pose à renseigner ou à indiquer comme incluse ou sans objet.</p>}
            {missingPrices > 0 && (
              <p className="font-medium text-warning">
                {missingPrices} {missingPrices > 1 ? "lignes" : "ligne"} sans prix de référence
              </p>
            )}
            {missingTrades > 0 && (
              <p className="font-medium text-warning">
                Métier à préciser sur {missingTrades} {missingTrades > 1 ? "lignes" : "ligne"} avant insertion.
              </p>
            )}
            {automatic && <p>K FO automatique recalculé à l’insertion au devis.</p>}
          </div>
        </section>
      </div>
      <section id={id} hidden={!detail} className="rounded-card border border-border bg-surface p-4 text-sm">
        <h3 className="font-semibold">Ventilation pour une unité d’ouvrage</h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Estimation selon les valeurs des lignes. Le budget d’achat de l’affaire reprend les fournitures du devis
          accepté.
        </p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Groups groups={costs.purchases} label="Fournitures par famille" />
          <Groups groups={costs.trades} label="Pose par métier · heures avec K MO" showHours />
        </div>
        {detail && kits.length > 0 && (
          <div className="mt-4 border-t border-border pt-3">
            <h4 className="mb-2 font-medium">Sous-kits inclus dans le total</h4>
            <dl className="divide-y divide-border">
              {kits.map((kit) => (
                <div key={kit.key} className="flex justify-between gap-2 py-1 tabular-nums">
                  <dt className="min-w-0 wrap-anywhere">
                    {kit.quantity && QUANTITY_FORMAT.format(readFiniteNumber(kit.quantity, 0)) + " × "}
                    {kit.title}
                  </dt>
                  <dd className="shrink-0">{formatAssemblyAmount(kit.cost, kit.incomplete)}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
        <div className="mt-4 grid gap-2 border-t border-border pt-2 text-xs leading-relaxed text-muted-foreground md:grid-cols-2 md:gap-4">
          <p>
            {KFO_HELP} Dans un devis à calcul automatique, le K FO peut changer selon la famille, le transport et
            les préférences.
          </p>
          <p>
            Le K MO adapte les heures de référence à la difficulté de pose. Le métier fixe le coût horaire de la
            ligne. Les chutes et le port n’ajoutent aucune heure.
          </p>
        </div>
      </section>
    </>
  );
}
