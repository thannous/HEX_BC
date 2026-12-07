"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { affaireOwnerFilter } from "@/lib/affaires/access-server";
import {
  getCurrentMembershipOrThrow,
} from "@/lib/affaires/import-flow-server";
import { affaireSiteContactsSchema, readAffaireSiteContacts } from "@/lib/affaires/site-contacts";
import { ensureEngineerOrAdmin } from "@/lib/auth/engineer-or-admin";
import {
  AFFAIRE_CUSTOMER_CONTACT_EMBED,
  assertCustomerLink,
  customerErrorMessage,
  toAffaireCustomerContact,
  type AffaireCustomerContactRow,
} from "@/lib/customers/repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toNonEmptyString } from "@/lib/value-guards";

const updateAffaireProjectMetadataSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  projectName: z.string().trim().min(1, "Nom projet requis.").max(200),
  clientName: z.string().trim().max(200).nullable().optional(),
  siteAddress: z.string().trim().max(1000).nullable().optional(),
  reference: z.string().trim().max(200).nullable().optional(),
  /** The people to call on site (TI-691); left out, they are left alone. */
  siteContacts: affaireSiteContactsSchema.optional(),
  /**
   * TI-768: the fiche client. A fiche wins over clientName (the database sets the affaire's client to its name); null
   * unlinks and keeps clientName as free text; left out (with customerContactId), the link is left alone.
   */
  customerId: z.string().uuid("Fiche client invalide.").nullable().optional(),
  /**
   * TI-768: the interlocutor, one of the fiche's contacts. With a customerId, left out means none; alone, it changes
   * the interlocutor of the affaire's current fiche (the database refuses one of another fiche).
   */
  customerContactId: z.string().uuid("Interlocuteur invalide.").nullable().optional(),
});

export type UpdateAffaireProjectMetadataInput = z.infer<
  typeof updateAffaireProjectMetadataSchema
>;

type CustomerLinkColumns = { customer_id?: string | null; customer_contact_id?: string | null };

const RETURNED_COLUMNS = `id, name, client_name, reference, site_address, site_contacts, customer_id, customer_contact_id, customer:customers!estimate_projects_customer_fkey(id, name), ${AFFAIRE_CUSTOMER_CONTACT_EMBED}`;

type ReturnedProject = {
  id: string;
  name: string;
  client_name: string | null;
  reference: string | null;
  site_address: string | null;
  site_contacts: unknown;
  customer_id?: string | null;
  customer_contact_id?: string | null;
  customer?: { id: string; name: string } | { id: string; name: string }[] | null;
  customer_contact?: AffaireCustomerContactRow | AffaireCustomerContactRow[] | null;
};

/** TI-768: the link columns the save writes, or none when the fiche leaves the link alone. */
async function customerLinkColumns(
  scope: Parameters<typeof assertCustomerLink>[0],
  customerId: string | null | undefined,
  customerContactId: string | null | undefined,
): Promise<CustomerLinkColumns> {
  if (customerId === null) {
    if (customerContactId) throw new Error("Un interlocuteur se choisit avec sa fiche client.");
    return { customer_id: null, customer_contact_id: null };
  }
  if (customerId !== undefined) {
    const contactId = customerContactId ?? null;
    await assertCustomerLink(scope, customerId, contactId);
    return { customer_id: customerId, customer_contact_id: contactId };
  }
  return customerContactId === undefined ? {} : { customer_contact_id: customerContactId };
}

export async function updateAffaireProjectMetadataAction(
  input: UpdateAffaireProjectMetadataInput
) {
  const parsed = updateAffaireProjectMetadataSchema.parse(input);
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new Error("Authentification requise.");
  }

  const membership = await getCurrentMembershipOrThrow(supabase, user.id);
  ensureEngineerOrAdmin(membership.role);
  const owner = affaireOwnerFilter({ userId: user.id, tenantRole: membership.role }, "write");
  const link = await customerLinkColumns(
    { supabase, tenantId: membership.tenant_id }, parsed.customerId, parsed.customerContactId);

  let query = supabase
    .from("estimate_projects")
    .update({
      name: parsed.projectName.trim(),
      // A linked affaire's client is its fiche's name, which the database sets.
      ...(link.customer_id ? {} : { client_name: toNonEmptyString(parsed.clientName) }),
      reference: toNonEmptyString(parsed.reference),
      ...(parsed.siteAddress !== undefined
        ? { site_address: toNonEmptyString(parsed.siteAddress) }
        : {}),
      ...(parsed.siteContacts !== undefined ? { site_contacts: parsed.siteContacts } : {}),
      ...link,
    })
    .eq("id", parsed.projectId)
    .eq("tenant_id", membership.tenant_id)
    .eq("is_archived", false);

  if (owner) {
    query = query.eq("user_id", owner);
  }

  const { data: row, error } = await query
    .select(RETURNED_COLUMNS)
    .maybeSingle();

  if (error) {
    // TI-768: a fiche or an interlocutor that the database refuses is said in French; anything else as before.
    const fallback = "Impossible de mettre à jour les informations affaire.";
    const aboutCustomer = `${error.message ?? ""} ${error.details ?? ""}`.includes("customer");
    throw new Error(aboutCustomer ? customerErrorMessage(error, fallback) : fallback);
  }

  if (!row) {
    throw new Error("Affaire introuvable ou non autorisee.");
  }
  const data = row as unknown as ReturnedProject;
  const customer = Array.isArray(data.customer) ? data.customer[0] ?? null : data.customer ?? null;

  revalidatePath("/dashboard/affaires");
  revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
  revalidatePath("/dashboard/estimates");

  return {
    projectId: data.id,
    projectName: data.name,
    clientName: data.client_name,
    siteAddress: data.site_address,
    reference: data.reference,
    siteContacts: readAffaireSiteContacts(data.site_contacts),
    customerId: data.customer_id ?? null,
    customerContactId: data.customer_contact_id ?? null,
    customer: customer ? { id: customer.id, name: customer.name } : null,
    customerContact: toAffaireCustomerContact(data.customer_contact),
  };
}
