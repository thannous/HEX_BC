"use server";

import { revalidatePath } from "next/cache";
import type { z } from "zod";

import { getCurrentMembershipOrThrow } from "@/lib/affaires/import-flow-server";
import { ensureEngineerOrAdmin } from "@/lib/auth/engineer-or-admin";
import {
  createCustomerSchema,
  getCustomerSchema,
  removeCustomerContactSchema,
  renameCustomerSchema,
  saveCustomerContactSchema,
  searchCustomersSchema,
  type CreateCustomerInput,
  type Customer,
  type CustomerActionResult,
  type GetCustomerInput,
  type RemoveCustomerContactInput,
  type RenameCustomerInput,
  type SavedCustomerContact,
  type SaveCustomerContactInput,
  type SearchCustomersInput,
} from "@/lib/customers/contracts";
import {
  createCustomer,
  CustomerRecordError,
  readCustomer,
  removeCustomerContact,
  renameCustomer,
  saveCustomerContact,
  searchCustomers,
  type CustomerScope,
} from "@/lib/customers/repository";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Fiches clients (TI-768) : les actions de la fiche d'affaire. Chacune vérifie l'utilisateur et son entreprise active,
 * et le rôle admin ou ingénieur pour écrire ; chaque requête est bornée à cette entreprise. Une action répond
 * `{ ok: true, value }` ou `{ ok: false, message }` : le message, en français, se montre tel quel (une erreur levée
 * par une action serveur n'arrive pas lisible au navigateur en production).
 */

const FAILURE_MESSAGE = "L'opération sur la fiche client a échoué. Réessayez.";

type Scope = CustomerScope & { userId: string };

async function customerScope(mode: "read" | "write"): Promise<Scope> {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) throw new CustomerRecordError("Session expirée. Reconnectez-vous.");
  const membership = await getCurrentMembershipOrThrow(supabase, user.id);
  if (mode === "write") {
    try {
      ensureEngineerOrAdmin(membership.role);
    } catch {
      throw new CustomerRecordError("Votre rôle ne permet pas de modifier les fiches clients.");
    }
  }
  return { supabase, tenantId: membership.tenant_id, userId: user.id };
}

function firstIssue(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Saisie invalide.";
}

/** Valide, ouvre la portée, exécute ; toute erreur connue devient un message, toute autre le message générique. */
async function run<Schema extends z.ZodType, T>(
  schema: Schema,
  input: unknown,
  mode: "read" | "write",
  action: (scope: Scope, value: z.output<Schema>) => Promise<T>,
): Promise<CustomerActionResult<T>> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, message: firstIssue(parsed.error) };
  try {
    const scope = await customerScope(mode);
    return { ok: true, value: await action(scope, parsed.data) };
  } catch (error) {
    if (error instanceof CustomerRecordError) return { ok: false, message: error.message };
    if (error instanceof Error && /^(Aucun tenant actif|Impossible de charger le tenant)/.test(error.message)) {
      return { ok: false, message: error.message };
    }
    console.error("customer_action_failed", error instanceof Error ? error.name : typeof error);
    return { ok: false, message: FAILURE_MESSAGE };
  }
}

/** A rename or a contact change shows on every affaire linked to the fiche. */
function revalidateCustomerPages() {
  revalidatePath("/dashboard/affaires", "layout");
  revalidatePath("/dashboard/estimates", "layout");
}

/** Jusqu'à 20 fiches de l'entreprise active dont le nom contient la recherche (sans casse ni espaces), avec leurs interlocuteurs. */
export async function searchCustomersAction(input: SearchCustomersInput): Promise<CustomerActionResult<Customer[]>> {
  return run(searchCustomersSchema, input, "read", (scope, { query }) => searchCustomers(scope, query));
}

/** La fiche et ses interlocuteurs, dans leur ordre puis par nom. */
export async function getCustomerAction(input: GetCustomerInput): Promise<CustomerActionResult<Customer>> {
  return run(getCustomerSchema, input, "read", async (scope, { customerId }) => {
    const customer = await readCustomer(scope, customerId);
    if (!customer) throw new CustomerRecordError("Fiche client introuvable.");
    return customer;
  });
}

/** Crée une fiche ; un nom qu'une fiche porte déjà (casse et espaces ignorées) est refusé. */
export async function createCustomerAction(input: CreateCustomerInput): Promise<CustomerActionResult<Customer>> {
  return run(createCustomerSchema, input, "write", (scope, { name }) => createCustomer(scope, name));
}

/** Renomme la fiche : toutes les affaires liées prennent le nouveau nom ; les devis émis gardent le leur. */
export async function renameCustomerAction(input: RenameCustomerInput): Promise<CustomerActionResult<Customer>> {
  const result = await run(renameCustomerSchema, input, "write",
    (scope, { customerId, name }) => renameCustomer(scope, customerId, name));
  if (result.ok) revalidateCustomerPages();
  return result;
}

/** Ajoute un interlocuteur (sans `contactId`) ou modifie le sien ; rend la fiche à jour et l'id de l'interlocuteur. */
export async function saveCustomerContactAction(
  input: SaveCustomerContactInput,
): Promise<CustomerActionResult<SavedCustomerContact>> {
  const result = await run(saveCustomerContactSchema, input, "write", (scope, value) => saveCustomerContact(scope, value));
  if (result.ok && input.contactId) revalidateCustomerPages();
  return result;
}

/** Retire un interlocuteur ; les affaires qui l'avaient choisi n'en ont plus. Rend sa fiche. */
export async function removeCustomerContactAction(input: RemoveCustomerContactInput): Promise<CustomerActionResult<Customer>> {
  const result = await run(removeCustomerContactSchema, input, "write",
    (scope, { contactId }) => removeCustomerContact(scope, contactId));
  if (result.ok) revalidateCustomerPages();
  return result;
}
