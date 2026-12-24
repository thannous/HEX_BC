import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  CUSTOMER_CONTACT_EMAIL_MAX,
  CUSTOMER_CONTACT_EMAIL_PATTERN,
  CUSTOMER_SEARCH_LIMIT,
  normalizedCustomerName,
  parseCustomerContactCivility,
  type AffaireCustomerContact,
  type Customer,
  type CustomerContact,
  type CustomerContactCivility,
  type SavedCustomerContact,
} from "@/lib/customers/contracts";
import { ApiError } from "@/lib/http/api-error";
import type { Database } from "@/types/database";

/**
 * Fiches clients (TI-768) : lectures et écritures, toutes bornées à l'entreprise active de l'appelant. Le client
 * Supabase est celui de la session : la RLS (lecture par les membres, écriture par les admins et ingénieurs) s'ajoute
 * aux filtres d'entreprise posés ici. Les erreurs connues de la base sont dites en français
 * (`customerErrorMessage`).
 */

type Supabase = SupabaseClient<Database>;
export type CustomerScope = { supabase: Supabase; tenantId: string };

type ContactRow = {
  id: string;
  customer_id: string;
  civility?: string | null;
  last_name: string;
  first_name: string | null;
  job_title: string | null;
  phone: string | null;
  email: string | null;
  position: number;
};
type CustomerRow = { id: string; name: string; customer_contacts: ContactRow[] | null };

const CONTACT_COLUMNS = "id, customer_id, last_name, first_name, job_title, phone, email, position";
const customerColumns = <Columns extends string>(contactColumns: Columns) =>
  `id, name, customer_contacts!customer_contacts_customer_tenant_fkey(${contactColumns})` as const;
const CUSTOMER_COLUMNS = customerColumns(`${CONTACT_COLUMNS}, civility` as const);
type CustomerColumns = typeof CUSTOMER_COLUMNS;
// The same list, one column shorter: typed as the full one, which the schema checks. `civility` is optional in ContactRow.
const CUSTOMER_COLUMNS_BEFORE_CIVILITY = customerColumns<string>(CONTACT_COLUMNS) as CustomerColumns;

type ReadError = { code?: string; message?: string } | null;

/**
 * La civilité (TI-859) arrive par une migration : tant qu'elle n'est pas appliquée là où ce serveur lit, les fiches se
 * lisent et s'écrivent sans elle. Seule cette erreur précise autorise la requête d'avant.
 */
function civilityNotInstalled(error: ReadError): boolean {
  return ["42703", "PGRST204"].includes(error?.code ?? "") && (error?.message ?? "").includes("civility");
}

async function withCivility<Result extends { error: ReadError }>(request: (columns: CustomerColumns) => PromiseLike<Result>): Promise<Result> {
  const result = await request(CUSTOMER_COLUMNS);
  return civilityNotInstalled(result.error) ? request(CUSTOMER_COLUMNS_BEFORE_CIVILITY) : result;
}
/** L'interlocuteur choisi d'une affaire, embarqué avec elle par sa clé composite. */
export const AFFAIRE_CUSTOMER_CONTACT_EMBED =
  "customer_contact:customer_contacts!estimate_projects_customer_contact_fkey(id, first_name, last_name, job_title, phone, email)";

export type AffaireCustomerContactRow = {
  id: string;
  first_name: string | null;
  last_name: string;
  job_title: string | null;
  phone: string | null;
  email: string | null;
};

export class CustomerRecordError extends ApiError {
  /** 400: a refusal the member can act on; 500: a check that could not be made. */
  constructor(message: string, status: 400 | 500 = 400) {
    super({ status, code: "CUSTOMER_REFUSED", message });
    this.name = "CustomerRecordError";
  }
}

type DatabaseErrorLike = { code?: string | null; message?: string | null; details?: string | null };

/** Les refus connus de la base, en français ; sinon le message de repli de l'opération. */
export function customerErrorMessage(error: DatabaseErrorLike, fallback: string): string {
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  switch (error.code) {
    case "23505":
      return "Une fiche client porte déjà ce nom.";
    case "23503":
      if (text.includes("estimate_projects_customer_contact_fkey")) return "Cet interlocuteur n'appartient pas à cette fiche client.";
      if (text.includes("estimate_projects_customer_fkey")) return "Cette fiche client n'existe pas dans votre entreprise.";
      if (text.includes("customer_contacts_customer_tenant_fkey")) return "Cette fiche client n'existe pas dans votre entreprise.";
      return "Cette fiche client ou cet interlocuteur n'existe plus.";
    case "23514":
      if (text.includes("estimate_projects_customer_contact_requires_customer_check")) {
        return "Un interlocuteur se choisit avec sa fiche client.";
      }
      if (text.includes("customer_contacts_email_check")) return "Adresse e-mail invalide.";
      if (text.includes("customers_name_check")) return "Le nom du client est invalide.";
      return "Une information saisie n'a pas le format attendu.";
    case "42501":
      return "Votre rôle ne permet pas de modifier les fiches clients.";
    default:
      return fallback;
  }
}

function toContact(row: ContactRow): CustomerContact {
  return {
    id: row.id, customerId: row.customer_id, civility: parseCustomerContactCivility(row.civility),
    lastName: row.last_name, firstName: row.first_name,
    jobTitle: row.job_title, phone: row.phone, email: row.email, position: row.position,
  };
}

/** Les interlocuteurs dans l'ordre de la fiche, puis par nom. */
function sortContacts(contacts: CustomerContact[]): CustomerContact[] {
  return [...contacts].sort((left, right) => left.position - right.position
    || left.lastName.localeCompare(right.lastName, "fr") || (left.firstName ?? "").localeCompare(right.firstName ?? "", "fr")
    || left.id.localeCompare(right.id));
}

function toCustomer(row: CustomerRow): Customer {
  return { id: row.id, name: row.name, contacts: sortContacts((row.customer_contacts ?? []).map(toContact)) };
}

export function toAffaireCustomerContact(row: AffaireCustomerContactRow | AffaireCustomerContactRow[] | null | undefined): AffaireCustomerContact | null {
  const contact = Array.isArray(row) ? row[0] : row;
  if (!contact) return null;
  return {
    id: contact.id, firstName: contact.first_name, lastName: contact.last_name, jobTitle: contact.job_title,
    phone: contact.phone, email: contact.email,
  };
}

/** Un motif d'expression régulière qui retrouve le nom normalisé quelles que soient ses espaces (`~*` de PostgreSQL). */
export function customerNamePattern(query: string): string | null {
  const normalized = normalizedCustomerName(query);
  if (!normalized) return null;
  return Array.from(normalized, (character) => character.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("\\s*");
}

/** Jusqu'à 20 fiches de l'entreprise dont le nom contient la recherche, sans casse ni espaces, avec leurs interlocuteurs. */
export async function searchCustomers(scope: CustomerScope, query: string): Promise<Customer[]> {
  const pattern = customerNamePattern(query);
  const { data, error } = await withCivility((columns) => {
    let request = scope.supabase.from("customers").select(columns).eq("tenant_id", scope.tenantId);
    if (pattern) request = request.filter("name", "imatch", pattern);
    return request.order("name", { ascending: true }).order("id", { ascending: true }).limit(CUSTOMER_SEARCH_LIMIT);
  });
  if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible de rechercher les fiches clients."));
  return (data ?? []).map(toCustomer);
}

export async function readCustomer(scope: CustomerScope, customerId: string): Promise<Customer | null> {
  const { data, error } = await withCivility((columns) => scope.supabase.from("customers").select(columns)
    .eq("tenant_id", scope.tenantId).eq("id", customerId).maybeSingle());
  if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible de charger la fiche client."));
  return data ? toCustomer(data) : null;
}

async function requireCustomer(scope: CustomerScope, customerId: string): Promise<Customer> {
  const customer = await readCustomer(scope, customerId);
  if (!customer) throw new CustomerRecordError("Fiche client introuvable.");
  return customer;
}

export async function createCustomer(scope: CustomerScope & { userId: string }, name: string): Promise<Customer> {
  const { data, error } = await scope.supabase.from("customers")
    .insert({ tenant_id: scope.tenantId, name, created_by: scope.userId })
    .select("id").single();
  if (error || !data) throw new CustomerRecordError(customerErrorMessage(error ?? {}, "Impossible de créer la fiche client."));
  return requireCustomer(scope, data.id);
}

/** Renomme la fiche ; la base reporte le nouveau nom sur toutes les affaires liées. */
export async function renameCustomer(scope: CustomerScope, customerId: string, name: string): Promise<Customer> {
  const { data, error } = await scope.supabase.from("customers").update({ name })
    .eq("tenant_id", scope.tenantId).eq("id", customerId).select("id").maybeSingle();
  if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible de renommer la fiche client."));
  if (!data) throw new CustomerRecordError("Fiche client introuvable.");
  return requireCustomer(scope, customerId);
}

export type CustomerContactFields = {
  /** Absente : la civilité enregistrée est laissée telle quelle (un écran d'avant ne la connaît pas). */
  civility?: CustomerContactCivility | null;
  lastName: string;
  firstName: string | null;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
};

function contactColumns(fields: CustomerContactFields, withCivilityColumn = true) {
  return {
    ...(withCivilityColumn && fields.civility !== undefined ? { civility: fields.civility } : {}),
    last_name: fields.lastName, first_name: fields.firstName, job_title: fields.jobTitle,
    phone: fields.phone, email: fields.email,
  };
}

/** Écrit un interlocuteur ; sans la colonne de civilité, et sans civilité à écrire, la même écriture sans elle. */
async function writeContact<Result extends { error: ReadError }>(
  fields: CustomerContactFields,
  write: (columns: ReturnType<typeof contactColumns>) => PromiseLike<Result>,
): Promise<Result> {
  const result = await write(contactColumns(fields));
  return civilityNotInstalled(result.error) && !fields.civility ? write(contactColumns(fields, false)) : result;
}

/** Ajoute un interlocuteur en fin de fiche, ou modifie celui de la fiche qui porte `contactId`. Rend la fiche et son id. */
export async function saveCustomerContact(
  scope: CustomerScope & { userId: string },
  input: CustomerContactFields & { customerId: string; contactId?: string },
): Promise<SavedCustomerContact> {
  const customer = await requireCustomer(scope, input.customerId);
  let contactId: string;
  if (input.contactId) {
    const { data, error } = await writeContact(input, (columns) => scope.supabase.from("customer_contacts").update(columns)
      .eq("tenant_id", scope.tenantId).eq("customer_id", input.customerId).eq("id", input.contactId!)
      .select("id").maybeSingle());
    if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible d'enregistrer l'interlocuteur."));
    if (!data) throw new CustomerRecordError("Interlocuteur introuvable sur cette fiche client.");
    contactId = data.id;
  } else {
    const position = customer.contacts.reduce((highest, contact) => Math.max(highest, contact.position + 1), 0);
    const { data, error } = await writeContact(input, (columns) => scope.supabase.from("customer_contacts").insert({
      tenant_id: scope.tenantId, customer_id: input.customerId, created_by: scope.userId, position, ...columns,
    }).select("id").single());
    if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible d'ajouter l'interlocuteur."));
    if (!data) throw new CustomerRecordError("Impossible d'ajouter l'interlocuteur.");
    contactId = data.id;
  }
  return { customer: await requireCustomer(scope, input.customerId), contactId };
}

/** Retire un interlocuteur ; la base le retire aussi des affaires qui l'avaient choisi. Rend sa fiche. */
export async function removeCustomerContact(scope: CustomerScope, contactId: string): Promise<Customer> {
  const { data, error } = await scope.supabase.from("customer_contacts").delete()
    .eq("tenant_id", scope.tenantId).eq("id", contactId).select("customer_id").maybeSingle();
  if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible de retirer l'interlocuteur."));
  if (!data) throw new CustomerRecordError("Interlocuteur introuvable.");
  return requireCustomer(scope, data.customer_id);
}

/**
 * L'e-mail de l'interlocuteur d'une affaire, lu vivant dans l'entreprise : celui que l'envoi du devis propose. Null
 * sans interlocuteur, sans e-mail, ou si la lecture échoue (l'envoi reste possible, le destinataire vide).
 */
export async function readAffaireContactEmail(scope: CustomerScope, projectId: string): Promise<string | null> {
  try {
    const { data, error } = await scope.supabase.from("estimate_projects")
      .select(`id, ${AFFAIRE_CUSTOMER_CONTACT_EMBED}`)
      .eq("tenant_id", scope.tenantId).eq("id", projectId).maybeSingle();
    if (error) {
      logRecipientReadFailure("affaire_contact", error);
      return null;
    }
    if (!data) return null;
    const row = data;
    return toAffaireCustomerContact(row.customer_contact)?.email?.trim() || null;
  } catch (error) {
    logRecipientReadFailure("affaire_contact", error);
    return null;
  }
}

/** Les contrats client dont la copie émise porte `project.clientContact` (TI-768), au même chemin. */
const ISSUED_CONTRACT_VERSIONS: ReadonlySet<number> = new Set([1, 2]);

/**
 * L'e-mail de l'interlocuteur figé dans la copie émise d'une version (contrat client, `project.clientContact`), lu dans
 * l'entreprise : une modification ultérieure de la fiche ne le change pas. Seul ce champ de la copie est lu (chemin JSON
 * de PostgREST), pas la copie entière : il propose un destinataire, que l'envoi vérifie. Null sans interlocuteur figé,
 * sans e-mail, sans copie, d'un contrat qui n'en porte pas, ou si la lecture échoue.
 */
export async function readIssuedOfferContactEmail(scope: CustomerScope, versionId: string): Promise<string | null> {
  try {
    const { data, error } = await scope.supabase.from("estimate_documents")
      .select("client_contract_version, contact_email:client_contract_snapshot->project->clientContact->>email")
      .eq("tenant_id", scope.tenantId).eq("version_id", versionId).maybeSingle();
    if (error) {
      logRecipientReadFailure("issued_offer_contact", error);
      return null;
    }
    if (!data || data.client_contract_version === null || !ISSUED_CONTRACT_VERSIONS.has(data.client_contract_version)) return null;
    // Read without the copy's parser: only a text shaped as an e-mail is proposed.
    const email = typeof data.contact_email === "string" ? data.contact_email.trim() : "";
    return email.length <= CUSTOMER_CONTACT_EMAIL_MAX && CUSTOMER_CONTACT_EMAIL_PATTERN.test(email) ? email : null;
  } catch (error) {
    logRecipientReadFailure("issued_offer_contact", error);
    return null;
  }
}

/**
 * Une ligne de journal pour une lecture du destinataire proposé qui échoue (`read` : laquelle) : le nom et le code de
 * l'erreur seulement, jamais son message ni l'objet brut, qui peuvent citer une valeur lue (un e-mail, un nom).
 */
export function logRecipientReadFailure(read: string, error: unknown): void {
  const { name, code } = (typeof error === "object" && error !== null ? error : {}) as { name?: unknown; code?: unknown };
  console.warn("customer_recipient_read_failed", {
    read,
    name: typeof name === "string" && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(name) ? name : "Error",
    ...(typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? { code } : {}),
  });
}

/**
 * Le destinataire que l'envoi d'une version propose (TI-768) : pour un brouillon, l'e-mail vivant de l'interlocuteur de
 * l'affaire ; pour une version émise (un renvoi), celui de l'interlocuteur figé à son émission, ou rien.
 */
export async function readProposedRecipientEmail(
  scope: CustomerScope,
  input: { projectId: string; version: { id: string; status: string } | null },
): Promise<string | null> {
  return input.version && input.version.status !== "draft"
    ? readIssuedOfferContactEmail(scope, input.version.id)
    : readAffaireContactEmail(scope, input.projectId);
}

/**
 * Le lien qu'une affaire peut prendre : la fiche existe dans l'entreprise et, s'il est donné, l'interlocuteur est l'un
 * des siens. La base le vérifie aussi (clés composites) ; ici, pour dire pourquoi en français.
 */
export async function assertCustomerLink(scope: CustomerScope, customerId: string, contactId: string | null): Promise<void> {
  const { data, error } = await scope.supabase.from("customers").select("id")
    .eq("tenant_id", scope.tenantId).eq("id", customerId).maybeSingle();
  if (error) throw new CustomerRecordError(customerErrorMessage(error, "Impossible de vérifier la fiche client."), 500);
  if (!data) throw new CustomerRecordError("Cette fiche client n'existe pas dans votre entreprise.");
  if (contactId === null) return;
  const { data: contact, error: contactError } = await scope.supabase.from("customer_contacts").select("id")
    .eq("tenant_id", scope.tenantId).eq("customer_id", customerId).eq("id", contactId).maybeSingle();
  if (contactError) throw new CustomerRecordError(customerErrorMessage(contactError, "Impossible de vérifier l'interlocuteur."), 500);
  if (!contact) throw new CustomerRecordError("Cet interlocuteur n'appartient pas à cette fiche client.");
}
