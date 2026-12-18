import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { AssemblyCostPreview } from "./assembly-cost-preview";
import { formatDraftCost } from "./assembly-editor-draft";

function sources(costs: AssemblyCostPreview, index: number, part: "fo" | "mo") {
  const numbers = costs.lines.flatMap((line, i) => i !== index && line[part] > 0 ? [i + 1] : []);
  if (numbers.length === 1) return "ligne " + numbers[0];
  if (numbers.length > 8) return numbers.length + " lignes";
  return "lignes " + numbers.join(", ");
}

export function AssemblyCostBar({ index, costs, total }: {
  index: number;
  costs: AssemblyCostPreview;
  total: number;
}) {
  const line = costs.lines[index];
  // A line without a purchase price can still contribute its labour cost.
  const otherFO = costs.supplies - line.fo;
  const otherMO = costs.labor - line.mo;
  const subKits = total - costs.total;

  return (
    <Tooltip toggleable>
      <TooltipTrigger
        type="button"
        aria-label={`Répartition du coût de la ligne ${index + 1}`}
        className="flex min-h-6 w-16 max-w-full cursor-help items-center rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <span aria-hidden="true" className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span className="h-full bg-info" style={{ width: (100 * line.fo) / total + "%" }} />
          <span className="h-full bg-warning" style={{ width: (100 * line.mo) / total + "%" }} />
        </span>
      </TooltipTrigger>
      <TooltipContent align="end" sideOffset={6}>
        <span className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
          <strong>Coût HT de l’ouvrage{costs.partial ? " (partiel)" : ""}</strong>
          <strong className="text-right">{formatDraftCost(total)}</strong>
          <span>Bleu · Fournitures</span><span className="text-right">{formatDraftCost(line.fo)}</span>
          <span>Orange · Pose</span>
          <span className="text-right">{line.missingHours ? "À renseigner" : formatDraftCost(line.mo)}</span>
          <strong>Gris · Autres lignes et sous-kits</strong>
          <strong className="text-right">{formatDraftCost(total - line.cents)}</strong>
          {otherFO > 0 && <>
            <span className="pl-2">Fournitures · {sources(costs, index, "fo")}</span>
            <span className="text-right">{formatDraftCost(otherFO)}</span>
          </>}
          {otherMO > 0 && <>
            <span className="pl-2">Pose · {sources(costs, index, "mo")}</span>
            <span className="text-right">{formatDraftCost(otherMO)}</span>
          </>}
          {subKits > 0 && <>
            <span className="pl-2">Sous-kits</span>
            <span className="text-right">{formatDraftCost(subKits)}</span>
          </>}
          {costs.partial && <span className="col-span-2 mt-1">Seuls les coûts déjà chiffrés sont comptés.</span>}
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
