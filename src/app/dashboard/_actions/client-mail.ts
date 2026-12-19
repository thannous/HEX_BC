"use server";

import type { z } from "zod";

import {
  clientMailCompanyInputSchema,
  clientMailPersonalInputSchema,
  clientMailPreparationInputSchema,
  clientMailTenantSchema,
  type ClientMailActionResult,
  type ClientMailPersonalRecord,
  type ClientMailPreparation,
  type ClientMailTemplateRecord,
  type ClientMailTemplates,
} from "@/lib/client-mail/contracts";
import {
  readClientMailPreparation,
  readClientMailTemplates,
  resetCompanyClientMailTemplates,
  resetPersonalClientMailTemplates,
  saveCompanyClientMailTemplates,
  savePersonalClientMailTemplates,
} from "@/lib/client-mail/server";
import { ApiError } from "@/lib/http/api-error";

/**
 * The client mail of a quote (TI-859): the actions of « Préparer le mail » and of the template settings. Rights are in
 * the domain module, RLS and the database functions. An action answers `{ ok: true, value }` or
 * `{ ok: false, message }`: the message, in French, is shown as it is (an error thrown by a server action does not
 * reach the browser readable in production). None of them sends, freezes or changes a quote. A save or a reset names
 * the company its screen read (`tenantId`): it is refused once the member works in another.
 */

const FAILURE_MESSAGE = "L’opération a échoué. Réessayez.";
const SESSION_EXPIRED_MESSAGE = "Session expirée. Reconnectez-vous.";

async function run<T>(action: () => Promise<T>): Promise<ClientMailActionResult<T>> {
  try {
    return { ok: true, value: await action() };
  } catch (error) {
    if (error instanceof ApiError && error.status !== 500) {
      return { ok: false, message: error.status === 401 ? SESSION_EXPIRED_MESSAGE : error.message };
    }
    console.error("client_mail_action_failed", error instanceof Error ? error.name : typeof error);
    return { ok: false, message: error instanceof ApiError ? error.message : FAILURE_MESSAGE };
  }
}

function parsed<Schema extends z.ZodType>(schema: Schema, input: unknown):
  { ok: true; value: z.output<Schema> } | { ok: false; message: string } {
  const result = schema.safeParse(input);
  if (result.success) return { ok: true, value: result.data };
  return { ok: false, message: [...new Set(result.error.issues.map((issue) => issue.message))].join(" ") || "Saisie invalide." };
}

/** What « Préparer le mail » shows for a version the caller reaches: its people, its PDF and the templates in force. */
export async function readClientMailPreparationAction(input: { versionId: string }): Promise<ClientMailActionResult<ClientMailPreparation>> {
  const request = parsed(clientMailPreparationInputSchema, input);
  if (!request.ok) return request;
  return run(() => readClientMailPreparation(request.value.versionId));
}

/** The caller's own templates and their company's. */
export async function readClientMailTemplatesAction(): Promise<ClientMailActionResult<ClientMailTemplates>> {
  return run(() => readClientMailTemplates());
}

/** Replaces the caller's own texts in their active tenant; a text left null follows the company's. */
export async function savePersonalClientMailTemplatesAction(
  tenantId: unknown,
  input: unknown,
): Promise<ClientMailActionResult<{ personal: ClientMailPersonalRecord | null }>> {
  const tenant = parsed(clientMailTenantSchema, tenantId);
  if (!tenant.ok) return tenant;
  const request = parsed(clientMailPersonalInputSchema, input);
  if (!request.ok) return request;
  return run(() => savePersonalClientMailTemplates(tenant.value, request.value));
}

export async function resetPersonalClientMailTemplatesAction(tenantId: unknown): Promise<ClientMailActionResult<{ personal: null }>> {
  const tenant = parsed(clientMailTenantSchema, tenantId);
  if (!tenant.ok) return tenant;
  return run(() => resetPersonalClientMailTemplates(tenant.value));
}

/** Replaces the company's texts; admins of the active tenant only. */
export async function saveCompanyClientMailTemplatesAction(
  tenantId: unknown,
  input: unknown,
): Promise<ClientMailActionResult<{ company: ClientMailTemplateRecord | null }>> {
  const tenant = parsed(clientMailTenantSchema, tenantId);
  if (!tenant.ok) return tenant;
  const request = parsed(clientMailCompanyInputSchema, input);
  if (!request.ok) return request;
  return run(() => saveCompanyClientMailTemplates(tenant.value, request.value));
}

export async function resetCompanyClientMailTemplatesAction(tenantId: unknown): Promise<ClientMailActionResult<{ company: null }>> {
  const tenant = parsed(clientMailTenantSchema, tenantId);
  if (!tenant.ok) return tenant;
  return run(() => resetCompanyClientMailTemplates(tenant.value));
}
