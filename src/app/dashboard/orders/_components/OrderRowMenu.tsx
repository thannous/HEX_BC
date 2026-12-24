"use client";

import { ArrowRightLeftIcon, DownloadIcon, TrashIcon } from "lucide-react";

import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";

import type { PurchaseOrderListRow } from "./orders-model";

type OrderRowMenuProps = {
  order: Pick<PurchaseOrderListRow, "id" | "reference" | "status">;
  isDownloading: boolean;
  onDownloadZip: () => void;
  onChangeStatus: () => void;
  onDelete: () => void;
};

/** Secondary actions of an order (keyboard menu): ZIP export, status change, draft deletion. */
export function OrderRowMenu({ order, isDownloading, onDownloadZip, onChangeStatus, onDelete }: OrderRowMenuProps) {
  return (
    <RowActionsMenu
      label={`Actions du bon ${order.reference}`}
      actions={[
        {
          label: isDownloading ? "Téléchargement…" : "Télécharger le ZIP",
          icon: <DownloadIcon />,
          disabled: isDownloading,
          onSelect: onDownloadZip,
        },
        { label: "Changer le statut…", icon: <ArrowRightLeftIcon />, onSelect: onChangeStatus },
        order.status === "draft" && { label: "Supprimer", icon: <TrashIcon />, destructive: true, onSelect: onDelete },
      ]}
    />
  );
}
