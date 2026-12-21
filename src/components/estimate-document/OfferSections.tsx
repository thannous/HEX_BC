import { commercialBlocks, formatOfferDate, offerSections } from "@/lib/estimates/commercial-document-text";
import { offerTextFor, estimateAccordInstruction, ESTIMATE_CONDITIONS_PAGE_TITLE, ESTIMATE_SERVICE_LIMITS_TITLE } from "@/lib/estimates/document-copy";
import { BASIS_TITLE, displayReference } from "@/lib/estimates/offer-basis";

const band = "bg-brand-blue py-1 text-center text-xs font-bold text-white print-color-adjust";

export const ESTABLISHMENT_DATE_LABEL = "Date d'établissement";

export function OfferEstablishmentDate({ dateDevis }: { dateDevis: string }) {
  return <p>{ESTABLISHMENT_DATE_LABEL} <strong>{formatOfferDate(dateDevis)}</strong></p>;
}

export function OfferSummary({ templateA, limits, references, version, date, lots = [] }: {
  templateA?: boolean; limits: string; references: string[]; version: number; date: string | null; lots?: string[];
}) {
  const offerText = offerTextFor(templateA);
  const { summary, history } = offerSections(limits);
  return <section className="mb-5 wrap-anywhere text-sm">
    <h3 className={band}>{offerText("Résumé de l’offre et historique des versions")}</h3>
    <div className="mb-4 bg-surface-subtle p-3">
      {(summary.length ? summary : lots).map((item,i) => <p key={i}>• {offerText(item)}</p>)}
      {history.map((item,i) => <p key={i}>{offerText(item)}</p>)}
      <strong>Version {version}{date && ` du ${date}`}</strong>
    </div>
    {references.length > 0 && <>
      <h3 className={band}>{BASIS_TITLE}</h3>
      <ul>{references.map((name,i) => <li key={i} className="odd:bg-surface-subtle break-inside-avoid whitespace-pre-wrap px-2 py-0.5">{displayReference(name, offerText)}</li>)}</ul>
    </>}
  </section>;
}

export function OfferConditions({ templateA, limits, preliminary, newPage }: { templateA?: boolean; limits: string; preliminary: boolean; newPage: boolean }) {
  const offerText = offerTextFor(templateA);
  const blocks = commercialBlocks(offerSections(limits).body);
  return <section className={`mb-4 wrap-anywhere text-sm ${newPage ? "print:break-before-page" : ""}`}>
    <h2 className="mb-3 text-center text-xl font-bold uppercase">{preliminary ? "Précisions et limites" : ESTIMATE_CONDITIONS_PAGE_TITLE}</h2>
    {blocks.length > 0 && <h3 className={band}>{ESTIMATE_SERVICE_LIMITS_TITLE}</h3>}
    {blocks.map((block, i) => {
      if (block.kind === "heading") return <h4 key={i} className="mt-2 bg-surface-subtle text-center font-bold text-brand-blue">{offerText(block.text)}</h4>;
      if (block.kind === "rate") return <div key={i}>
        {blocks[i-1]?.kind !== "rate" && <div className="flex justify-between font-bold"><span>Intervention</span><span>Taux HT</span></div>}
        <div className="flex justify-between gap-3 border-b border-border"><span>{offerText(block.text)}</span><span>{offerText(block.amount)}</span></div>
      </div>;
      return <p key={i}>{block.kind === "bullet" && "• "}{offerText(block.text)}</p>;
    })}
  </section>;
}

export function OfferDelay({ templateA, limits }: { templateA?: boolean; limits: string }) {
  const offerText = offerTextFor(templateA);
  const { delay } = offerSections(limits);
  return delay ? <p className="text-center text-sm wrap-anywhere"><strong>{offerText("Délai d’exécution")}</strong><br />{offerText(delay)}</p> : null;
}

export function OfferAgreement({ templateA }: { templateA?: boolean }) {
  return <section className="border border-border text-sm">
    <h3 className="bg-orange-700 py-1 text-center font-bold text-white print-color-adjust">Bon pour accord du client</h3>
    <p className="bg-orange-50 p-2 text-orange-950">{estimateAccordInstruction(templateA)}</p>
    <p className="border-b border-border p-2">Nom / Société</p>
    <p className="border-b border-border p-2">Date</p>
    <p className="min-h-24 p-2">Cachet et signature</p>
  </section>;
}
