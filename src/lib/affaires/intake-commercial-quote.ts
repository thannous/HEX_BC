/** Shared by intake, Decisions and the takeoff assistant. */
export const COMMERCIAL_QUOTE_INSTRUCTIONS = [
  "Lis d’abord le titre et les champs de la couverture. Ils priment sur le nom du fichier et les tableaux de prix des pages suivantes.",
  "Une proposition commerciale, une offre de prix ou un devis adressé à un client relève de commercial_quote. Cherche notamment Référence devis, Informations de l’offre, émetteur et durée de validité.",
  "Un tableau de quantités et de prix ne suffit pas pour dpgf. Réserve dpgf à une décomposition du prix global et forfaitaire et bpu_dqe à un bordereau ou un détail quantitatif estimatif.",
  "Une simple mention de devis dans une autre pièce ne suffit pas. Ne présume jamais de l’acceptation du client.",
].join(" ");

function normalized(text: string) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

const offerTitle = /\b(?:(?:proposition|offre) commerciale|offre de prix)\b/;
const quoteReference = /\b(?:ref(?:erence)? (?:du )?devis|(?:numero|n) (?:du )?devis|devis (?:numero|n|no|ref(?:erence)?))\b/;
const priceSchedule = /\b(?:dpgf|decomposition (?:du |de )?prix global|bpu|dqe|bordereau (?:des? )?prix|(?:devis|detail) quantitatif)\b/;
const requestForOffer = /\b(?:reglement (?:de |de la )?consultation|demande (?:de devis|d offre|de prix)|(?:joindre|fournir|remettre|transmettre) (?:une|la|votre|un|le))\b/;

/** Require independent signals on the same cover. A mere mention in a price schedule is insufficient. */
export function hasCommercialQuoteCover(text: string) {
  const cover = normalized(text.slice(0, 6000));
  const title = cover.search(offerTitle);
  const reference = cover.search(quoteReference);
  const schedule = cover.search(priceSchedule);
  const first = title >= 0 ? title : reference;
  if (first < 0 || (schedule >= 0 && schedule <= first)) return false;
  if (requestForOffer.test(cover.slice(0, first))) return false;
  const offerDetails = /\binformations? (?:de |sur )?l offre\b/.test(cover);
  // PDF drawing order can put the heading last. For a late title require
  // all three explicit fields, with no competing schedule or request.
  if (first > 1800) {
    return title >= 0 && reference >= 0 && offerDetails && schedule < 0 && !requestForOffer.test(cover);
  }
  const offer = offerDetails || /\b(?:validite de l offre|valable jusqu au|duree de validite)\b/.test(cover);
  return (title >= 0 && (reference >= 0 || offer)) ||
    (reference >= 0 && offer && /\b(?:client|destinataire|emetteur|date d emission)\b/.test(cover));
}

export function namesCommercialQuote(value: string) {
  const name = normalized(value);
  return !priceSchedule.test(name) && (name.search(offerTitle) === 0 || /^devis\b/.test(name));
}

export function conflictsWithQuoteNature(text: string) {
  const header = normalized(text.slice(0, 1800));
  return priceSchedule.test(header) || requestForOffer.test(header);
}

export function canBeCommercialQuote(kind: string) {
  return ["dpgf", "bpu_dqe", "annexes", "a_classer"].includes(kind);
}
