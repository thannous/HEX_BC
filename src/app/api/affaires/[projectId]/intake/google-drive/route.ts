import { z } from "zod";
import { confirmSessionWithAuth } from "@/lib/auth/tenant-context";
import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { withPrivateNoStore } from "@/lib/http/response";
import { driveRequestSchema } from "@/lib/affaires/google-drive/contracts";
import { driveState, executeDriveRequest } from "@/lib/affaires/google-drive/server";

export const runtime = "nodejs";
export const maxDuration = 300;
type Context = { params: Promise<{ projectId: string }> };
async function projectId(context: Context) { return z.string().uuid().parse((await context.params).projectId); }
export async function GET(_request: Request, context: Context) {
  try {
    const id = await projectId(context);
    // This read re-queues interrupted Drive lots: ask Auth, even for a GET.
    await confirmSessionWithAuth();
    return withPrivateNoStore(ok(await driveState(id)));
  }
  catch (error) { return withPrivateNoStore(toErrorResponse(error)); }
}
export async function POST(request: Request, context: Context) {
  try {
    // Same-origin only. The optional Picker receives an access token after checking the member and connection.
    if (!isSameOriginRequest(request)) throw badRequest("Origine de requête refusée.");
    if (!request.headers.get("content-type")?.startsWith("application/json")) throw badRequest("Payload JSON requis.");
    const reader = request.body?.getReader();
    if (!reader) throw badRequest("Payload manquant.");
    let body = "";
    let bytes = 0;
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 32 * 1024) throw badRequest("Payload Drive trop volumineux.");
        body += decoder.decode(value, { stream: true });
      }
      body += decoder.decode();
    } finally { await reader.cancel().catch(() => undefined); }
    let payload: unknown;
    try { payload = JSON.parse(body); } catch { throw badRequest("Payload JSON invalide."); }
    const result = await executeDriveRequest(await projectId(context), driveRequestSchema.parse(payload), request.signal);
    return withPrivateNoStore(ok(result));
  } catch (error) { return withPrivateNoStore(toErrorResponse(error)); }
}
