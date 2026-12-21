import Link from "next/link";
import type { TaxRateIssue } from "@/lib/estimates/v3-tax-policy";
import { formatEstimateV3TaxRate } from "@/lib/estimates/v3-editor";

export function EstimateTaxRateIssues({ versionId, issues }: {
  versionId: string;
  issues: readonly TaxRateIssue[];
}) {
  if (!issues.length) return null;
  return <div role="alert" className="space-y-1 rounded-control border border-warning-border bg-warning-subtle p-3 text-sm">
    <strong>TVA à corriger avant validation</strong>
    <p>Le taux enregistré sur {issues.length === 1 ? "cette ligne" : "ces lignes"} ne figure pas dans les taux autorisés par l’entreprise.</p>
    <ul className="max-h-48 space-y-1 overflow-auto">
      {issues.map(({ id, title, rateBp }) => <li key={id} className="break-words">
        <Link prefetch={false} className="font-medium text-primary underline"
          href={`/dashboard/estimates/${versionId}/edit?focusItemId=${encodeURIComponent(id)}`}>
          {title} · {formatEstimateV3TaxRate(rateBp)} %
        </Link>
      </li>)}
    </ul>
    <p className="text-xs">Ouvrez la ligne et choisissez un taux autorisé dans le champ TVA.</p>
  </div>;
}
