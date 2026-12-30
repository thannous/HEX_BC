import { createHash } from "node:crypto";
import { z } from "zod";

import { ROLES } from "@/lib/auth/role-policy";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError, badRequest, conflict, forbidden } from "@/lib/http/api-error";
import { readJsonBody } from "@/lib/http/json-body";
import { isJsonContentType } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { docxMime, type Entry } from "@/lib/profile-export/document/contents";
import { draftEntries } from "@/lib/profile-export/document/drafts";
import { modelEntries } from "@/lib/profile-export/document/templates";
import { makeWord } from "@/lib/profile-export/document/word";

export const runtime = "nodejs";

const owner = { userId: z.uuid(), tenantId: z.uuid(), role: z.enum(ROLES) };
const schema = z.discriminatedUnion("mode", [
  z.strictObject({ ...owner, mode: z.literal("models") }),
  z.strictObject({ ...owner, mode: z.literal("drafts") }),
  z.strictObject({ ...owner, mode: z.literal("download"),
    ids: z.array(z.string().regex(/^[dm]-[a-f0-9]{64}$/)).min(1).max(1050) }),
]);

const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };

// Bind the download to exactly the previewed text. Duplicate labels and even identical
// drafts are legitimate. Inserting a different entry can never silently change a selection.
function identify(entries: Entry[]) {
  return entries.map((entry, i) => ({
    ...entry, id: (entry.chapter === "drafts" ? "d-" : "m-") +
      createHash("sha256").update(JSON.stringify([i, entry])).digest("hex"),
  }));
}

async function respond(request: Request) {
  if (!isJsonContentType(request) || request.headers.get("sec-fetch-site") === "cross-site") {
    throw badRequest("Requête invalide.");
  }
  const parsed = schema.safeParse(await readJsonBody(request, { maxBytes: 96_000 }));
  if (!parsed.success) throw badRequest("Sélection invalide.");
  const input = parsed.data;
  const ctx = await getFreshAuthenticatedTenantContext();
  if (ctx.tenantId !== input.tenantId || ctx.userId !== input.userId || ctx.tenantRole !== input.role) {
    throw forbidden("Profil modifié.");
  }
  const models = async () => identify(await modelEntries(ctx));
  const drafts = async () => {
    const { entries, notice } = await draftEntries(ctx, request.signal);
    return { sheets: identify(entries), notice };
  };
  if (input.mode === "models") return Response.json({ sheets: await models() }, { headers });
  if (input.mode === "drafts") return Response.json(await drafts(), { headers });

  const ids = new Set(input.ids);
  if (ids.size !== input.ids.length) throw badRequest("Doublon.");
  const sheets = [
    ...(input.ids.some(id => id.startsWith("m-")) ? await models() : []),
    ...(input.ids.some(id => id.startsWith("d-")) ? (await drafts()).sheets : []),
  ].filter(sheet => ids.has(sheet.id));
  if (sheets.length !== ids.size) throw conflict("Sélection modifiée.");
  request.signal.throwIfAborted();
  const date = new Date();
  const bytes = makeWord(sheets, date);
  return new Response(new Uint8Array(bytes), { headers: {
    ...headers, "Content-Type": docxMime,
    "Content-Disposition": 'attachment; filename="MergeOne-modeles-' + date.toISOString().slice(0, 10) + '.docx"',
  } });
}

export async function POST(request: Request) {
  try {
    return await runInRouteRequestScope(() => respond(request));
  } catch (error) {
    const status = error instanceof ApiError ? error.status : 500;
    const message = status === 401 || status === 403 ? "Vérifiez votre compte et votre espace."
      : status === 409 ? "La sélection a changé. Fermez puis rouvrez le document pour actualiser l’aperçu."
      : status === 413 ? "Le volume des données dépasse la capacité de cet export."
      : "Impossible de préparer le document. Réessayez.";
    return Response.json({ error: message }, { status, headers });
  }
}
