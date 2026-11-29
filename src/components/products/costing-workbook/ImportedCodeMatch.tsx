import Link from "next/link";
import { ExternalLinkIcon } from "lucide-react";

/**
 * A workbook row the catalogue recognised by the code an article was imported under, not by its reference: the
 * office gave that article another reference since. Every import of the code falls on that article (its rows count
 * « déjà au catalogue », its supplier references go to it) until an administrator forgets the code on its page.
 */
export function ImportedCodeMatch({ code, productId, reference, designation }: Readonly<{
  /** The workbook's code, as the row writes it. */
  code: string;
  productId: string;
  /** The article's current reference and designation. */
  reference: string | null;
  designation: string;
}>) {
  const article = [reference?.trim(), designation.trim()].filter(Boolean).join(" — ");
  return (
    <p className="text-xs text-muted-foreground">
      {`Reconnu par son code d’import « ${code} » : article `}
      <Link
        href={`/dashboard/products?${new URLSearchParams({ product_id: productId })}`}
        prefetch={false}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`« ${article} » (nouvel onglet)`}
        className="inline-flex items-center gap-1 font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {`« ${article} »`}
        <ExternalLinkIcon className="size-3" aria-hidden="true" />
      </Link>
    </p>
  );
}
