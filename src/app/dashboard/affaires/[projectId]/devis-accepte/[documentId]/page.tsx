import Link from "next/link";
import { notFound } from "next/navigation";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { AcceptedQuoteReview } from "@/components/affaires/AcceptedQuoteReview";
import { QuoteNoteList, QuoteNoteSections } from "@/components/affaires/QuoteNoteList";
import { prepareQuote } from "@/lib/affaires/accepted-quote-server";
import { quoteAmount } from "@/lib/affaires/accepted-quote";
import { groupQuoteNotes } from "@/lib/affaires/accepted-quote-notes";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { ApiError } from "@/lib/http/api-error";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";

export default async function AcceptedQuotePage({ params }: {
  params: Promise<{ projectId: string; documentId: string }>;
}) {
  const { projectId, documentId } = await params;
  if (!isAffaireId(projectId) || !isAffaireId(documentId)) notFound();
  const dossier = affaireSectionHref(projectId, "dossier");
  const result = await prepareQuote(projectId, documentId).catch(error => {
    if (error instanceof ApiError && error.status < 500) return { error: error.message };
    throw error;
  });
  if ("error" in result) return <div className="journey-page">
    <p role="alert">{result.error}</p><Link className="underline" href={dossier}>Retour au dossier</Link>
  </div>;
  const { project, frozen, review } = result;
  const currency = normalizeEstimateCurrency(frozen?.currency);
  const plans = `/dashboard/affaires/${projectId}/plans`;
  const notes = groupQuoteNotes(frozen?.lines[0].scopeNotes ?? [], frozen?.lines ?? []);
  const pdfHref = affaireIntakeFileUrl(projectId, documentId, "preview");
  return <div className="journey-page">
    <AffairePageHead projectId={projectId} projectName={project.name} title="Devis accepté"
      parents={[{ label: "Dossier", href: dossier }]} />
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2 className="break-all font-semibold">{frozen?.file_name ?? review?.fileName}</h2>
      {!frozen && !/\.pdf$/i.test(review.fileName) && <a className="text-sm text-primary underline" target="_blank" rel="noopener noreferrer"
        href={affaireIntakeFileUrl(projectId, documentId, "preview") + (/\.pdf$/i.test(review.fileName) ? "" : "?download=1")}>
        Consulter l’original
      </a>}
    </div>
    {review && <AcceptedQuoteReview key={`${documentId}:${review.updatedAt}:${review.sha256}`} projectId={projectId}
      documentId={documentId} review={review} />}
    {frozen && currency && <>
      <section className="grid gap-4 rounded-card border bg-surface p-4">
        <h2 className="font-semibold text-success">Référence figée · {formatCurrency(frozen.total_ht_cents, currency)} HT</h2>
        {frozen.discountCents > 0 && <p>Remise globale HT de {formatCurrency(frozen.discountCents, currency)} déduite du total des postes. Les écarts seront valorisés aux prix unitaires avant remise.</p>}
        {result.plansEnabled ? <>
        <p>Choisissez les plans qui ont servi au devis et le jeu d’exécution. Confirmez les indices de référence avant de relever les écarts.</p>
        <div className="flex flex-wrap items-center gap-4">
          <Link className="rounded-control bg-action-primary px-4 py-2 text-sm font-semibold text-action-primary-foreground"
            href={`${plans}/comparer?devis=${frozen.id}`}>Comparer les jeux de plans</Link>
          <Link className="text-sm text-primary underline" href={plans}>Ajouter ou organiser les plans</Link>
        </div>
        </> : <p>La comparaison des plans est désactivée pour cette entreprise.</p>}
      </section>
      {frozen.lines[0].scopeReview?.map(item => <p key={item.source} className="break-words text-sm">
        {item.source} · {item.text} · {item.target === null ? `Hors prestation · ${item.reason}` : `Poste ${item.target + 1}`}
      </p>)}
      {notes.bySection.size > 0 && <section className="grid gap-4 rounded-card border bg-surface p-4">
        <h2 className="font-semibold">Notes de périmètre hors total HT</h2>
        <QuoteNoteSections groups={notes.bySection} pdfHref={pdfHref} />
      </section>}
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm tabular-nums">
          <caption className="py-2 text-left">Postes vendus · {frozen.sha256.slice(0, 8)} · validation du {new Date(frozen.confirmed_at).toLocaleDateString("fr-FR", { timeZone: "Europe/Paris" })}</caption>
          <thead><tr>{["Source", "Poste", "Unité", "Quantité", "PU HT", "Total HT"].map(title => <th className="p-2" key={title}>{title}</th>)}</tr></thead>
          <tbody>{frozen.lines.map((line, index) => <tr key={line.id} className="border-t align-top">
            <td className="p-2 text-muted-foreground">{line.source}</td><th scope="row" className="p-2">
              {index + 1} · {line.title}
              {notes.byPost.has(line.source) && <QuoteNoteList notes={notes.byPost.get(line.source)!} pdfHref={pdfHref} />}
            </th>
            <td className="p-2">{line.unit}</td><td className="p-2">{line.quantity.toLocaleString("fr-FR")}</td>
            <td className="p-2">{formatCurrency(line.priceCents, currency)}</td><td className="p-2">{formatCurrency(quoteAmount(line)!, currency)}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </div>;
}
