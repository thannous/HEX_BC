import type { ReactNode } from "react";
import Link from "next/link";
import { DownloadIcon, EyeIcon, PrinterIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { nativePdfUrl, type EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";

type Props = { versionId: string; revision: number; layout?: EstimatePdfLayoutOptions };
type Emphasis = "primary" | "outline";

export function NativePdfPreview(props: Readonly<Required<Props>>) {
  return <iframe
    title="Aperçu du PDF"
    className="my-4 h-[78dvh] min-h-96 w-full rounded-card border border-border bg-surface"
    src={nativePdfUrl(props)}
  />;
}

/**
 * `emphasis`: « primary » where the PDF is the page's action, « outline » beside another one. The ink action closes its
 * row, after `children`, the page's other actions.
 */
export function NativePdfActions({ versionId, revision, layout, emphasis = "primary", children }: Readonly<
  Props & { emphasis?: Emphasis; children?: ReactNode }
>) {
  const pdf = nativePdfUrl({ versionId, revision, layout });
  const download = (
    <a className={buttonVariants({ variant: emphasis, size: "md" })} href={pdf + "&download=1"}>
      <DownloadIcon aria-hidden="true" />Télécharger le PDF
    </a>
  );
  return <>
    {emphasis === "outline" ? download : null}
    {layout ? (
      <a className={buttonVariants({ variant: "outline", size: "md" })} href={pdf}
        target="_blank" rel="noopener noreferrer" title="Imprimer depuis le lecteur PDF dans un nouvel onglet">
        <PrinterIcon aria-hidden="true" />Imprimer
      </a>
    ) : (
      <Link className={buttonVariants({ variant: "outline", size: "md" })} href={`/dashboard/estimates/${versionId}/print`} prefetch={false}>
        <EyeIcon aria-hidden="true" />Aperçu
      </Link>
    )}
    {children}
    {emphasis === "primary" ? download : null}
  </>;
}

export function OfferReferencesLink({ projectId, versionId, number }: { projectId: string; versionId: string; number: number }) {
  return <Link className="text-primary underline" prefetch={false}
    href={`/dashboard/affaires/${projectId}?view=dossier&references=${versionId}&v=${number}#references-devis`}>
    Vérifier les références du devis
  </Link>;
}
