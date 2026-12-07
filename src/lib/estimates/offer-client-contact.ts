import type { OfferClientContact, OfferProject } from "@/lib/estimates/offer-contract-core";

/**
 * TI-768 : l'interlocuteur de l'affaire tel que l'offre le fige, construit depuis l'affaire vivante exactement comme
 * `public.capture_estimate_offer_identity` (migration 20261207173715) : la publication compare les deux copies
 * (OFFER_CLIENT_IDENTITY_MISMATCH).
 *
 * - `name` = « prénom nom », chaque suite d'espaces devenue une espace, puis rogné ; les trois autres champs rognés,
 *   vides → null.
 * - La classe d'espaces est celle de `public.estimate_offer_trim` (U+0009 à U+000D, U+0020, U+00A0, U+1680,
 *   U+2000 à U+200A, U+2028, U+2029, U+202F, U+205F, U+3000, U+FEFF), qui est exactement celle de
 *   `String.prototype.trim` et de `\s` en JavaScript.
 * - Pas d'interlocuteur (ou un nom vide) : pas de clé.
 */

/** Colonnes de l'interlocuteur lues avec l'affaire (`estimate_projects`), par sa clé composite. */
export const OFFER_CLIENT_CONTACT_EMBED =
  "customer_contact:customer_contacts!estimate_projects_customer_contact_fkey(first_name, last_name, job_title, phone, email)";

export type OfferClientContactRow = {
  first_name: string | null;
  last_name: string;
  job_title: string | null;
  phone: string | null;
  email: string | null;
};

const OFFER_WHITESPACE_RUN = /[\t-\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+/g;

function trimmedOrNull(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** L'embarqué de PostgREST : un objet, un tableau d'un élément ou rien. */
export function embeddedOfferClientContact(
  value: OfferClientContactRow | OfferClientContactRow[] | null | undefined,
): OfferClientContactRow | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function offerClientContactOf(row: OfferClientContactRow | null | undefined): OfferClientContact | null {
  if (!row) return null;
  const name = [row.first_name, row.last_name].filter((part) => part !== null && part !== undefined).join(" ")
    .replace(OFFER_WHITESPACE_RUN, " ").trim();
  if (!name) return null;
  return { name, jobTitle: trimmedOrNull(row.job_title), phone: trimmedOrNull(row.phone), email: trimmedOrNull(row.email) };
}

/** Les lignes que le bloc « Client » du devis imprime sous le nom du client, chacune seulement si elle est renseignée. */
export function offerClientContactLines(contact: OfferClientContact | null | undefined): string[] {
  if (!contact) return [];
  return [
    `À l'attention de ${contact.name}`,
    ...(contact.jobTitle ? [contact.jobTitle] : []),
    ...(contact.phone ? [`Tél. ${contact.phone}`] : []),
    ...(contact.email ? [contact.email] : []),
  ];
}

/** Le bloc `project` avec l'interlocuteur quand il y en a un ; sans la clé sinon (jamais `undefined`). */
export function withOfferClientContact(
  project: Omit<OfferProject, "clientContact">,
  row: OfferClientContactRow | null | undefined,
): OfferProject {
  const contact = offerClientContactOf(row);
  return contact ? { ...project, clientContact: contact } : { ...project };
}
