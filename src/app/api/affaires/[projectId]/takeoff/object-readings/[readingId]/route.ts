import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody, uuidRouteParamsOr404 } from "@/lib/http/request";
import { openObjectReading } from "@/lib/takeoff/object-reading/access-server";
import { objectReadingCommandSchema } from "@/lib/takeoff/object-reading/contracts";
import { commandObjectReading, readObjectReading, readObjectReadingFile } from "@/lib/takeoff/object-reading/reading-server";

type Params = { params: Promise<{ projectId: string; readingId: string }> };

/** A reading as it stands. `banc=<reference>`: the file that takeoff:bench:objects --answers scores, served as such. */
export async function GET(request: Request, { params }: Params) {
  try {
    const { projectId, readingId } = await uuidRouteParamsOr404(params, "Lecture introuvable.", "projectId", "readingId");
    const access = await openObjectReading(projectId, "read");
    const document = new URL(request.url).searchParams.get("banc");
    return document ? Response.json(await readObjectReadingFile(access, readingId, document)) : ok(await readObjectReading(access, readingId));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** « Arrêter », « Reprendre », « Relire », « Proposer ». */
export async function POST(request: Request, { params }: Params) {
  try {
    const { projectId, readingId } = await uuidRouteParamsOr404(params, "Lecture introuvable.", "projectId", "readingId");
    const access = await openObjectReading(projectId, "write");
    return ok(await commandObjectReading(access, readingId, objectReadingCommandSchema.parse(await parseJsonBody(request, badRequest))), 202);
  } catch (error) {
    return toErrorResponse(error);
  }
}
