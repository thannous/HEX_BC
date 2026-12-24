import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";

/** The delivery site form, in the directory page and in the quick-create dialog. */
export type DeliverySiteFormState = {
  name: string;
  project_code: string;
  address: string;
  city: string;
  postal_code: string;
  contact_name: string;
  contact_phone: string;
};

export const EMPTY_DELIVERY_SITE_FORM: DeliverySiteFormState = {
  name: "",
  project_code: "",
  address: "",
  city: "",
  postal_code: "",
  contact_name: "",
  contact_phone: "",
};

/** The columns written: trimmed, null when left empty. Not is_active: correcting an archived site must not restore it. */
export function deliverySiteFormPayload(form: DeliverySiteFormState) {
  return {
    name: form.name.trim(),
    project_code: form.project_code.trim() || null,
    address: form.address.trim() || null,
    city: form.city.trim() || null,
    postal_code: form.postal_code.trim() || null,
    contact_name: form.contact_name.trim() || null,
    contact_phone: form.contact_phone.trim() || null,
  };
}

type KnownSite = { name: string; project_code: string | null; is_active: boolean };

/**
 * Why a site was not saved. The code projet is its only unique value (23505), archived sites included: `knownSites`,
 * when the screen has read them, names the one that holds it.
 */
export function deliverySiteSaveError(
  error: { code?: string; message: string },
  projectCode: string | null,
  knownSites: readonly KnownSite[] = [],
) {
  if (error.code !== "23505") return userErrorMessage(error, "Le chantier n’a pas pu être enregistré.", OUTCOME_UNKNOWN_MESSAGE);
  const holder = knownSites.find((site) => site.project_code === projectCode);
  if (!holder) return `Le code projet « ${projectCode} » est déjà utilisé par un autre chantier, actif ou archivé.`;
  return holder.is_active
    ? `Le code projet « ${projectCode} » est déjà utilisé par le chantier « ${holder.name} ».`
    : `Le code projet « ${projectCode} » est celui du chantier archivé « ${holder.name} ». Restaurez ce chantier ou choisissez un autre code.`;
}
