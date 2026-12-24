"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";

import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { promoteEstimateVariant } from "@/lib/estimates/version-variant-client";
import type { EstimateVariantComparisonItem } from "@/lib/estimates/version-list-server";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";

type VariantComparisonTableProps = {
  currentVersionId: string;
  baseVersionId: string;
  items: EstimateVariantComparisonItem[];
};

function isVariant(item: EstimateVariantComparisonItem) {
  return Boolean(item.parent_version_id && item.variant_label);
}

export function VariantComparisonTable({
  currentVersionId,
  baseVersionId,
  items,
}: Readonly<VariantComparisonTableProps>) {
  const router = useRouter();
  const [promotingId, setPromotingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const handlePromote = useCallback(
    async (versionId: string) => {
      if (!versionId || promotingId) return;

      setActionError(null);
      setPromotingId(versionId);

      try {
        const promotedVersionId = await promoteEstimateVariant(versionId);
        router.push(`/dashboard/estimates/${promotedVersionId}`);
        router.refresh();
      } catch (error) {
        setActionError(userErrorMessage(error, "Une erreur est survenue."));
      } finally {
        setPromotingId(null);
      }
    },
    [promotingId, router]
  );

  // Only the version itself: there is nothing to compare, and nothing to say about it.
  if (!items.some(isVariant)) return null;
  const canPromoteOne = items.some((item) => isVariant(item) && item.status === "draft");
  return (
    <RegisterCard flush title="Variantes" fact={items.filter(isVariant).length}>
      {actionError ? <Alert variant="danger" className="mx-6 mb-4 w-auto">{actionError}</Alert> : null}
      <RegisterTableScroll label="Comparatif des variantes">
        <table className="register-table" data-register="synthese">
          <thead>
            <tr>
              <th data-sticky="start">Version</th>
              <th>Statut</th>
              <th data-figure>Lignes</th>
              <th data-figure>Total HT</th>
              <th data-figure>TVA</th>
              <th data-figure>Total TTC</th>
              {canPromoteOne ? <th><span className="sr-only">Action</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {
              const variant = isVariant(item);
              const currency = normalizeEstimateCurrency(item.currency) ?? "EUR";
              return (
                <tr key={item.id}>
                  <td data-sticky="start">
                    <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                      {variant ? `Variante ${item.variant_label} · V${item.version_number}` : `V${item.version_number}`}
                      {item.id === currentVersionId ? <Badge variant="outline" size="sm">Courante</Badge> : null}
                      {item.id === baseVersionId ? <Badge variant="outline" size="sm">Principale</Badge> : null}
                    </div>
                    {item.title ? <OneLine className="mt-1 text-xs text-muted-foreground">{item.title}</OneLine> : null}
                  </td>
                  <td><EstimateStatusBadge status={item.status} size="sm" /></td>
                  <td data-figure>{item.line_count}</td>
                  <td data-figure>{formatCurrency(item.total_ht_cents, currency)}</td>
                  <td data-figure>{formatCurrency(item.total_tax_cents, currency)}</td>
                  <td data-figure>{formatCurrency(item.total_ttc_cents, currency)}</td>
                  {canPromoteOne ? (
                    <td>
                      {variant && item.status === "draft" ? (
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          loading={promotingId === item.id}
                          disabled={Boolean(promotingId)}
                          onClick={() => void handlePromote(item.id)}
                        >
                          Promouvoir
                        </Button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </RegisterTableScroll>
    </RegisterCard>
  );
}
