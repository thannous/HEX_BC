import Link from "next/link";
import { XIcon } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { IconButton } from "@/components/ui/icon-button";
import type { LatestTemplateImport } from "@/lib/catalogue/import-review-contract";
import { importedArticlesHref } from "@/lib/catalogue/imported-articles";

const count = (value: number) => value.toLocaleString("fr-FR");

/**
 * On the way back from an import of the products and prices template: what it brought and where to go next, its articles
 * or those without a reference price (the « Sans prix de référence » filter on this import). Its undo, and this import
 * again later, are in the history of the imports (« Plus »).
 */
export function TemplateImportBanner({ latest, onClose }: Readonly<{
  latest: NonNullable<LatestTemplateImport["item"]>;
  onClose: () => void;
}>) {
  const linkClass = "inline-flex items-center font-medium text-primary underline-offset-4 hover:underline pointer-coarse:min-h-11";
  return (
    <section aria-label="Dernier import">
      <Alert
        variant="info"
        hideIcon
        role="none"
        action={<IconButton label="Masquer" icon={<XIcon aria-hidden="true" />} onClick={onClose} />}
      >
        <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="min-w-0 wrap-anywhere">
            <span className="font-semibold">
              {`${count(latest.imported)} ${latest.imported === 1 ? "article importé" : "articles importés"}`}
            </span>
            {latest.source_name ? <span className="text-muted-foreground">{` (${latest.source_name})`}</span> : null}
          </span>
          <Link className={linkClass} href={importedArticlesHref(latest.id)}>Voir ces articles</Link>
          {latest.without_price > 0 ? (
            <Link className={linkClass} href={importedArticlesHref(latest.id, { reference_price: "missing" })}>
              {`Compléter les ${count(latest.without_price)} sans prix`}
            </Link>
          ) : null}
        </p>
      </Alert>
    </section>
  );
}
