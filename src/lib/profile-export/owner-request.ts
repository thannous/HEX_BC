import "server-only";

import { z } from "zod";

import { ROLES } from "@/lib/auth/role-policy";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, forbidden } from "@/lib/http/api-error";
import { isJsonContentType } from "@/lib/http/request";
import type { ExportOwner } from "./selection";

/** The profile a page of the profile shows, sent back with each of its requests. */
export const ownerShape = { userId: z.uuid(), tenantId: z.uuid(), role: z.enum(ROLES) };

export const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

export function assertOwnRequest(request: Request) {
  if (!isJsonContentType(request) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw badRequest("Requête invalide.");
  }
}

/** The member as the database knows them now, refused when the page shows another account, company or role. */
export async function ownerContext(owner: ExportOwner) {
  const ctx = await getFreshAuthenticatedTenantContext();
  if (ctx.tenantId !== owner.tenantId || ctx.userId !== owner.userId || ctx.tenantRole !== owner.role) {
    throw forbidden("Votre profil a changé.");
  }
  return ctx;
}
