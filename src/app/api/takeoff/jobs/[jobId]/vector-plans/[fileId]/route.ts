import { z } from "zod";
import { digestEntityTag } from "@/lib/http/entity-tag";
import { runInRouteRequestScope } from "@/lib/http/route-request-scope";
import { TakeoffError, toTakeoffRouteErrorResponse } from "@/lib/takeoff/errors";
import { openDismissedFindDossierPlan } from "@/lib/takeoff/unlisted-find-source-server";
import { openAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";

const dossierFallback = z.object({ projectId: z.string().uuid(), decisionId: z.string().uuid() });

/**
 * The attested PDF of a plan. Its entity tag is the attested SHA-256: the browser keeps the bytes and asks again at each
 * use (`no-cache`), and a member whose copy is current gets 304 once their rights are checked, without the bytes being
 * read again from Storage. A member who lost access is refused as before, whatever copy they hold.
 */
export async function GET(request: Request, { params }: { params: Promise<{ jobId: string; fileId: string }> }) {
  try {
    const { jobId, fileId } = await params;
    const options = { ifNoneMatch: request.headers.get("if-none-match"), signal: request.signal };
    // One call is one request scope: the member, read by the attested plan's check and by its fallback, is read once.
    const plan = await runInRouteRequestScope(() => openAttestedTakeoffPlan(jobId, fileId, options).catch(error => {
      if (!(error instanceof TakeoffError) || error.status !== 404) throw error;
      const query = new URL(request.url).searchParams;
      const fallback = dossierFallback.safeParse({ projectId: query.get("projectId"), decisionId: query.get("decisionId") });
      if (!fallback.success) throw error;
      return openDismissedFindDossierPlan(fallback.data.projectId, fallback.data.decisionId,
        jobId.toLowerCase(), fileId.toLowerCase(), options);
    }));
    const cache = { "Cache-Control": "private, no-cache", ETag: digestEntityTag(plan.contentHash) };
    if (plan.notModified) return new Response(null, { status: 304, headers: cache });
    return new Response(plan.bytes, { headers: {
      ...cache,
      "Content-Type": "application/pdf",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Accept-Ranges": "none",
    } });
  } catch (error) {
    return toTakeoffRouteErrorResponse(error);
  }
}
