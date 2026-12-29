import { z } from "zod";

import { ROLES } from "@/lib/auth/role-policy";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError, badRequest, forbidden, notFound } from "@/lib/http/api-error";
import { isJsonContentType, parseJsonBody } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { archive, planExport, previewWorkbook } from "@/lib/profile-export/plan";
import { availableSections, optionIds, sectionIds } from "@/lib/profile-export/selection";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

export const runtime = "nodejs";

const schema = z.strictObject({
  userId: z.uuid(), tenantId: z.uuid(), role: z.enum(ROLES),
  mode: z.enum(["inventory", "preview", "archive"]),
  items: z.array(z.enum(sectionIds)).min(1).max(sectionIds.length),
  extras: z.array(z.enum(optionIds)).max(optionIds.length),
  quoteId: z.uuid().nullable(),
  file: z.string().min(1).max(200).optional(),
});

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

async function respond(request: Request) {
  if (!isJsonContentType(request) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw badRequest("Requête d’export invalide.");
  }
  const parsed = schema.safeParse(await parseJsonBody(request, badRequest));
  if (!parsed.success) throw badRequest("Sélection d’export invalide.");
  const input = parsed.data;
  if (new Set(input.items).size !== input.items.length || new Set(input.extras).size !== input.extras.length ||
    (input.items.includes("quotes") && !input.extras.some(key => key === "internal" || key === "pdf")) ||
    (input.quoteId && !input.items.includes("quotes")) || (input.mode === "preview") !== Boolean(input.file)) {
    throw badRequest("Sélection d’export incohérente.");
  }
  const ctx = await getFreshAuthenticatedTenantContext();
  if (ctx.tenantId !== input.tenantId || ctx.userId !== input.userId || ctx.tenantRole !== input.role) {
    throw forbidden("Votre profil a changé.");
  }
  const takeoff = input.items.includes("outlines") && await isTakeoffEnabled(ctx.tenantId, { supabase: ctx.supabase });
  const allowed = availableSections(ctx.tenantRole, takeoff);
  if (!input.items.every(key => allowed.includes(key))) throw forbidden("Rubrique indisponible.");
  const { files, inventory, date } = await planExport(ctx, input);
  if (input.mode === "inventory") return Response.json(inventory, { headers });
  if (input.mode === "preview") {
    // Match an entry built for this exact selection. The supplied name is never a storage or filesystem path.
    const file = files.find(f => f.name === input.file);
    if (!file) throw notFound("Fichier indisponible.");
    const bytes = await file.read();
    if (file.name.endsWith(".xlsx")) return Response.json(await previewWorkbook(bytes), { headers });
    const media = file.name.endsWith(".pdf") ? "application/pdf" : file.name.endsWith(".jpg") ? "image/jpeg" : null;
    if (media) return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": media } });
    return Response.json({ text: new TextDecoder().decode(bytes.slice(0, 16_384)) }, { headers });
  }
  const zip = await archive(files, request.signal);
  return new Response(new Uint8Array(zip), { headers: {
    ...headers, "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="MergeOne-${date.slice(0, 10)}.zip"`,
  } });
}

export async function POST(request: Request) {
  try {
    return await runInRouteRequestScope(() => respond(request));
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    const message = status === 401 || status === 403 ? "Accès indisponible. Vérifiez votre profil et votre espace."
      : status === 404 ? "Fichier indisponible. Actualisez la liste."
      : status === 409 ? "Un devis a changé ou un document est indisponible. Actualisez la liste ou désactivez les PDF."
      : status === 413 ? "Export trop volumineux. Sélectionnez moins de données."
      : status === 400 ? "Vérifiez votre sélection et la disponibilité des fichiers."
      : "Impossible de préparer cet export. Réessayez par rubrique.";
    return Response.json({ error: message }, { status, headers });
  }
}
