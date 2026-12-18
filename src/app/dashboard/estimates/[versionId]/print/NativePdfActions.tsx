import Link from "next/link";
import { DownloadIcon, EyeIcon, PrinterIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { writeEstimatePdfLayoutSearchParams, type EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";

type Props = { versionId: string; revision: number; layout?: EstimatePdfLayoutOptions };

function nativePdfUrl({ versionId, revision, layout }: Readonly<Props>) {
  const query = layout ? writeEstimatePdfLayoutSearchParams(layout) : new URLSearchParams();
  query.set("revision", String(revision));
  return `/dashboard/estimates/${versionId}/print/pdf?${query.toString()}`;
}

export function NativePdfPreview(props: Readonly<Required<Props>>) {
  return <iframe
    title="Aperçu du PDF"
    className="my-4 h-[78dvh] min-h-96 w-full rounded-card border border-border bg-surface"
    src={nativePdfUrl(props)}
  />;
}

export function NativePdfActions({ versionId, revision, layout }: Readonly<Props>) {
  const pdf = nativePdfUrl({ versionId, revision, layout });
  return <>
    <a className={buttonVariants({ variant: "primary", size: "md" })} href={pdf + "&download=1"}>
      <DownloadIcon aria-hidden="true" />Télécharger le PDF
    </a>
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
  </>;
}
