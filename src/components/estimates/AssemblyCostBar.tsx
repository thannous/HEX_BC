import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AssemblyCostPreview } from "./assembly-cost-preview";
import { formatDraftCost } from "./assembly-editor-draft";

function share(cents: number, rounded: number, total: number) {
  if (cents > 0 && rounded === 0) return "< 1 %";
  if (cents < total && rounded === 100) return "> 99 %";
  return rounded + " %";
}

export function AssemblyCostBar({ index, cost }: {
  index: number;
  cost: AssemblyCostPreview["lines"][number];
}) {
  if (cost.missingPrice || cost.missingRate) {
    return <span className="text-xs text-warning">À vérifier</span>;
  }
  if (cost.missingHours) {
    return <span className="text-xs text-warning">Pose à renseigner</span>;
  }
  if (!Number.isSafeInteger(cost.cents) || cost.cents <= 0) return null;
  const supplyPercent = Math.round(100 * cost.fo / cost.cents);

  return (
    <Tooltip toggleable>
      <TooltipTrigger
        type="button"
        aria-label={`Répartition du coût de la ligne ${index + 1}`}
        className="flex min-h-6 w-16 max-w-full cursor-help items-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span aria-hidden="true" className="flex h-1.5 w-full overflow-hidden rounded-full">
          <span className="h-full bg-info" style={{ flexGrow: cost.fo }} />
          <span className="h-full bg-warning" style={{ flexGrow: cost.mo }} />
        </span>
      </TooltipTrigger>
      <TooltipContent align="end" sideOffset={6}>
        <span className="grid grid-cols-[1fr_auto_auto] gap-x-3 gap-y-1 tabular-nums">
          <strong className="col-span-2">Coût HT de la ligne {index + 1}</strong>
          <strong className="text-right">{formatDraftCost(cost.cents)}</strong>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full bg-info ring-1 ring-white/50" />
            Fourniture
          </span>
          <span className="text-right">{formatDraftCost(cost.fo)}</span>
          <span className="text-right">{share(cost.fo, supplyPercent, cost.cents)}</span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="size-2 rounded-full bg-warning ring-1 ring-white/50" />
            Pose
          </span>
          <span className="text-right">{formatDraftCost(cost.mo)}</span>
          <span className="text-right">{share(cost.mo, 100 - supplyPercent, cost.cents)}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
