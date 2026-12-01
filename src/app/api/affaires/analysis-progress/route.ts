import { analysisProgressCursorSchema } from "@/lib/affaires/analysis-progress-contract";
import { readAffaireAnalysisProgressConditional } from "@/lib/affaires/analysis-progress-server";
import { ok, toErrorResponse } from "@/lib/http/api-response";
import { withPrivateNoStore } from "@/lib/http/response";

export async function GET(request: Request) {
  try {
    const cursor = new URL(request.url).searchParams.get("cursor");
    const result = await readAffaireAnalysisProgressConditional(
      cursor === null ? undefined : analysisProgressCursorSchema.parse(cursor),
      request.headers.get("if-none-match"),
    );
    // The browser keeps the last payload itself: the response stays out of every cache.
    const response = result.notModified ? new Response(null, { status: 304 }) : ok(result.data);
    if (result.etag) response.headers.set("ETag", result.etag);
    return withPrivateNoStore(response);
  } catch (error) {
    return toErrorResponse(error);
  }
}
