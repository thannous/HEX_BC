import type { ClientMailPreparation } from "./contracts";
import type { ClientMailField } from "./template";

/** A value the texts ask for and the version does not have: what it is, and where it is filled (null: nowhere here). */
export type ClientMailFix = { field: ClientMailField; label: string; href: string | null };

/** Read from the issued copy: changing the affaire, the profile or the company no longer changes them. */
const FROZEN_WHEN_ISSUED: ReadonlySet<ClientMailField> = new Set([
  "nom du contact", "prénom du contact", "client", "affaire", "numéro de devis",
  "émetteur", "fonction émetteur", "téléphone émetteur", "e-mail émetteur", "entreprise",
]);

/**
 * Where each missing value is filled, in the member's words. A value frozen by an issued version has no link, nor one
 * only an admin can change for a member who is not; an issuer who is someone else is named, not « Votre ».
 */
export function clientMailFixes(
  missing: readonly ClientMailField[],
  preparation: Pick<ClientMailPreparation, "affaire" | "contact" | "issuer" | "version"> & { templates: Pick<ClientMailPreparation["templates"], "can_edit_company"> },
): ClientMailFix[] {
  const issued = preparation.version.status !== "draft";
  const affaire = `/dashboard/affaires/${preparation.affaire.id}`;
  const admin = preparation.templates.can_edit_company;
  const own = preparation.issuer.isCaller;
  const profile = own ? "/dashboard/profile" : null;
  const contactMissing = preparation.contact === null;
  const describe = (field: ClientMailField): Omit<ClientMailFix, "field"> | null => {
    switch (field) {
      case "civilité":
        return contactMissing ? { label: "Interlocuteur", href: affaire } : { label: "Civilité de l’interlocuteur", href: affaire };
      case "nom du contact":
        return contactMissing ? { label: "Interlocuteur", href: affaire } : { label: "Nom de l’interlocuteur", href: affaire };
      case "prénom du contact":
        return contactMissing ? { label: "Interlocuteur", href: affaire } : { label: "Prénom de l’interlocuteur", href: affaire };
      case "client":
        return { label: "Client", href: affaire };
      case "objet des travaux":
        return { label: "Lot de l’affaire", href: affaire };
      case "numéro de devis":
        return { label: "Numéro de devis", href: admin ? "/dashboard/admin/nomenclature" : null };
      case "émetteur":
        return { label: own ? "Votre nom" : "Nom de l’émetteur", href: profile };
      case "fonction émetteur":
        return { label: own ? "Votre fonction" : "Fonction de l’émetteur", href: profile };
      case "téléphone émetteur":
        return { label: own ? "Votre téléphone" : "Téléphone de l’émetteur", href: profile };
      case "e-mail émetteur":
        return { label: own ? "Votre e-mail professionnel" : "E-mail de l’émetteur", href: profile };
      case "entreprise":
        return { label: "Nom de l’entreprise", href: admin ? "/dashboard/orders/templates?identite=1#identite" : null };
      default:
        return null;
    }
  };
  const fixes = missing.flatMap((field): ClientMailFix[] => {
    const fix = describe(field);
    return fix ? [{ field, ...fix }] : [];
  });

  const seen = new Set<string>();
  return fixes
    .map((fix) => (issued && FROZEN_WHEN_ISSUED.has(fix.field) ? { ...fix, href: null } : fix))
    .filter((fix) => (seen.has(fix.label) ? false : (seen.add(fix.label), true)));
}
