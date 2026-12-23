"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";

import { EstimateStatusBadge } from "@/components/estimates/EstimateStatusBadge";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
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

  return (
    <Card className="p-card">
      <section aria-labelledby="variant-comparison-title">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="variant-comparison-title" className="text-sm font-semibold text-foreground">
              Comparatif des variantes
            </h2>
            <p className="text-xs text-muted-foreground">
              HT, TVA, TTC et volume des lignes par version.
            </p>
          </div>
        </div>

        {actionError ? (
          <Alert variant="danger" className="mt-4">
            {actionError}
          </Alert>
        ) : null}

        <div
          className="table-scroll mt-4"
          role="region"
          aria-label="Comparatif des variantes"
          tabIndex={0}
        >
          <table className="data-table">
            <thead>
              <tr>
                <th>Version</th>
                <th>Statut</th>
                <th>Lignes</th>
                <th>Total HT</th>
                <th>TVA</th>
                <th>Total TTC</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <EmptyTableRow
                  colSpan={7}
                  variant="compact"
                  title="Aucune variante disponible."
                />
              ) : (
                items.map((item) => {
                  const variant = isVariant(item);
                  const isCurrent = item.id === currentVersionId;
                  const isBase = item.id === baseVersionId;
                  const canPromote = variant && item.status === "draft";
                  const isPromoting = promotingId === item.id;
                  const currency = normalizeEstimateCurrency(item.currency) ?? "EUR";

                  return (
                    <tr key={item.id}>
                      <td>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">
                            {variant
                              ? `Variante ${item.variant_label} · V${item.version_number}`
                              : `Version ${item.version_number}`}
                          </span>
                          {isCurrent ? (
                            <Badge variant="brand" size="sm">Courante</Badge>
                          ) : null}
                          {isBase ? (
                            <Badge variant="outline" size="sm">Principale</Badge>
                          ) : null}
                        </div>
                        {item.title ? (
                          <div className="mt-1 text-xs text-muted-foreground" title={item.title}>
                            {item.title}
                          </div>
                        ) : null}
                      </td>
                      <td>
                        <EstimateStatusBadge status={item.status} size="sm" />
                      </td>
                      <td className="tabular-nums">{item.line_count}</td>
                      <td className="tabular-nums">{formatCurrency(item.total_ht_cents, currency)}</td>
                      <td className="tabular-nums">{formatCurrency(item.total_tax_cents, currency)}</td>
                      <td className="tabular-nums">{formatCurrency(item.total_ttc_cents, currency)}</td>
                      <td>
                        {canPromote ? (
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            loading={isPromoting}
                            disabled={Boolean(promotingId)}
                            onClick={() => void handlePromote(item.id)}
                          >
                            Promouvoir
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {variant ? "Statut non promouvable" : "-"}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </Card>
  );
}
