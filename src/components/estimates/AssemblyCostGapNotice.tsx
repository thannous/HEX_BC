import { Alert } from "@/components/ui/alert";
import { assemblyCostGap } from "@/lib/estimates/assembly-metrics";
import { formatEUR } from "@/lib/money";

/** Before an ouvrage is reused: its recorded cost is not what its lines give, and a quote is priced from the lines. */
export function AssemblyCostGapNotice({ assembly, className }: {
  assembly: { directCostCents?: number; lineCostCents?: number | null }; className?: string;
}) {
  const lines = assemblyCostGap(assembly);
  return lines === null ? null : (
    <Alert variant="warning" className={className}>
      Les lignes donnent {formatEUR(lines)}, pas le coût enregistré. Un devis est chiffré depuis les lignes.
    </Alert>
  );
}
