import { createHash } from "node:crypto";
import { z } from "zod";

import { ApiError, badRequest, conflict } from "@/lib/http/api-error";
import { readJsonBody } from "@/lib/http/json-body";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { docxMime, type Entry } from "@/lib/profile-export/document/contents";
import { draftEntries } from "@/lib/profile-export/document/drafts";
import { modelEntries } from "@/lib/profile-export/document/templates";
import { makeWord } from "@/lib/profile-export/document/word";
import { exportFilename } from "@/lib/profile-export/filename";
import { assertOwnRequest, ownerContext, ownerShape, privateHeaders as headers } from "@/lib/profile-export/owner-request";

export const runtime = "nodejs";

const schema = z.discriminatedUnion("mode", [
  z.strictObject({ ...ownerShape, mode: z.literal("models") }),
  z.strictObject({ ...ownerShape, mode: z.literal("drafts") }),
  z.strictObject({ ...ownerShape, mode: z.literal("download"),
    ids: z.array(z.string().regex(/^[dm]-[a-f0-9]{64}$/)).min(1).max(1050) }),
]);

// Bind the download to exactly the previewed text. Duplicate labels and even identical
// drafts are legitimate. Inserting a different entry can never silently change a selection.
function identify(entries: Entry[]) {
  return entries.map((entry, i) => ({
    ...entry, id: (entry.chapter === "drafts" ? "d-" : "m-") +
      createHash("sha256").update(JSON.stringify([i, entry])).digest("hex"),
  }));
}

async function respond(request: Request) {
  assertOwnRequest(request);
  const parsed = schema.safeParse(await readJsonBody(request, { maxBytes: 96_000 }));
  if (!parsed.success) throw badRequest("Sélection invalide.");
  const input = parsed.data;
  const ctx = await ownerContext(input);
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
  const filename = exportFilename({ format: "docx", chapters: sheets.map(sheet => sheet.chapter) }, date, request.url);
  return new Response(new Uint8Array(bytes), { headers: {
    ...headers, "Content-Type": docxMime,
    "Content-Disposition": `attachment; filename="${filename}"`,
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
