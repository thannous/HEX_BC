import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, ChartNoAxesColumn, CircleAlert, Clock3, Info, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { KFO_HELP } from "@/lib/estimates/unified-kfo";
import { plural } from "@/lib/text/plural";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";
import type { KitTime } from "./use-assembly-kit-times";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { InfoPopover } from "@/components/ui/info-popover";
import { ComponentKind } from "./AssemblyKitContents";
import { AssemblyIllustration } from "./AssemblyIllustration";
import { formatDraftCost, readFiniteNumber, type AssemblyDraftItem } from "./assembly-editor-draft";
import { formatHours, type AssemblyCostPreview, type CostGroup } from "./assembly-cost-preview";
import style from "./assembly-composition.module.css";

type SubKit = { key: string; title: string; quantity: string; cost: number; incomplete: boolean; time: KitTime | null };

type StripProps = {
  kits: SubKit[];
  items: AssemblyDraftItem[];
  index: number;
  disabled: boolean;
  canAdd: boolean;
  select: (index: number) => void;
  showArticle: (index: number) => void;
  selectKit: (index: number) => void;
  addArticles: () => void;
};

export function AssemblyStrip({ kits, items, index, disabled, canAdd, select, showArticle, selectKit, addArticles }: StripProps) {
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
          Composition <span className="ml-1 text-xs font-normal text-muted-foreground">{plural(items.length, items.every(row => row.costType === "material") ? "article" : "ligne")}</span>
          {kits.length > 0 && <span className="ml-2 text-xs text-info">- {plural(kits.length, "sous-kit")}</span>}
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
                  aria-label={`Repère ${i + 1} - ${part.title || "Nouvelle ligne"}`}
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
                  {part.productId ? (
                    <Button type="button" variant="link" disabled={disabled} aria-haspopup="dialog"
                      className="relative max-w-full text-[length:inherit] font-normal" onClick={() => showArticle(i)}>
                      <span className="truncate">{part.linkedArticle?.reference || part.title || "Article lié"}</span>
                    </Button>
                  ) : part.title || "À définir"}
                </span>
              </div>
            ))}
            {kits.map((kit, i) => (
              <Button key={kit.key} type="button" variant="ghost"
                className={cn(style.piece, style.kitPiece, "h-auto font-normal")}
                title={kit.title} aria-label={`Sous-kit - ${kit.title}`} onClick={() => selectKit(i)}>
                <span>{items.length + i + 1}</span>
                <AssemblyIllustration type="material" title={kit.title} className={cn("size-auto", style.drawing)} />
                <ComponentKind kit />
              </Button>
            ))}
          </div>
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
  loading: boolean;
  kits: SubKit[];
  membersCost: number;
  unit: string;
  missingPrices: number;
  missingLabor: number;
  filtered: boolean;
  toggleFilter: () => void;
  children: React.ReactNode;
};

export function AssemblyComposition({
  costs,
  total,
  loading,
  kits,
  membersCost,
  unit,
  missingPrices,
  missingLabor,
  filtered,
  toggleFilter,
  children,
}: SummaryProps) {
  const [detail, setDetail] = useState(false);
  const id = useId();
  const [showHours, setShowHours] = useState(false);
  const direct = costs.lines.reduce((sum, line) => sum + line.hours, 0);
  const nested = kits.reduce((sum, kit) => sum + (kit.time?.adjusted ?? 0), 0);
  const reference = kits.reduce((sum, kit) => sum + (kit.time?.reference ?? 0), 0);
  const unknown = kits.some(kit => !kit.time || kit.time.missingHours);
  const missingHours = costs.incompleteTime || unknown;
  const kitLabel = kits.length === 1 ? "Sous-kit" : "Sous-kits";
  const unavailable = loading ? "Chargement…" : "À compléter";
  const alerts = [
    missingPrices ? missingPrices + (missingPrices === 1 ? " prix manquant" : " prix manquants") : "",
    missingLabor ? missingLabor + (missingLabor === 1 ? " pose à vérifier" : " poses à vérifier") : "",
  ].filter(Boolean);
  const incompleteKits = kits.some((kit) => kit.incomplete);
  const automatic = costs.lines.some((line) => line.automatic);
  return (
    <>
      <div className={style.overview}>
        {children}
        <section className={style.summary} aria-label="Chiffrage de l'ouvrage">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <dl>
              <dt className={style.eyebrow}>Coût direct {costs.partial || incompleteKits ? "connu" : "estimé"}</dt>
              <dd className={style.total}>{total === 0 && (costs.partial || incompleteKits) ? "À compléter" : formatDraftCost(total)}
                <span className="ml-2 font-sans text-xs font-normal tracking-normal text-muted-foreground">HT / {displayUnit(unit) || "unité"}</span>
              </dd>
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
            </Button>
          </div>
          <dl className={cn(style.figures, "my-2")}>
            <div className="text-info">
              <dt>Fournitures</dt>
              <dd>{costs.incompleteFO && costs.supplies === 0 ? "-" : formatDraftCost(costs.supplies)}</dd>
            </div>
            <div className="text-warning">
              <dt>Pose</dt>
              <dd>{(costs.incompleteTime || costs.missingTrades) && costs.labor === 0 ? "-" : formatDraftCost(costs.labor)}</dd>
            </div>
            {!!kits.length && <div>
              <dt>{kitLabel}</dt>
              <dd>{formatAssemblyAmount(membersCost, incompleteKits)}</dd>
            </div>}
          </dl>
          <Button type="button" size="sm" variant="ghost" aria-haspopup="dialog"
            className="h-auto flex-wrap justify-start rounded-none border-t border-border px-0 py-2 text-xs"
            onClick={() => setShowHours(true)}>
            <Clock3 aria-hidden="true" /> Temps avec K MO
            {!!kits.length && <span className="font-normal text-muted-foreground">{kitLabel} inclus</span>}
            <strong className="ml-auto tabular-nums">{missingHours ? unavailable : formatHours(costs.adjustedHours + nested)}</strong>
            <Info aria-hidden="true" />
          </Button>
          {showHours && <Dialog open onOpenChange={setShowHours}>
            <DialogContent size="md">
              <DialogHeader>
                <DialogTitle>Temps de pose</DialogTitle>
                <DialogDescription>Heures-personne pour 1 {displayUnit(unit) || "unité"} d&apos;ouvrage. Le K MO s&apos;applique une fois au temps de chaque ligne.</DialogDescription>
              </DialogHeader>
              <table className="text-right text-sm leading-relaxed tabular-nums">
                <thead><tr><th scope="col" className="text-left">Poste</th><th scope="col">Référence</th><th scope="col">Avec K MO</th></tr></thead>
                <tbody>
                  <tr><th scope="row" className="text-left font-normal">Lignes directes</th>
                    <td>{costs.incompleteTime ? "À compléter" : formatHours(direct)}</td>
                    <td>{costs.incompleteTime ? "À compléter" : formatHours(costs.adjustedHours)}</td></tr>
                  {kits.map(kit => <tr key={kit.key}>
                    <th scope="row" className="text-left font-normal wrap-anywhere">{kit.quantity} × {kit.title}</th>
                    <td>{!kit.time || kit.time.missingHours ? unavailable : formatHours(kit.time.reference)}</td>
                    <td>{!kit.time || kit.time.missingHours ? unavailable : formatHours(kit.time.adjusted)}</td>
                  </tr>)}
                </tbody>
                <tfoot className="border-t border-border font-semibold"><tr>
                  <th scope="row" className="text-left">Total</th>
                  <td>{missingHours ? unavailable : formatHours(direct + reference)}</td>
                  <td>{missingHours ? unavailable : formatHours(costs.adjustedHours + nested)}</td>
                </tr></tfoot>
              </table>
              <p className="text-xs text-muted-foreground">Les pertes de fourniture et le transport ne changent pas les heures de pose.</p>
            </DialogContent>
          </Dialog>}
          {(alerts.length > 0 || filtered) && (
            <Button type="button" variant="ghost" size="sm" aria-pressed={filtered} onClick={toggleFilter}
              className="h-auto flex-wrap justify-start bg-warning-subtle py-2 text-xs text-warning">
              <CircleAlert aria-hidden="true" />{alerts.join(" - ") || "Lignes complétées"}
              <span className="ml-auto">{filtered ? "Tout afficher" : "Voir les lignes"}</span><ArrowRight aria-hidden="true" />
            </Button>
          )}
          {incompleteKits && <p className="text-xs text-warning">Vérifiez le détail des sous-kits.</p>}
        </section>
      </div>
      <section id={id} hidden={!detail} className="rounded-card border border-border bg-surface p-4 text-sm">
        <div className="flex flex-wrap items-center gap-x-2">
          <h3 className="font-semibold">Ventilation pour une unité d&apos;ouvrage</h3>
          <InfoPopover label="Aide : ventilation, K FO et K MO" title="Ventilation, K FO et K MO">
            <p>Les montants de fourniture et de pose concernent les lignes directes. Les sous-kits sont ajoutés séparément.</p>
            {automatic && <p>Le K FO automatique inclut déjà la règle de l&apos;entreprise.</p>}
            <p>Le budget d&apos;achat de l&apos;affaire reprend les fournitures du devis accepté.</p>
            <p>
              {KFO_HELP} Dans un devis à calcul automatique, le K FO peut changer selon la famille, le transport et
              les préférences.
            </p>
            <p>
              Le K MO adapte les heures de référence à la difficulté de pose. Le métier fixe le coût horaire de la
              ligne. Les chutes et le port n&apos;ajoutent aucune heure.
            </p>
          </InfoPopover>
        </div>
        <p className="text-xs text-muted-foreground">Coût HT avant marge.</p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Groups groups={costs.purchases} label="Fournitures par famille" />
          <Groups groups={costs.trades} label="Pose par métier - heures avec K MO" showHours />
        </div>
        {detail && kits.length > 0 && (
          <div className="mt-4 border-t border-border pt-2">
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
        </section>
    </>
  );
}
