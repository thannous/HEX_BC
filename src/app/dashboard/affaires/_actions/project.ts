"use server";

import { readTender, tenderFields, tenderColumns, type ProjectType } from "@/lib/affaires/tender-details";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { readRolePolicy } from "@/lib/auth/role-policy-server";
import { affaireOwnerFilter } from "@/lib/affaires/access-server";
import {
  getCurrentMembershipOrThrow,
} from "@/lib/affaires/import-flow-server";
import { affaireSiteContactsSchema, readAffaireSiteContacts } from "@/lib/affaires/site-contacts";
import type { AffaireCustomerContact } from "@/lib/customers/contracts";
import {
  AFFAIRE_CUSTOMER_CONTACT_EMBED,
  assertCustomerLink,
  customerErrorMessage,
  CustomerRecordError,
  toAffaireCustomerContact,
  type AffaireCustomerContactRow,
} from "@/lib/customers/repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { toNonEmptyString } from "@/lib/value-guards";

const updateAffaireProjectMetadataSchema = z.object({
  ...tenderFields,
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
   * TI-768: the interlocutor, one of the fiche's contacts; null clears it. Left out with a customerId, the interlocutor
   * stays when that fiche is the affaire's current one and is cleared when the fiche changes (the former one's contact
   * cannot belong to the new one). Alone, it changes the interlocutor of the affaire's current fiche (the database
   * refuses one of another fiche).
   */
  customerContactId: z.string().uuid("Interlocuteur invalide.").nullable().optional(),
});

export type UpdateAffaireProjectMetadataInput = z.infer<
  typeof updateAffaireProjectMetadataSchema
>;

type CustomerLinkColumns = { customer_id?: string | null; customer_contact_id?: string | null };

/** The affaire as the save answers it. */
export type UpdatedAffaireProject = {
  projectId: string;
  projectName: string;
  clientName: string | null;
  projectType?: ProjectType | null;
  lotName?: string | null;
  submissionDeadlineAt?: string | null;
  siteAddress: string | null;
  reference: string | null;
  siteContacts: ReturnType<typeof readAffaireSiteContacts>;
  customerId: string | null;
  customerContactId: string | null;
  customer: { id: string; name: string } | null;
  customerContact: AffaireCustomerContact | null;
};

/**
 * The answer of the save: the affaire, or the reason it was refused, in French, to show as it is (a message thrown by a
 * server action does not reach the browser readable in production).
 */
export type UpdateAffaireProjectMetadataResult = { ok: true; value: UpdatedAffaireProject } | { ok: false; message: string };

/** A refusal the member is told as it is. */
class AffaireMetadataRefusal extends Error {}

const SAVE_FAILURE = "Impossible de mettre à jour les informations affaire.";

const RETURNED_COLUMNS = `id, name, client_name, reference, project_type, lot_name, submission_deadline_at, site_address, site_contacts, customer_id, customer_contact_id, customer:customers!estimate_projects_customer_fkey(id, name), ${AFFAIRE_CUSTOMER_CONTACT_EMBED}`;

type ReturnedProject = {
  id: string;
  name: string;
  client_name: string | null;
  reference: string | null;
  project_type?: string | null;
  lot_name?: string | null;
  submission_deadline_at?: string | null;
  site_address: string | null;
  site_contacts: unknown;
  customer_id?: string | null;
  customer_contact_id?: string | null;
  customer?: { id: string; name: string } | { id: string; name: string }[] | null;
  customer_contact?: AffaireCustomerContactRow | AffaireCustomerContactRow[] | null;
};

/** TI-768: the fiche the affaire is linked to now, or null; undefined when the affaire cannot be read. */
async function currentCustomerId(scope: Parameters<typeof assertCustomerLink>[0], projectId: string) {
  const { data, error } = await scope.supabase.from("estimate_projects").select("customer_id")
    .eq("id", projectId).eq("tenant_id", scope.tenantId).maybeSingle();
  if (error) throw new AffaireMetadataRefusal(SAVE_FAILURE);
  return data ? (data as { customer_id: string | null }).customer_id ?? null : undefined;
}

/** TI-768: the link columns the save writes, or none when the fiche leaves the link alone. */
async function customerLinkColumns(
  scope: Parameters<typeof assertCustomerLink>[0],
  projectId: string,
  customerId: string | null | undefined,
  customerContactId: string | null | undefined,
): Promise<CustomerLinkColumns> {
  if (customerId === null) {
    if (customerContactId) throw new AffaireMetadataRefusal("Un interlocuteur se choisit avec sa fiche client.");
    return { customer_id: null, customer_contact_id: null };
  }
  if (customerId !== undefined) {
    if (customerContactId === undefined && await currentCustomerId(scope, projectId) === customerId) {
      // The same fiche, its interlocutor not said: it stays as it is.
      await assertCustomerLink(scope, customerId, null);
      return { customer_id: customerId };
    }
    const contactId = customerContactId ?? null;
    await assertCustomerLink(scope, customerId, contactId);
    return { customer_id: customerId, customer_contact_id: contactId };
  }
  return customerContactId === undefined ? {} : { customer_contact_id: customerContactId };
}

/**
 * Saves the fiche of an affaire. Each expected refusal (input, session, role, affaire not found, fiche or interlocutor
 * that the tenant or the database refuses) is answered `{ ok: false, message }` in French; anything else as the generic
 * failure.
 */
export async function updateAffaireProjectMetadataAction(
  input: UpdateAffaireProjectMetadataInput
): Promise<UpdateAffaireProjectMetadataResult> {
  const parsed = updateAffaireProjectMetadataSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Saisie invalide." };
  try {
    return { ok: true, value: await saveAffaireProjectMetadata(parsed.data) };
  } catch (error) {
    if (error instanceof AffaireMetadataRefusal || error instanceof CustomerRecordError) return { ok: false, message: error.message };
    if (error instanceof Error && /^(Aucun tenant actif|Impossible de charger le tenant)/.test(error.message)) {
      return { ok: false, message: error.message };
    }
    console.error("affaire_metadata_save_failed", error instanceof Error ? error.name : typeof error);
    return { ok: false, message: SAVE_FAILURE };
  }
}

async function saveAffaireProjectMetadata(parsed: UpdateAffaireProjectMetadataInput): Promise<UpdatedAffaireProject> {
  const supabase = await createSupabaseServerClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw new AffaireMetadataRefusal("Session expirée. Reconnectez-vous.");
  }

  const membership = await getCurrentMembershipOrThrow(supabase, user.id);
  const { revision, roles } = await readRolePolicy(supabase, membership.tenant_id);
  if (roles[membership.role].edit === "none") {
    throw new AffaireMetadataRefusal("Votre rôle ne permet pas de modifier cette affaire.");
  }
  const owner = affaireOwnerFilter({ userId: user.id, tenantRole: membership.role }, "write");
  const link = await customerLinkColumns(
    { supabase, tenantId: membership.tenant_id }, parsed.projectId, parsed.customerId, parsed.customerContactId);

  const patch = {
    name: parsed.projectName.trim(),
    // A linked affaire's client is its fiche's name, which the database sets.
    ...(link.customer_id ? {} : { client_name: toNonEmptyString(parsed.clientName) }),
    reference: toNonEmptyString(parsed.reference),
    ...(parsed.siteAddress !== undefined
      ? { site_address: toNonEmptyString(parsed.siteAddress) }
      : {}),
    ...(parsed.siteContacts !== undefined ? { site_contacts: parsed.siteContacts } : {}),
    ...tenderColumns(parsed),
    ...link,
  };

  async function save() {
    if (revision) {
      // Only a narrow set of metadata columns can be delegated. The RPC
      // checks membership and scope again against the locked project.
      const result = await supabase.rpc("update_affaire_fiche", {
        p_tenant_id: membership.tenant_id, p_project_id: parsed.projectId, p_patch: patch,
      });
      if (result.error || result.data !== true) return { data: null, error: result.error };
      return supabase.from("estimate_projects").select(RETURNED_COLUMNS)
        .eq("id", parsed.projectId).eq("tenant_id", membership.tenant_id).eq("is_archived", false).maybeSingle();
    }
    let query = supabase.from("estimate_projects").update(patch)
      .eq("id", parsed.projectId).eq("tenant_id", membership.tenant_id).eq("is_archived", false);
    if (owner) query = query.eq("user_id", owner);
    return query.select(RETURNED_COLUMNS).maybeSingle();
  }
  const { data: row, error } = await save();

  if (error) {
    // TI-768: a fiche or an interlocutor that the database refuses is said in French; anything else as before.
    const aboutCustomer = `${error.message ?? ""} ${error.details ?? ""}`.includes("customer");
    throw new AffaireMetadataRefusal(aboutCustomer ? customerErrorMessage(error, SAVE_FAILURE) : SAVE_FAILURE);
  }

  if (!row) {
    throw new AffaireMetadataRefusal("Affaire introuvable, archivée ou non modifiable avec votre accès.");
  }
  const data = row as unknown as ReturnedProject;
  const customer = Array.isArray(data.customer) ? data.customer[0] ?? null : data.customer ?? null;

  revalidatePath("/dashboard");
  revalidatePath("/dashboard/direction");
  revalidatePath("/dashboard/affaires");
  revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
  revalidatePath("/dashboard/estimates");

  return {
    projectId: data.id,
    projectName: data.name,
    clientName: data.client_name,
    ...readTender(data),
    siteAddress: data.site_address,
    reference: data.reference,
    siteContacts: readAffaireSiteContacts(data.site_contacts),
    customerId: data.customer_id ?? null,
    customerContactId: data.customer_contact_id ?? null,
    customer: customer ? { id: customer.id, name: customer.name } : null,
    customerContact: toAffaireCustomerContact(data.customer_contact),
  };
}
