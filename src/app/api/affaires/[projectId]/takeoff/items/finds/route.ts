import { z } from "zod";
import { badRequest, notFound, ok, toErrorResponse, unprocessableEntity } from "@/lib/http/api-response";
import { parseJsonBody } from "@/lib/http/request";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { findCommandSchema } from "@/lib/takeoff/unlisted-finds";
import { decideUnlistedFinds, readUnlistedFinds } from "@/lib/takeoff/unlisted-finds-server";

type Context = { params: Promise<{projectId: string}> };
async function project(context: Context) {
  const parsed = z.string().uuid().safeParse((await context.params).projectId);
  if (!parsed.success) throw notFound("Affaire introuvable.");
  return parsed.data;
}
const reading = z.object({ lecture: z.string().uuid(), plan: z.string().uuid() });

/**
 * The ouvrages seen outside the list, for the whole affaire (the table of postes), or for one reading of one plan
 * (`lecture` and `plan`, the poste's detail). One call is one request scope: the member and the affaire's check are read once.
 */
export async function GET(request: Request, context: Context) {
  try {
    const projectId = await project(context);
    const query = new URL(request.url).searchParams;
    const scoped = query.has("lecture") || query.has("plan")
      ? reading.safeParse({ lecture: query.get("lecture"), plan: query.get("plan") }) : null;
    if (scoped && !scoped.success) throw unprocessableEntity("La lecture ou le plan demandé n’est pas désigné correctement.");
    const only = scoped?.data && { jobId: scoped.data.lecture, planKey: scoped.data.plan };
    return ok(await runInRouteRequestScope(() => readUnlistedFinds(projectId, only ?? undefined)));
  }
  catch (error) { return toErrorResponse(error); }
}
export async function POST(request: Request, context: Context) {
  try {
    const parsed = findCommandSchema.safeParse(await parseJsonBody(request,badRequest));
    if (!parsed.success) throw unprocessableEntity("Vérifiez la désignation, l’unité, la section ou le motif.");
    return ok(await decideUnlistedFinds(await project(context),parsed.data));
  } catch (error) { return toErrorResponse(error); }
}
