import Link from "next/link";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { formatEstimateV3TaxRate, type TaxRateIssue } from "@/lib/estimates/v3-tax-policy";

export function EstimateTaxRateIssues({ versionId, issues }: {
  versionId: string;
  issues: readonly TaxRateIssue[];
}) {
  if (!issues.length) return null;
  return <Alert variant="warning" role="alert">
    <AlertTitle>TVA à corriger avant validation</AlertTitle>
    <p className="mt-1">Taux absent de la liste de l&apos;entreprise. Choisissez un taux autorisé sur la ligne.</p>
    <ul className="mt-1 max-h-48 space-y-1 overflow-auto">
      {issues.map(({ id, title, rateBp }) => <li key={id} className="break-words">
        <Link prefetch={false} className="font-medium text-primary underline"
          href={`/dashboard/estimates/${versionId}/edit?focusItemId=${encodeURIComponent(id)}`}>
          {title} - {formatEstimateV3TaxRate(rateBp)} %
        </Link>
      </li>)}
    </ul>
  </Alert>;
}
