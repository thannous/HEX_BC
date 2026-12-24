"use client";

import Link from "next/link";
import { DownloadIcon, ExternalLinkIcon, EyeIcon, FileTextIcon, PlusIcon, ShoppingBagIcon } from "lucide-react";

import { isPreviewableType } from "@/components/DevisPreviewModal";
import { DevisUploader } from "@/components/DevisUploader";
import { FileTypeIcon } from "@/components/FileTypeIcon";
import { EmptyState } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { formatLotPrice, lineKindOf, signedLineAmount } from "@/lib/purchase-orders/order-lines";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatFileSize } from "@/lib/file-validation";
import { formatEUR } from "@/lib/money";
import { formatOrderQuantity } from "@/lib/purchase-orders/quantities";

import {
  type DevisItemRow,
  type LazyRows,
  type OrderItemRow,
  type PurchaseOrderListRow,
} from "./orders-model";

type OrderExpandedDetailsProps = {
  order: PurchaseOrderListRow;
  items: LazyRows<OrderItemRow> | undefined;
  devis: LazyRows<DevisItemRow> | undefined;
  isUploaderOpen: boolean;
  onOpenUploader: () => void;
  onCloseUploader: () => void;
  onUploadComplete: () => void;
  onPreview: (devis: DevisItemRow) => void;
};

function SectionHeading({ title, count }: { title: string; count?: number }) {
  return (
    <div className="flex items-baseline gap-2">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {count ? <span className="typo-meta">{count}</span> : null}
    </div>
  );
}

function OrderedItems({ items }: { items: LazyRows<OrderItemRow> | undefined }) {
  if (items === undefined || items === "loading") {
    return <LoadingState label="Chargement des articles…" className="py-4" />;
  }
  if (items === "error") {
    return <Alert variant="danger">Erreur lors du chargement des articles.</Alert>;
  }
  if (items.length === 0) {
    return (
      <EmptyState
        variant="compact"
        headingLevel={4}
        icon={<ShoppingBagIcon aria-hidden="true" />}
        title="Aucun article"
      />
    );
  }

  return (
    <RegisterTableScroll label="Articles commandés">
      <table className="register-table" data-register="atelier">
        <thead>
          <tr>
            <th scope="col">Désignation</th>
            <th scope="col" data-figure>Qté</th>
            <th scope="col">Unité</th>
            <th scope="col" data-figure>P.U. HT</th>
            <th scope="col" data-figure>Total HT</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td className="whitespace-normal">
                {item.designation?.trim() || item.reference?.trim() || <NotFilled label="Sans désignation" />}
              </td>
              <td data-figure>{formatOrderQuantity(item.quantity)}</td>
              <td>{item.unit || "Unité à confirmer"}</td>
              <td data-figure>
                {/* TI-691: a price given for a lot (« 3,42 € les 100 »), a discount subtracted; others as before. */}
                {lineKindOf(item.line_kind) === "discount"
                  ? formatEUR(signedLineAmount(item.unit_price_ht_cents, "discount"))
                  : formatLotPrice(item.unit_price_ht_cents, item.price_per)}
                {/* The column before already gives the unit: only another one, or none, is said here. */}
                {(item.price_per ?? 1) > 1 || (item.price_unit && item.price_unit === item.unit) ? null : (
                  <p className="font-sans text-xs text-muted-foreground">
                    {item.price_unit ? `par ${item.price_unit}` : "Unité du prix à confirmer"}
                  </p>
                )}
              </td>
              <td data-figure>{formatEUR(item.line_total_ht_cents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}

function AttachedDevis({
  devis,
  canAdd,
  onPreview,
}: {
  devis: LazyRows<DevisItemRow> | undefined;
  /** « Ajouter un document » stands above: an empty list needs no sentence. */
  canAdd: boolean;
  onPreview: (devis: DevisItemRow) => void;
}) {
  if (devis === undefined || devis === "loading") {
    return <LoadingState label="Chargement des documents…" className="py-4" />;
  }
  if (devis === "error") {
    return <Alert variant="danger">Erreur lors du chargement des documents.</Alert>;
  }
  if (devis.length === 0) {
    return canAdd ? null : (
      <EmptyState
        variant="compact"
        headingLevel={4}
        icon={<FileTextIcon aria-hidden="true" />}
        title="Aucun document joint"
      />
    );
  }

  return (
    <ul className="divide-y divide-border-subtle" aria-label="Documents joints">
      {devis.map((item) => (
        <li
          key={item.id}
          className="flex flex-wrap items-center gap-4 py-2"
        >
          <FileTypeIcon mimeType={item.mimeType} filename={item.originalFilename} className="!h-10 !w-10 !rounded-control" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-foreground">{item.name}</p>
            <p className="mt-1 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
              {item.originalFilename.trim() !== item.name.trim() ? (
                <>
                  <span className="truncate font-mono">{item.originalFilename}</span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span className="shrink-0">{formatFileSize(item.fileSizeBytes)}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            {isPreviewableType(item.mimeType, item.originalFilename) ? (
              <Button
                variant="ghost"
                size="sm"
                leftIcon={<EyeIcon aria-hidden="true" />}
                onClick={() => onPreview(item)}
                disabled={!item.downloadUrl}
                aria-label={`Aperçu de ${item.name}`}
              >
                Aperçu
              </Button>
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              leftIcon={<DownloadIcon aria-hidden="true" />}
              onClick={() => {
                if (item.downloadUrl) {
                  window.open(item.downloadUrl, "_blank", "noopener,noreferrer");
                }
              }}
              disabled={!item.downloadUrl}
              aria-label={`Télécharger ${item.name}`}
            >
              Télécharger
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Ordered lines and attached supplier quotes of an expanded order row. */
export function OrderExpandedDetails({
  order,
  items,
  devis,
  isUploaderOpen,
  onOpenUploader,
  onCloseUploader,
  onUploadComplete,
  onPreview,
}: OrderExpandedDetailsProps) {
  const itemCount = Array.isArray(items) ? items.length : 0;

  return (
    <div className="space-y-4">
      <div className="space-y-4">
        <SectionHeading title="Articles commandés" count={itemCount} />
        <OrderedItems items={items} />
      </div>

      <div className="space-y-4 border-t border-border pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SectionHeading title="Documents joints" count={order.devis_count} />
          <Link
            href={`/dashboard/orders/${order.id}`}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
            aria-label={`Gérer les documents du bon ${order.reference}`}
          >
            <ExternalLinkIcon aria-hidden="true" />
            Gérer
          </Link>
        </div>

        {order.status === "draft" ? (
          isUploaderOpen ? (
            <div>
              <div className="mb-4 flex justify-end">
                <Button variant="ghost" size="sm" onClick={onCloseUploader}>
                  Fermer
                </Button>
              </div>
              <DevisUploader orderId={order.id} canManage onUploadComplete={onUploadComplete} />
            </div>
          ) : (
            <Button variant="outline" size="md" leftIcon={<PlusIcon aria-hidden="true" />} onClick={onOpenUploader}>
              Ajouter un document
            </Button>
          )
        ) : null}

        <AttachedDevis devis={devis} canAdd={order.status === "draft"} onPreview={onPreview} />
      </div>
    </div>
  );
}
