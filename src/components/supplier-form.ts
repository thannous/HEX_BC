/** The supplier form, in the directory page and in the quick-create dialog. */
export type SupplierFormState = {
  name: string;
  address: string;
  city: string;
  postal_code: string;
  country: string;
  email: string;
  phone: string;
  contact_name: string;
  siret: string;
  vat_number: string;
  payment_terms: string;
};

export const EMPTY_SUPPLIER_FORM: SupplierFormState = {
  name: "",
  address: "",
  city: "",
  postal_code: "",
  country: "France",
  email: "",
  phone: "",
  contact_name: "",
  siret: "",
  vat_number: "",
  payment_terms: "",
};

/** The columns written: trimmed, null when left empty. */
export function supplierFormPayload(form: SupplierFormState) {
  return {
    name: form.name.trim(),
    address: form.address.trim() || null,
    city: form.city.trim() || null,
    postal_code: form.postal_code.trim() || null,
    country: form.country.trim() || null,
    email: form.email.trim() || null,
    phone: form.phone.trim() || null,
    contact_name: form.contact_name.trim() || null,
    siret: form.siret.trim() || null,
    vat_number: form.vat_number.trim() || null,
    payment_terms: form.payment_terms.trim() || null,
    is_active: true,
  };
}
