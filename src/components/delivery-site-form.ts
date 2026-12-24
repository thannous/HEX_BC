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
