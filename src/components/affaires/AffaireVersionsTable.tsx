import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { NotFilled } from "@/components/ui/not-filled";
import { OneLine } from "@/components/ui/one-line";
import { RegisterTableScroll } from "@/components/ui/register-card";
import type { AffaireHubTimelineResult } from "@/lib/affaires/server";
import { formatDay } from "@/lib/format/fr";
import { formatCurrency, formatEUR, normalizeEstimateCurrency } from "@/lib/money";

/** The affaire's estimate versions, each opening its estimate page: the same table in the overview and in « Chiffrage ». */
export function AffaireVersionsTable({ versions, currentVersionId, acceptedVersionId, showAuthor = false }: {
  versions: AffaireHubTimelineResult["items"];
  currentVersionId: string | null;
  acceptedVersionId: string | null;
  showAuthor?: boolean;
}) {
  return (
    <RegisterTableScroll label="Versions du devis" className="register-table-frame">
      <table className="register-table" data-register="synthese" aria-label="Versions du devis">
        <thead>
          <tr>
            <th scope="col">Version</th>
            <th scope="col">État</th>
            <th scope="col" data-fold-below="36">Créée le</th>
            {showAuthor ? <th scope="col" data-fold-below="48">Auteur</th> : null}
            <th scope="col" data-figure>Total HT</th>
          </tr>
        </thead>
        <tbody>
          {versions.map((version) => {
            const currency = normalizeEstimateCurrency(version.currency);
            return (
              <tr key={version.id} aria-current={version.id === currentVersionId ? "true" : undefined}>
                <th scope="row">
                  <Link href={`/dashboard/estimates/${version.id}`}
                    className="inline-flex max-w-full min-w-0 items-center gap-2 text-primary underline-offset-3 hover:underline pointer-coarse:min-h-11">
                    <span className="typo-data">V{version.version_number}</span>
                    {version.title ? <OneLine>{version.title}</OneLine> : null}
                  </Link>
                </th>
                <td>
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    {version.id === acceptedVersionId && version.status === "accepted"
                      ? <Badge variant="success" size="sm">Dernière acceptée</Badge>
                      : <EstimateStatusBadge status={version.status} size="sm" />}
                    {version.id === currentVersionId ? <Badge variant="info" size="sm">Courante</Badge> : null}
                  </span>
                </td>
                <td className="typo-data" data-fold-below="36">{formatDay(version.created_at)}</td>
                {showAuthor ? <td data-fold-below="48" className="max-w-48">{version.author_name ? <OneLine>{version.author_name}</OneLine> : <NotFilled />}</td> : null}
                <td data-figure className="typo-data">{currency ? formatCurrency(version.total_ht_cents, currency) : formatEUR(version.total_ht_cents)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}
