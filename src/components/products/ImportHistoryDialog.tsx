"use client";

import { ImportBatchesPanel, useImportBatches } from "@/components/products/costing-workbook/ImportBatchesPanel";
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

/**
 * The recent imports of the catalogue (costing workbook, products and prices template) from the Produits page:
 * the same list and actions as the workbook import screen, including the undo of an import.
 */
export function ImportHistoryDialog({ open, onOpenChange, onChanged }: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Articles were removed or restored: the page reads the catalogue again. */
  onChanged: () => void | Promise<void>;
}>) {
  const batches = useImportBatches({ refreshKey: 0, onChanged });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="xl">
        <DialogHeader>
          <DialogTitle>Historique des imports</DialogTitle>
        </DialogHeader>
        {/* A link of the list leads to the catalogue or a review screen: the history has done its job. */}
        <DialogBody onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("a[href]")) onOpenChange(false);
        }}>
          {batches.page && !batches.page.items.length && !batches.loadError ? (
            <p className="text-sm text-muted-foreground">Aucun import pour le moment.</p>
          ) : null}
          <ImportBatchesPanel bare batches={batches} draftsHref="/dashboard/products?catalogue_status=draft" />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
