"use client";

import { useEffect, useState } from "react";

import Link from "next/link";
import { XIcon } from "lucide-react";

import { useConfirm } from "@/components/feedback/confirm-provider";
import { TEMPLATE_UNDO_WARNING, templateUndoSummary } from "@/components/products/costing-workbook/undo-summary";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { undoCatalogueImport } from "@/lib/catalogue/import-review-client";
import type { LatestTemplateImport } from "@/lib/catalogue/import-review-contract";
import { importedArticlesHref } from "@/lib/catalogue/imported-articles";
import { catalogueErrorMessage } from "@/lib/catalogue/supplier-items-client";

type Latest = NonNullable<LatestTemplateImport["item"]>;

/** The import whose banner the member dismissed, in this browser. */
const DISMISSED_KEY = "mergeone.products.template-import-banner.dismissed";

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function writeDismissed(batchId: string) {
  try {
    window.localStorage.setItem(DISMISSED_KEY, batchId);
  } catch {
    // Private browsing or blocked storage: the banner is hidden for this visit only.
  }
}

const count = (value: number) => value.toLocaleString("fr-FR");

/**
 * After an import of the products and prices template, what it brought and where to go next: its articles, those
 * without a reference price (the « Sans prix de référence » filter on this import), or its undo. Shown for the member's latest import still in place, until dismissed.
 */
export function TemplateImportBanner({ latest, onScreen = false, onUndone, onUndoFailed }: Readonly<{
  latest: Latest;
  /** The list already shows this import's articles: no link leads there again. */
  onScreen?: boolean;
  /** The import was undone: the summary to show, and the page to read again. */
  onUndone: (summary: string) => void | Promise<void>;
  onUndoFailed: (message: string) => void;
}>) {
  const confirm = useConfirm();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [undoing, setUndoing] = useState(false);
  useEffect(() => setDismissed(readDismissed()), []);

  if (dismissed === latest.id) return null;

  async function undo() {
    const confirmed = await confirm({
      title: "Annuler cet import de produits et tarifs ?",
      description: TEMPLATE_UNDO_WARNING,
      confirmLabel: "Annuler l’import",
      cancelLabel: "Garder l’import",
      tone: "danger",
    });
    if (!confirmed) return;
    setUndoing(true);
    try {
      await onUndone(templateUndoSummary(await undoCatalogueImport(latest.id)));
    } catch (failure) {
      onUndoFailed(catalogueErrorMessage(failure, "Cet import n’a pas pu être annulé."));
    } finally {
      setUndoing(false);
    }
  }

  const linkClass = "inline-flex items-center font-medium text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11";
  return (
    <section aria-label="Dernier import">
      <Alert
        variant="info"
        hideIcon
        role="none"
        action={(
          <IconButton
            label="Masquer"
            icon={<XIcon aria-hidden="true" />}
            onClick={() => {
              writeDismissed(latest.id);
              setDismissed(latest.id);
            }}
          />
        )}
      >
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="min-w-0 wrap-anywhere">
            <span className="font-semibold">
              {`${count(latest.imported)} ${latest.imported === 1 ? "article importé" : "articles importés"}`}
            </span>
            {latest.source_name ? <span className="text-muted-foreground">{` (${latest.source_name})`}</span> : null}
          </span>
          {onScreen ? null : <Link className={linkClass} href={importedArticlesHref(latest.id)}>Voir ces articles</Link>}
          {latest.without_price > 0 ? (
            <Link className={linkClass} href={importedArticlesHref(latest.id, { reference_price: "missing" })}>
              {`Compléter les ${count(latest.without_price)} sans prix`}
            </Link>
          ) : null}
          {latest.can_undo ? (
            <Button variant="link" size="sm" className="h-auto p-0 pointer-coarse:min-h-11" loading={undoing}
              onClick={() => void undo()}>
              Annuler l’import
            </Button>
          ) : null}
        </p>
      </Alert>
    </section>
  );
}
