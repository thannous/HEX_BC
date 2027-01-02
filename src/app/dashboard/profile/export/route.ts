import { z } from "zod";

import { ApiError, badRequest, forbidden, notFound } from "@/lib/http/api-error";
import { parseJsonBody } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { exportFilename } from "@/lib/profile-export/filename";
import { assertOwnRequest, ownerContext, ownerShape, privateHeaders as headers } from "@/lib/profile-export/owner-request";
import { archive, planExport, previewWorkbook, UNFINISHED_QUOTES, unfinishedQuotes } from "@/lib/profile-export/plan";
import { availableSections, INCOMPLETE_QUOTES_HEADER, optionIds, sectionIds } from "@/lib/profile-export/selection";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

export const runtime = "nodejs";

const schema = z.strictObject({
  ...ownerShape,
  mode: z.enum(["inventory", "preview", "archive"]),
  items: z.array(z.enum(sectionIds)).min(1).max(sectionIds.length),
  extras: z.array(z.enum(optionIds)).max(optionIds.length),
  quoteId: z.uuid().nullable(),
  file: z.string().min(1).max(200).optional(),
});

async function respond(request: Request) {
  assertOwnRequest(request);
  const parsed = schema.safeParse(await parseJsonBody(request, badRequest));
  if (!parsed.success) throw badRequest("Sélection d’export invalide.");
  const input = parsed.data;
  if (new Set(input.items).size !== input.items.length || new Set(input.extras).size !== input.extras.length ||
    (input.items.includes("quotes") && !input.extras.some(key => key === "internal" || key === "pdf")) ||
    (input.quoteId && !input.items.includes("quotes")) || (input.mode === "preview") !== Boolean(input.file)) {
    throw badRequest("Sélection d’export incohérente.");
  }
  const ctx = await ownerContext(input);
  const takeoff = input.items.includes("outlines") && await isTakeoffEnabled(ctx.tenantId, { supabase: ctx.supabase });
  const allowed = availableSections(ctx.tenantRole, takeoff);
  if (!input.items.every(key => allowed.includes(key))) throw forbidden("Rubrique indisponible.");
  const plan = await planExport(ctx, input);
  const { files, inventory, date, incomplete } = plan;
  if (input.mode === "inventory") return Response.json(inventory, { headers });
  if (input.mode === "preview") {
    // Match an entry built for this exact selection. The supplied name is never a storage or filesystem path.
    const file = files.find(f => f.name === input.file);
    if (!file) throw notFound("Fichier indisponible.");
    const bytes = await file.read();
    if (!bytes) throw unfinishedQuotes(plan);
    if (file.name.endsWith(".xlsx")) return Response.json(await previewWorkbook(bytes), { headers });
    const media = file.name.endsWith(".pdf") ? "application/pdf" : file.name.endsWith(".jpg") ? "image/jpeg" : null;
    if (media) return new Response(new Uint8Array(bytes), { headers: { ...headers, "Content-Type": media } });
    return Response.json({ text: new TextDecoder().decode(bytes.slice(0, 16_384)) }, { headers });
  }
  const zip = await archive(plan, request.signal);
  const filename = exportFilename({
    format: "zip", items: input.items, extras: input.extras, incomplete: incomplete.size > 0,
  }, new Date(date), request.url);
  return new Response(new Uint8Array(zip), { headers: {
    ...headers, "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    // The screen tells it beside the download: the inventory is only read once the archive is open.
    [INCOMPLETE_QUOTES_HEADER]: String(incomplete.size),
  } });
}

export async function POST(request: Request) {
  try {
    return await runInRouteRequestScope(() => respond(request));
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    const message = error instanceof ApiError && error.code === UNFINISHED_QUOTES ? error.message
      : status === 401 || status === 403 ? "Accès indisponible. Vérifiez votre profil et votre espace."
      : status === 404 ? "Fichier indisponible. Actualisez la liste."
      : status === 409 ? "Un devis a changé ou un document est indisponible. Actualisez la liste ou désactivez les PDF."
      : status === 413 ? "Export trop volumineux. Sélectionnez moins de données."
      : status === 400 ? "Vérifiez votre sélection et la disponibilité des fichiers."
      : "Impossible de préparer cet export. Réessayez par rubrique.";
    return Response.json({ error: message }, { status, headers });
  }
}
