type BusinessDocumentAddress = { street: string; postalCode: string; city: string };

/**
 * Entreprise imprimée : la configuration courante (`COMPANY_INFO`) par défaut, ou celle que la copie
 * émise d'un devis a figée (contrat client ; revue Codex de 3d78d662).
 */
export type BusinessDocumentCompany = {
  name?: string;
  logo?: string;
  tagline?: string;
  address: BusinessDocumentAddress;
  registeredOffice: BusinessDocumentAddress;
  phone: { landline: string; mobile: string };
  legal: { siret: string; vat: string };
};

/** Use only the issuer's public details from the document, never the client's address. */
export function estimateCoverContact(company: BusinessDocumentCompany) {
  const addressLine = ({ street, postalCode, city }: BusinessDocumentAddress) =>
    [street, postalCode, city].map(part => part.trim()).filter(Boolean).join(" ");
  const landline = company.phone.landline.trim();
  const mobile = company.phone.mobile.trim();
  return {
    // Without a logo the name is already the wordmark on the left.
    name: company.logo ? company.name : undefined,
    address: addressLine(company.address) || addressLine(company.registeredOffice),
    phone: [landline && `Tél. ${landline}`, mobile && `Mob. ${mobile}`]
      .filter(Boolean).join(" · "),
  };
}

export function estimateFooterLines(company: BusinessDocumentCompany) {
  const { address, registeredOffice, legal, phone } = company;
  const office = [registeredOffice.street, registeredOffice.postalCode, registeredOffice.city].filter(Boolean).join(" ");
  const site = [address.street, address.postalCode, address.city].filter(Boolean).join(" ");
  return [
    [company.name, site !== office && site, phone.landline, phone.mobile].filter(Boolean).join(" · "),
    office && "Siège social : " + office,
    [legal.siret && "SIRET " + legal.siret, legal.vat && "TVA " + legal.vat, company.logo !== undefined && company.tagline]
      .filter(Boolean).join(" · "),
  ].filter(Boolean);
}
