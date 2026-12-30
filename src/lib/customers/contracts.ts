import { clientText } from "@/lib/text/client-text";
import { z } from "zod";

/**
 * Fiches clients (TI-768) : le contrat partagé par l'écran et les actions serveur. Les limites sont celles de la base
 * (migration 20261207173715_customer_records.sql) : un nom de fiche de 1 à 200 caractères, unique dans l'entreprise
 * quelles que soient sa casse et ses espaces ; un interlocuteur avec un nom (1 à 120), un prénom et une fonction
 * (120 au plus), un téléphone (40 au plus) et un e-mail (254 au plus, forme « x@y.z »), tous facultatifs sauf le nom,
 * et une civilité (Madame, Monsieur ou aucune : migration 20261219054500_client_mail_templates.sql) pour le saluer.
 * Chaque texte est rogné (la classe d'espaces de `String.prototype.trim`, celle de la base), ses suites d'espaces
 * réduites à une seule ; un texte vide devient null.
 */

export const CUSTOMER_NAME_MAX = 200;
export const CUSTOMER_CONTACT_NAME_MAX = 120;
export const CUSTOMER_CONTACT_JOB_TITLE_MAX = 120;
export const CUSTOMER_CONTACT_PHONE_MAX = 40;
export const CUSTOMER_CONTACT_EMAIL_MAX = 254;
/** Une adresse e-mail telle qu'une fiche l'accepte : un « @ » entre un nom et un domaine à point, sans espace. */
export const CUSTOMER_CONTACT_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const CUSTOMER_SEARCH_LIMIT = 20;
export const CUSTOMER_SEARCH_QUERY_MAX = 200;

export const CUSTOMER_CONTACT_CIVILITIES = ["madame", "monsieur"] as const;
export type CustomerContactCivility = (typeof CUSTOMER_CONTACT_CIVILITIES)[number];
export const CUSTOMER_CONTACT_CIVILITY_LABELS: Record<CustomerContactCivility, string> = { madame: "Madame", monsieur: "Monsieur" };

/** La civilité lue en base, ou null pour toute autre valeur. */
export function parseCustomerContactCivility(value: unknown): CustomerContactCivility | null {
  return CUSTOMER_CONTACT_CIVILITIES.includes(value as CustomerContactCivility) ? value as CustomerContactCivility : null;
}

export type CustomerContact = {
  id: string;
  customerId: string;
  civility: CustomerContactCivility | null;
  lastName: string;
  firstName: string | null;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
  position: number;
};

export type Customer = {
  id: string;
  name: string;
  contacts: CustomerContact[];
};

/** L'interlocuteur choisi d'une affaire, tel que la fiche d'affaire le montre. */
export type AffaireCustomerContact = {
  id: string;
  firstName: string | null;
  lastName: string;
  jobTitle: string | null;
  phone: string | null;
  email: string | null;
};

type ContactWords = Pick<AffaireCustomerContact, "firstName" | "lastName" | "jobTitle" | "phone" | "email">;

/** « Prénom Nom » d'un interlocuteur, comme l'offre l'imprime. */
export function customerContactName(contact: Pick<ContactWords, "firstName" | "lastName">): string {
  return cleanCustomerText([contact.firstName ?? "", contact.lastName].join(" "));
}

/** L'interlocuteur tel qu'une liste le propose : « Prénom Nom, fonction », la fonction quand elle est renseignée. */
export function customerContactLabel(contact: ContactWords): string {
  const name = clientText(customerContactName(contact));
  const title = contact.jobTitle?.trim();
  if (!title) return name;
  // Garder les sigles et les intitulés en capitales (DAF, BIM, etc.).
  const role = clientText(title).replace(/^\p{Lu}(?=\p{Ll})/u, initial => initial.toLocaleLowerCase("fr"));
  return [name, role].join(", ");
}

/** Comment le joindre, sur une ligne : « téléphone ou e-mail », ce qui est renseigné ; vide sinon. */
export function customerContactReach(contact: ContactWords): string {
  return [contact.phone?.trim(), contact.email?.trim()].filter(Boolean).join(" ou ");
}

/** Un texte rogné, ses suites d'espaces réduites à une espace. */
export function cleanCustomerText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

/** Le nom comparé pour l'unicité d'une fiche : sans casse ni espaces (l'index unique de la base). */
export function normalizedCustomerName(value: string): string {
  return value.replace(/\s+/g, "").toLowerCase();
}

const requiredText = (max: number, emptyMessage: string, longMessage: string) =>
  z.string().transform(cleanCustomerText).pipe(z.string().min(1, emptyMessage).max(max, longMessage));

const optionalText = (max: number, longMessage: string) =>
  z
    .string()
    .nullable()
    .optional()
    .transform((value) => (value == null ? null : cleanCustomerText(value) || null))
    .pipe(z.string().max(max, longMessage).nullable());

const uuid = (message: string) => z.string().uuid(message);

export const customerNameSchema = requiredText(
  CUSTOMER_NAME_MAX,
  "Le nom du client est requis.",
  `Nom du client : ${CUSTOMER_NAME_MAX} caractères au plus.`,
);

export const searchCustomersSchema = z.object({
  query: z.string().max(CUSTOMER_SEARCH_QUERY_MAX, "Recherche trop longue.").default(""),
}).strict();

export const getCustomerSchema = z.object({ customerId: uuid("Fiche client invalide.") }).strict();

export const createCustomerSchema = z.object({ name: customerNameSchema }).strict();

export const renameCustomerSchema = z.object({
  customerId: uuid("Fiche client invalide."),
  name: customerNameSchema,
}).strict();

export const saveCustomerContactSchema = z.object({
  customerId: uuid("Fiche client invalide."),
  contactId: uuid("Interlocuteur invalide.").optional(),
  /** Aucune civilité : null ou vide (le choix « — » du formulaire). Absente : celle de la fiche est laissée telle quelle. */
  civility: z.enum([...CUSTOMER_CONTACT_CIVILITIES, ""], "Civilité invalide.").nullable().optional()
    .transform((value) => (value === undefined ? undefined : value || null)),
  lastName: requiredText(
    CUSTOMER_CONTACT_NAME_MAX,
    "Le nom de l'interlocuteur est requis.",
    `Nom de l'interlocuteur : ${CUSTOMER_CONTACT_NAME_MAX} caractères au plus.`,
  ),
  firstName: optionalText(CUSTOMER_CONTACT_NAME_MAX, `Prénom : ${CUSTOMER_CONTACT_NAME_MAX} caractères au plus.`),
  jobTitle: optionalText(CUSTOMER_CONTACT_JOB_TITLE_MAX, `Fonction : ${CUSTOMER_CONTACT_JOB_TITLE_MAX} caractères au plus.`),
  phone: optionalText(CUSTOMER_CONTACT_PHONE_MAX, `Téléphone : ${CUSTOMER_CONTACT_PHONE_MAX} caractères au plus.`),
  email: optionalText(CUSTOMER_CONTACT_EMAIL_MAX, `E-mail : ${CUSTOMER_CONTACT_EMAIL_MAX} caractères au plus.`)
    .refine((value) => value === null || CUSTOMER_CONTACT_EMAIL_PATTERN.test(value), "Adresse e-mail invalide."),
}).strict();

export const removeCustomerContactSchema = z.object({ contactId: uuid("Interlocuteur invalide.") }).strict();

export type SearchCustomersInput = z.input<typeof searchCustomersSchema>;
export type GetCustomerInput = z.input<typeof getCustomerSchema>;
export type CreateCustomerInput = z.input<typeof createCustomerSchema>;
export type RenameCustomerInput = z.input<typeof renameCustomerSchema>;
export type SaveCustomerContactInput = z.input<typeof saveCustomerContactSchema>;
export type RemoveCustomerContactInput = z.input<typeof removeCustomerContactSchema>;

/** Un interlocuteur enregistré : la fiche à jour, et l'id de celui-ci (ajouté ou modifié). */
export type SavedCustomerContact = { customer: Customer; contactId: string };

/** La réponse d'une action sur les fiches : son résultat, ou un message en français à montrer tel quel. */
export type CustomerActionResult<T> = { ok: true; value: T } | { ok: false; message: string };
