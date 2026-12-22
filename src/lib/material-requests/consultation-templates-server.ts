import { z } from "zod";

import { getAuthenticatedTenantContext, type AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, conflict, forbidden, internalError } from "@/lib/http/api-error";
import { mapSupabaseError, type SupabaseErrorLike } from "@/lib/http/api-response";

import {
  consultationTemplateInputSchema,
  type ConsultationTemplateInput,
  type ConsultationTemplateRecord,
  type ConsultationTemplates,
} from "./consultation-template-contracts";

/**
 * The consultation message templates of the caller (TI-691). The member's own template is read and written with
 * their session, under RLS: the database sets its tenant (the active one) and its member, and nobody else reads it.
 * The company's is read by the members of the active tenant and written only through two database functions that
 * check, again, that the caller administers the active tenant. Its author is never read.
 *
 * Deploy order: where the migration is not applied yet (a server reading a database without the two tables), the
 * read answers `available: false` with no template; no stored template can exist there, so the built-in message is
 * the right one. Any other read failure is the server's (500) and the screens say it.
 */

const PERSONAL = "material_request_message_templates";
const COMPANY = "tenant_consultation_message_templates";
/** Explicit columns: members are granted these only on the company table, never its author. */
const COLUMNS = "message_template, line_template";
const ADMIN_ONLY = "Seuls les administrateurs de l’entreprise modifient son modèle de message.";

/**
 * The session a settings screen writes with: still in the company the screen read its texts in, when it names it
 * (#1542, as contextOf of the client mails). Another tab may have switched the active company since.
 */
async function contextOf(expectedTenantId: string | undefined): Promise<AuthenticatedTenantContext> {
  const context = await getAuthenticatedTenantContext();
  if (expectedTenantId !== undefined && expectedTenantId.toLowerCase() !== context.tenantId) {
    throw conflict("Vous travaillez maintenant dans une autre entreprise. Rechargez la page.", undefined, "CONSULTATION_TEMPLATE_TENANT_CHANGED");
  }
  return context;
}

/** The company a write names (`?tenant_id=`), or undefined for a caller that means the active one. */
export function expectedTenantOf(request: Request): string | undefined {
  const value = new URL(request.url).searchParams.get("tenant_id");
  if (value === null) return undefined;
  const parsed = z.uuid().safeParse(value);
  if (!parsed.success) throw badRequest("L’entreprise indiquée n’est pas valide.");
  return parsed.data;
}

function mapTemplateError(error: SupabaseErrorLike, fallback: string) {
  if (error.message?.includes("TENANT_CONSULTATION_MESSAGE_TEMPLATE_ADMIN_ONLY")) {
    return forbidden(ADMIN_ONLY, undefined, "TENANT_CONSULTATION_MESSAGE_TEMPLATE_ADMIN_ONLY");
  }
  if (error.code === "23514") return badRequest("Le modèle est vide ou trop long.", undefined, "CONSULTATION_TEMPLATE_INVALID");
  return mapSupabaseError(error, fallback);
}

/** Validates both texts, line ends folded; a refusal says why in the editor's words. */
export function parseConsultationTemplateInput(body: unknown): ConsultationTemplateInput {
  const folded =
    body && typeof body === "object" && !Array.isArray(body)
      ? Object.fromEntries(
          Object.entries(body as Record<string, unknown>).map(([key, value]) => [
            key,
            typeof value === "string" ? value.replace(/\r\n?/g, "\n") : value,
          ]),
        )
      : body;
  const parsed = consultationTemplateInputSchema.safeParse(folded);
  if (parsed.success) return parsed.data;
  const messages = [...new Set(parsed.error.issues.map((issue) => issue.message))];
  throw badRequest(messages.join(" "), { issues: messages }, "CONSULTATION_TEMPLATE_INVALID");
}

function record(row: { message_template: string; line_template: string } | null): ConsultationTemplateRecord | null {
  return row ? { message_template: row.message_template, line_template: row.line_template } : null;
}

/** Whether a read failed because this table does not exist: the migration is not applied where this server reads. */
export function tableNotInstalled(error: SupabaseErrorLike, table: string): boolean {
  return error.code === "PGRST205" || (error.code === "42P01" && (error.message ?? "").includes(table));
}

/** The read found no such table: the migration is not applied where this server reads. */
class TemplatesNotInstalled extends Error {}

function readFailure(error: SupabaseErrorLike, table: string): Error {
  if (tableNotInstalled(error, table)) return new TemplatesNotInstalled(table);
  return internalError("Le modèle de message n’a pas pu être lu.", undefined, "CONSULTATION_TEMPLATE_READ_FAILED");
}

async function readPersonal(context: AuthenticatedTenantContext): Promise<ConsultationTemplateRecord | null> {
  const { data, error } = await context.supabase
    .from(PERSONAL)
    .select(COLUMNS)
    .eq("tenant_id", context.tenantId)
    .eq("user_id", context.userId)
    .maybeSingle();
  if (error) throw readFailure(error, PERSONAL);
  return record(data);
}

async function readCompany(context: AuthenticatedTenantContext): Promise<ConsultationTemplateRecord | null> {
  const { data, error } = await context.supabase
    .from(COMPANY)
    .select(COLUMNS)
    .eq("tenant_id", context.tenantId)
    .maybeSingle();
  if (error) throw readFailure(error, COMPANY);
  return record(data);
}

export async function readConsultationTemplates(expectedAccount?: string): Promise<ConsultationTemplates> {
  const context = await getAuthenticatedTenantContext();
  if (expectedAccount !== undefined && expectedAccount !== context.tenantId + "/" + context.userId)
    throw forbidden("Le compte de la consultation a changé.");
  try {
    const [personal, company] = await Promise.all([readPersonal(context), readCompany(context)]);
    return { tenant_id: context.tenantId, personal, company, can_edit_company: context.isTenantAdmin, available: true };
  } catch (error) {
    if (error instanceof TemplatesNotInstalled) {
      return { tenant_id: context.tenantId, personal: null, company: null, can_edit_company: context.isTenantAdmin, available: false };
    }
    throw error;
  }
}

/** Saves the member's own template: one row per membership, replaced by each save. */
export async function savePersonalConsultationTemplate(
  input: ConsultationTemplateInput,
  expectedTenantId?: string,
): Promise<{ personal: ConsultationTemplateRecord }> {
  const context = await contextOf(expectedTenantId);
  const values = { message_template: input.message_template, line_template: input.line_template };
  const update = async () => {
    const { data, error } = await context.supabase
      .from(PERSONAL)
      .update(values)
      .eq("tenant_id", context.tenantId)
      .eq("user_id", context.userId)
      .select(COLUMNS);
    if (error) throw mapTemplateError(error, "Impossible d’enregistrer votre modèle de message.");
    return record(data?.[0] ?? null);
  };
  const updated = await update();
  if (updated) return { personal: updated };
  const inserted = await context.supabase.from(PERSONAL).insert(values).select(COLUMNS).single();
  if (!inserted.error) return { personal: record(inserted.data)! };
  // Saved meanwhile from another tab: this save replaces it.
  if (inserted.error.code === "23505") {
    const replaced = await update();
    if (replaced) return { personal: replaced };
  }
  throw mapTemplateError(inserted.error, "Impossible d’enregistrer votre modèle de message.");
}

/** « Rétablir le modèle par défaut »: the member follows the company's template again, else today's message. */
export async function resetPersonalConsultationTemplate(expectedTenantId?: string): Promise<{ personal: null }> {
  const context = await contextOf(expectedTenantId);
  const { error } = await context.supabase
    .from(PERSONAL)
    .delete()
    .eq("tenant_id", context.tenantId)
    .eq("user_id", context.userId);
  if (error) throw mapTemplateError(error, "Impossible de rétablir le modèle par défaut.");
  return { personal: null };
}

function requireCompanyAdmin(context: AuthenticatedTenantContext) {
  // The membership's role in the active tenant; the database functions check it again.
  if (!context.isTenantAdmin) throw forbidden(ADMIN_ONLY, undefined, "TENANT_CONSULTATION_MESSAGE_TEMPLATE_ADMIN_ONLY");
}

export async function saveCompanyConsultationTemplate(
  input: ConsultationTemplateInput,
  expectedTenantId?: string,
): Promise<{ company: ConsultationTemplateRecord }> {
  const context = await contextOf(expectedTenantId);
  requireCompanyAdmin(context);
  const { data, error } = await context.supabase.rpc("save_tenant_consultation_message_template", {
    p_message_template: input.message_template,
    p_line_template: input.line_template,
  });
  if (error) throw mapTemplateError(error, "Impossible d’enregistrer le modèle de l’entreprise.");
  const row = (Array.isArray(data) ? data[0] : data) as ConsultationTemplateRecord | null | undefined;
  if (!row) throw badRequest("Impossible d’enregistrer le modèle de l’entreprise.");
  return { company: record(row)! };
}

/** « Rétablir le message d’origine »: the company's members without their own template get today's message. */
export async function resetCompanyConsultationTemplate(expectedTenantId?: string): Promise<{ company: null }> {
  const context = await contextOf(expectedTenantId);
  requireCompanyAdmin(context);
  const { error } = await context.supabase.rpc("reset_tenant_consultation_message_template");
  if (error) throw mapTemplateError(error, "Impossible de rétablir le message d’origine.");
  return { company: null };
}
