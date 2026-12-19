import "server-only";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { normalizeDocumentIssuerDisplay } from "@/lib/documents/issuer-display";
import { offerPdfFilename, offerPdfFilenameFromSnapshot } from "@/lib/estimates/offer-pdf-filename";
import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { formatEstimateReference } from "@/lib/estimates/reference";
import { getVersionAccessOrThrow, type VersionAccessQuery } from "@/lib/estimates/server-context";
import { badRequest, conflict, forbidden, internalError } from "@/lib/http/api-error";
import { mapSupabaseError, type SupabaseErrorLike } from "@/lib/http/api-response";
import { readBank } from "@/lib/purchase-orders/templates";
import { isRecord } from "@/lib/value-guards";

import {
  CLIENT_MAIL_TEMPLATE_KEYS,
  isEmptyClientMailRecord,
  type ClientMailCompanyInput,
  type ClientMailPersonalInput,
  type ClientMailPersonalRecord,
  type ClientMailPreparation,
  type ClientMailTemplateRecord,
  type ClientMailTemplates,
} from "./contracts";
import type { ClientMailContact } from "./template";

/**
 * The client mail of a quote (TI-859), server side. Nothing here sends, freezes, issues or changes a quote: the
 * preparation only reads, and the only writes are the templates.
 *
 * The member's own templates are read and written with their session, under RLS: the database sets their tenant (the
 * active one) and their member, and nobody else reads them. The company's are read by the members of the active
 * tenant and written only through two database functions that check, again, that the caller administers it.
 *
 * Deploy order: where the migration is not applied yet, the read answers `available: false` with no template, the
 * standard texts apply and no civility is read. Any other read failure is the server's and the screens say it.
 *
 * A settings screen names the company it read: a save or a reset from a tab left open on another company is refused,
 * so one company's texts are never written into another. The check is made here, then again by the database where
 * the write is made (the company's functions; the member's own row is addressed by its tenant), in case the member
 * changes company between the two.
 */

const PERSONAL = "client_mail_personal_templates";
const COMPANY = "tenant_client_mail_templates";
/** Explicit columns: members are granted these only on the company table, never its author. */
const COMPANY_COLUMNS = CLIENT_MAIL_TEMPLATE_KEYS.join(", ");
const PERSONAL_COLUMNS = `${COMPANY_COLUMNS}, signature`;
const ADMIN_ONLY = "Seuls les administrateurs de l’entreprise modifient ses modèles de mail.";
const ADMIN_ONLY_CODE = "TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY";

/** The session with which a settings screen writes: still in the company the screen read its texts in. */
async function contextOf(expectedTenantId: string): Promise<AuthenticatedTenantContext> {
  const context = await getAuthenticatedTenantContext();
  if (context.tenantId !== expectedTenantId) {
    throw conflict(TENANT_CHANGED, undefined, TENANT_CHANGED_CODE);
  }
  return context;
}

type Row = Partial<Record<keyof ClientMailPersonalRecord, string | null>>;

const TENANT_CHANGED = "Vous travaillez maintenant dans une autre entreprise. Rechargez la page.";
const TENANT_CHANGED_CODE = "CLIENT_MAIL_TENANT_CHANGED";

function mapTemplateError(error: SupabaseErrorLike, fallback: string) {
  if (error.message?.includes(ADMIN_ONLY_CODE)) return forbidden(ADMIN_ONLY, undefined, ADMIN_ONLY_CODE);
  if (error.message?.includes(TENANT_CHANGED_CODE)) return conflict(TENANT_CHANGED, undefined, TENANT_CHANGED_CODE);
  if (error.code === "23514") return badRequest("Un texte est vide ou trop long.", undefined, "CLIENT_MAIL_TEMPLATE_INVALID");
  return mapSupabaseError(error, fallback);
}

function companyRecord(row: Row | null | undefined): ClientMailTemplateRecord | null {
  if (!row) return null;
  return {
    preliminary_subject: row.preliminary_subject ?? null,
    preliminary_body: row.preliminary_body ?? null,
    quote_subject: row.quote_subject ?? null,
    quote_body: row.quote_body ?? null,
  };
}

function personalRecord(row: Row | null | undefined): ClientMailPersonalRecord | null {
  const company = companyRecord(row);
  return company ? { ...company, signature: row?.signature ?? null } : null;
}

/** The read found no such table: the migration is not applied where this server reads. */
class TemplatesNotInstalled extends Error {}

function readFailure(error: SupabaseErrorLike, table: string): Error {
  const message = error.message ?? "";
  if (error.code === "PGRST205" || (error.code === "42P01" && message.includes(table))) return new TemplatesNotInstalled(table);
  return internalError("Les modèles de mail n’ont pas pu être lus.", undefined, "CLIENT_MAIL_TEMPLATE_READ_FAILED");
}

async function readTemplates(context: AuthenticatedTenantContext): Promise<ClientMailTemplates> {
  const readPersonal = async () => {
    const { data, error } = await context.supabase.from(PERSONAL).select(PERSONAL_COLUMNS)
      .eq("tenant_id", context.tenantId).eq("user_id", context.userId).maybeSingle();
    if (error) throw readFailure(error, PERSONAL);
    return personalRecord(data as Row | null);
  };
  const readCompany = async () => {
    const { data, error } = await context.supabase.from(COMPANY).select(COMPANY_COLUMNS)
      .eq("tenant_id", context.tenantId).maybeSingle();
    if (error) throw readFailure(error, COMPANY);
    return companyRecord(data as Row | null);
  };
  try {
    const [personal, company] = await Promise.all([readPersonal(), readCompany()]);
    return { tenant_id: context.tenantId, personal, company, can_edit_company: context.isTenantAdmin, available: true };
  } catch (error) {
    if (error instanceof TemplatesNotInstalled) {
      return { tenant_id: context.tenantId, personal: null, company: null, can_edit_company: context.isTenantAdmin, available: false };
    }
    throw error;
  }
}

export async function readClientMailTemplates(): Promise<ClientMailTemplates> {
  return readTemplates(await getAuthenticatedTenantContext());
}

/** « Revenir aux modèles de l'entreprise »: the member's row is removed; repeating it is harmless. */
export async function resetPersonalClientMailTemplates(tenantId: string): Promise<{ personal: null }> {
  const context = await contextOf(tenantId);
  const { error } = await context.supabase.from(PERSONAL).delete()
    .eq("tenant_id", context.tenantId).eq("user_id", context.userId);
  if (error) throw mapTemplateError(error, "Impossible de revenir aux modèles de l’entreprise.");
  return { personal: null };
}

/** Saves the member's own texts: one row per membership, replaced by each save; no text at all removes the row. */
export async function savePersonalClientMailTemplates(
  tenantId: string,
  input: ClientMailPersonalInput,
): Promise<{ personal: ClientMailPersonalRecord | null }> {
  if (isEmptyClientMailRecord(input)) return resetPersonalClientMailTemplates(tenantId);
  const context = await contextOf(tenantId);
  const failure = "Impossible d’enregistrer vos modèles de mail.";
  const update = async () => {
    const { data, error } = await context.supabase.from(PERSONAL).update(input)
      .eq("tenant_id", context.tenantId).eq("user_id", context.userId).select(PERSONAL_COLUMNS);
    if (error) throw mapTemplateError(error, failure);
    return personalRecord((data as Row[] | null)?.[0]);
  };
  const updated = await update();
  if (updated) return { personal: updated };
  const inserted = await context.supabase.from(PERSONAL).insert(input).select(`tenant_id, ${PERSONAL_COLUMNS}`).single();
  if (!inserted.error) {
    const row = inserted.data as Row & { tenant_id?: string };
    // The database files a new row under the tenant active at that instant. Changed since the check above: the row
    // just added (there was none) is removed from the other company, and the save is refused.
    if (row.tenant_id && row.tenant_id !== context.tenantId) {
      await context.supabase.from(PERSONAL).delete().eq("tenant_id", row.tenant_id).eq("user_id", context.userId);
      throw conflict(TENANT_CHANGED, undefined, TENANT_CHANGED_CODE);
    }
    return { personal: personalRecord(row) };
  }
  // Saved meanwhile from another tab: this save replaces it.
  if (inserted.error.code === "23505") {
    const replaced = await update();
    if (replaced) return { personal: replaced };
  }
  throw mapTemplateError(inserted.error, failure);
}

function requireCompanyAdmin(context: AuthenticatedTenantContext) {
  // The membership's role in the active tenant; the database functions check it again.
  if (!context.isTenantAdmin) throw forbidden(ADMIN_ONLY, undefined, ADMIN_ONLY_CODE);
}

/** « Rétablir les textes standard »: the company's row is removed; repeating it is harmless. */
export async function resetCompanyClientMailTemplates(tenantId: string): Promise<{ company: null }> {
  const context = await contextOf(tenantId);
  requireCompanyAdmin(context);
  const { error } = await context.supabase.rpc("reset_tenant_client_mail_templates", { p_expected_tenant_id: context.tenantId });
  if (error) throw mapTemplateError(error, "Impossible de rétablir les textes standard.");
  return { company: null };
}

export async function saveCompanyClientMailTemplates(
  tenantId: string,
  input: ClientMailCompanyInput,
): Promise<{ company: ClientMailTemplateRecord | null }> {
  if (isEmptyClientMailRecord(input)) return resetCompanyClientMailTemplates(tenantId);
  const context = await contextOf(tenantId);
  requireCompanyAdmin(context);
  const failure = "Impossible d’enregistrer les modèles de l’entreprise.";
  const { data, error } = await context.supabase.rpc("save_tenant_client_mail_templates", {
    p_preliminary_subject: input.preliminary_subject,
    p_preliminary_body: input.preliminary_body,
    p_quote_subject: input.quote_subject,
    p_quote_body: input.quote_body,
    p_expected_tenant_id: context.tenantId,
  });
  if (error) throw mapTemplateError(error, failure);
  const company = companyRecord((Array.isArray(data) ? data[0] : data) as Row | null | undefined);
  if (!company) throw badRequest(failure);
  return { company };
}

// ---------------------------------------------------------------------------
// The preparation of one version's mail.
// ---------------------------------------------------------------------------

type ContactRow = {
  id: string;
  first_name: string | null;
  last_name: string;
  email: string | null;
};
type ProjectRow = {
  id: string;
  tenant_id: string;
  user_id: string;
  name: string;
  estimate_reference: string | null;
  client_name: string | null;
  lot_name: string | null;
  customer_contact: ContactRow | ContactRow[] | null;
};
type VersionRow = {
  id: string;
  version_number: number;
  status: string;
  content_revision: number;
  exclusions: string | null;
};

/** Who reaches the PDF of a version prepares its mail: the affaire's owner, or a reader of the approvals. */
const MAIL_VERSION_ACCESS: VersionAccessQuery = {
  mode: "owner_or_approval_reader",
  versionColumns: "id, version_number, status, content_revision, exclusions, calc_engine_version",
  projectColumns: "name, estimate_reference, client_name, lot_name",
  projectEmbeds: "customer_contact:customer_contacts!estimate_projects_customer_contact_fkey(id, first_name, last_name, email)",
};

/**
 * The interlocutor's civility, read apart from the version: where it cannot be read (the column not installed yet, or
 * a failed read) the mail greets by « Bonjour » alone, as for an interlocutor who has none.
 */
async function readCivility(context: AuthenticatedTenantContext, contactId: string | undefined): Promise<ClientMailContact["civility"]> {
  if (!contactId) return null;
  const { data, error } = await context.supabase.from("customer_contacts").select("civility")
    .eq("tenant_id", context.tenantId).eq("id", contactId).maybeSingle();
  const value = error ? null : (data as { civility?: unknown } | null)?.civility;
  return value === "madame" || value === "monsieur" ? value : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function contactName(contact: Pick<ContactRow, "first_name" | "last_name">): string {
  return [contact.first_name ?? "", contact.last_name].join(" ").replace(/\s+/g, " ").trim();
}

type IssuedCopy = {
  project: { name: string | null; estimateReference: string | null; clientName: string | null };
  contact: { name: string; email: string | null } | null;
  issuer: { userId: string | null; name: string | null; role: string | null; phone: string | null; email: string | null } | null;
  companyName: string | null;
};

/** The few public fields of an issued copy the mail repeats; anything unreadable is read as absent. */
function issuedCopyOf(snapshot: unknown): IssuedCopy | null {
  if (!isRecord(snapshot)) return null;
  const project = isRecord(snapshot.project) ? snapshot.project : {};
  const contact = isRecord(project.clientContact) ? project.clientContact : null;
  const issuer = isRecord(snapshot.issuer) ? snapshot.issuer : null;
  const company = isRecord(snapshot.company) ? snapshot.company : {};
  const frozenContactName = contact ? text(contact.name) : null;
  return {
    project: { name: text(project.name), estimateReference: text(project.estimateReference), clientName: text(project.clientName) },
    contact: frozenContactName ? { name: frozenContactName, email: text(contact?.email) } : null,
    issuer: issuer
      ? { userId: text(issuer.userId), name: text(issuer.displayName), role: text(issuer.displayRole), phone: text(issuer.phone), email: text(issuer.email) }
      : null,
    companyName: text(company.name),
  };
}

type DocumentRow = {
  status: string;
  last_error: string | null;
  file_path: string | null;
  published_content_revision: number | null;
  document_filename: string | null;
  /** The parts of the issued copy the mail repeats; absent for a draft. */
  project?: unknown;
  issuer?: unknown;
  company_name?: unknown;
};

const DOCUMENT_COLUMNS = "status, last_error, file_path, published_content_revision, document_filename";
/** Only these parts of an issued copy are read (PostgREST JSON paths), never its lines or its logo. */
const ISSUED_COPY_COLUMNS = "project:client_contract_snapshot->project, issuer:client_contract_snapshot->issuer, company_name:client_contract_snapshot->company->>name";

async function readDocument(context: AuthenticatedTenantContext, versionId: string, issued: boolean): Promise<DocumentRow | null> {
  const { data, error } = await context.supabase.from("estimate_documents")
    .select(issued ? `${DOCUMENT_COLUMNS}, ${ISSUED_COPY_COLUMNS}` : DOCUMENT_COLUMNS)
    .eq("tenant_id", context.tenantId).eq("version_id", versionId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le PDF de cette version.");
  return (data ?? null) as DocumentRow | null;
}

/** The company name a draft's document prints: the company identity shared with the orders, else the tenant's name. */
async function readCompanyName(context: AuthenticatedTenantContext): Promise<string | null> {
  try {
    const { data, error } = await context.supabase.rpc("read_order_template_bank", { p_tenant_id: context.tenantId });
    if (!error) {
      const library = readBank(data);
      const name = library.tenantId === context.tenantId ? text(library.bank.company.name) : null;
      if (name) return name.replace(/\s+/g, " ");
    }
  } catch {
    // The tenant's name below.
  }
  return text(context.tenantName);
}

/** The caller as the document of a draft shows them, and their company's name (null when it cannot be read). */
async function readCallerIdentity(context: AuthenticatedTenantContext) {
  const [profile, companyName] = await Promise.all([
    context.supabase.from("profiles").select("full_name, job_title, phone, work_email").eq("id", context.userId).maybeSingle(),
    readCompanyName(context),
  ]);
  const display = normalizeDocumentIssuerDisplay({
    issuerName: profile.data?.full_name,
    issuerRole: profile.data?.job_title,
    issuerEmail: profile.data?.work_email,
    fallbackName: companyName ?? undefined,
  });
  return {
    companyName,
    issuer: {
      name: display.displayName,
      role: display.displayRole || null,
      phone: text(profile.data?.phone),
      email: display.displayEmail || null,
    },
  };
}

/**
 * Everything « Préparer le mail » shows for one version. A draft reads the affaire, its interlocutor and the caller
 * as they are now; an issued version repeats what its copy froze (affaire, reference, interlocutor, issuer), so the
 * mail never contradicts the PDF it goes with. The interlocutor's civility is not part of a copy: it is read from the
 * affaire's interlocutor only while they are still the frozen one, else the mail greets without a name.
 */
export async function readClientMailPreparation(versionId: string): Promise<ClientMailPreparation> {
  const context = await getAuthenticatedTenantContext();
  const access = await getVersionAccessOrThrow<VersionRow, ProjectRow>(context.supabase, versionId, context, MAIL_VERSION_ACCESS);
  const { version, project } = access;
  const issued = version.status !== "draft";
  const live = Array.isArray(project.customer_contact) ? project.customer_contact[0] ?? null : project.customer_contact;
  const [document, caller, templates, civility] = await Promise.all([
    readDocument(context, versionId, issued),
    readCallerIdentity(context),
    readTemplates(context),
    readCivility(context, live?.id),
  ]);
  // A historical version issued without a copy is read live, as a draft is.
  const snapshot = issued && isRecord(document?.project)
    ? { project: document.project, issuer: document.issuer, company: { name: document.company_name } }
    : null;
  const copy = issuedCopyOf(snapshot);
  const liveName = live ? contactName(live) : "";
  const liveContact: ClientMailPreparation["contact"] = live && liveName
    ? { civility, firstName: text(live.first_name), lastName: text(live.last_name), name: liveName, email: text(live.email) }
    : null;

  // An issued copy froze « Prénom Nom » only: the civility and the family name are the live interlocutor's while they
  // are still that person, else the mail greets without a name.
  const contact: ClientMailPreparation["contact"] = !copy
    ? liveContact
    : !copy.contact
      ? null
      : liveContact && liveContact.name === copy.contact.name
        ? { ...liveContact, email: copy.contact.email }
        : { civility: null, firstName: null, lastName: copy.contact.name, name: copy.contact.name, email: copy.contact.email };

  const frozenIssuer = copy?.issuer?.name ? copy.issuer : null;
  const estimateReference = copy
    ? copy.project.estimateReference
    : formatEstimateReference(project.estimate_reference, version.version_number);
  const affaireName = copy?.project.name ?? project.name;
  const ready = document?.status === "ready" && !document.last_error && Boolean(document.file_path);
  const current = ready && document?.published_content_revision === version.content_revision;

  return {
    version: {
      id: version.id,
      number: version.version_number,
      status: version.status,
      contentRevision: version.content_revision,
      documentType: preliminaryOffer(version.exclusions).preliminary ? "preliminary" : "quote",
    },
    affaire: {
      id: project.id,
      name: affaireName,
      workSubject: text(project.lot_name),
      clientName: copy ? copy.project.clientName : text(project.client_name),
      estimateReference,
    },
    contact,
    issuer: frozenIssuer
      ? { name: frozenIssuer.name!, role: frozenIssuer.role, phone: frozenIssuer.phone, email: frozenIssuer.email, isCaller: frozenIssuer.userId === context.userId }
      : { ...caller.issuer, isCaller: true },
    companyName: copy?.companyName ?? caller.companyName,
    pdf: {
      // The name the PDF route downloads under: an issued version's stored name, else its copy's; a draft's stored
      // name while it is current, else the one its reference and affaire give now.
      filename: issued
        ? document?.document_filename ?? offerPdfFilenameFromSnapshot(snapshot)
        : (current ? document?.document_filename : null) ?? offerPdfFilename({ estimateReference, name: affaireName }),
      state: current ? "ready" : ready && !issued ? "stale" : "missing",
    },
    templates,
  };
}
