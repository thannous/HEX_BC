import Link from "next/link";
import { ArrowRight, CircleCheck, History, RotateCw } from "lucide-react";
import { useId, type Ref } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Chip, ChipRow } from "@/components/ui/chips";
import { NativeSelect } from "@/components/ui/native-select";
import type { PlanFilter, PlanSort } from "@/lib/takeoff/plan-review-navigation";
import { plural } from "@/lib/text/plural";
import type { ReviewRow } from "@/lib/takeoff/plan-sheet-review";

type Props = {
  plans: ReviewRow[];
  filter: PlanFilter;
  sort: PlanSort;
  onFilter: (filter: PlanFilter) => void;
  onSort: (sort: PlanSort) => void;
  activeButton: Ref<HTMLButtonElement>;
  onReadAll?: () => void;
  checking: boolean;
  onRetry?: () => void;
  resume?: { plan: ReviewRow; href: string; item?: string };
};

export function PlanSheetHeader({ plans, filter, sort, onFilter, onSort, activeButton, onReadAll,
  checking, onRetry, resume }: Props) {
  const hint = useId();
  const analyzed = plans.filter((plan) => plan.effective).length;
  const outdated = plans.filter((plan) => plan.outdated).length;
  const controls = [
    { key: "all", text: "Tous", count: plans.length },
    { key: "pending", text: "À vérifier", count: plans.filter((plan) => (plan.remaining ?? 0) > 0).length },
    { key: "alerts", text: "Anomalies", count: plans.filter((plan) => plan.alert).length },
  ] as const;
  return (
    <header className="space-y-2 px-cell-edge">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="text-lg font-semibold" id="plans-metre-titre">Plans du métré</h2>
        {/* Every plan analysed: each row says it with its date. */}
        {analyzed < plans.length && (
          <div className="order-last flex basis-full flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground @[52rem]:order-none @[52rem]:basis-auto">
            <span className="inline-flex items-center gap-1">
              <CircleCheck aria-hidden className="size-4" />
              <strong className="font-semibold tabular-nums text-foreground">{analyzed}/{plans.length}</strong>
              {plans.length === 1 ? "plan analysé" : "plans analysés"}
            </span>
          </div>
        )}
        {onReadAll && (
          <Button className="ml-auto" leftIcon={<RotateCw aria-hidden />}
            variant="outline" size="sm" onClick={onReadAll}>
            Tout relire{filter !== "all" && ` (${plans.length})`}
          </Button>
        )}
      </div>
      {resume && (
        <Link href={resume.href} prefetch={false} aria-label={`Reprendre ${resume.plan.row.name}`} aria-describedby={hint}
          className="group flex min-h-11 items-center gap-2 rounded-control border border-info-border bg-info-subtle px-4 py-2 text-sm text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-ring">
          <History aria-hidden className="size-4 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-semibold wrap-anywhere">Reprendre - {resume.plan.row.location ?? resume.plan.row.name}</span>
            <span id={hint} className="flex min-w-0 flex-[1_1_22rem] flex-wrap items-baseline gap-x-4 gap-y-1 text-foreground-secondary">
              {resume.plan.row.location && resume.plan.row.location !== resume.plan.row.name &&
                <span className="truncate text-xs" title={resume.plan.row.name}>{resume.plan.row.name}</span>}
              {resume.item && <span className="font-medium wrap-anywhere">{resume.item}</span>}
              {resume.plan.remaining !== null && <span className="text-xs tabular-nums">{resume.plan.remaining} {resume.plan.remaining === 1 ? "poste" : "postes"} à vérifier</span>}
            </span>
          </span>
          <ArrowRight aria-hidden className="size-4 shrink-0"/>
        </Link>
      )}
      {outdated > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(outdated, "plan analysé", "plans analysés")} avant le changement des réglages : à vérifier avant l&apos;envoi au devis.
        </p>
      )}
      {plans.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ChipRow label="Filtrer les plans">
            {controls.map(({ key, text, count }) => {
              const partial = key === "alerts" && (checking || Boolean(onRetry));
              return (
                <Chip key={key} variant="filter" aria-pressed={filter === key} ref={filter === key ? activeButton : undefined}
                  onClick={() => onFilter(key)} count={partial || !count ? undefined : count}>
                  {text}
                  {partial && <>{" "}<span className="tabular-nums">{count ? `${count}+` : checking ? "…" : "-"}</span></>}
                </Chip>
              );
            })}
          </ChipRow>
          <label className="flex max-w-full items-center gap-2 text-xs text-muted-foreground">
            Trier par
            <NativeSelect size="sm" aria-label="Trier les plans" className="text-sm text-foreground pointer-coarse:min-h-11"
              wrapperClassName="w-auto" value={sort} onChange={(e) => onSort(e.currentTarget.value as PlanSort)}>
              <option value="level">Niveau et zone</option>
              <option value="remaining">Plus de postes à vérifier</option>
              <option value="alerts">Anomalies en premier</option>
            </NativeSelect>
          </label>
        </div>
      )}
      {onRetry && <Alert variant="warning" role="alert" action={<Button size="sm" variant="outline" onClick={onRetry}>Réessayer</Button>}>
        Alertes de correspondance indisponibles.
      </Alert>}
    </header>
  );
}
