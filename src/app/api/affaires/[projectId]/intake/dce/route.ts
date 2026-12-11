import { z } from "zod";
import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { dceAction, downloadDce } from "@/lib/affaires/dce-server";

export const runtime = "nodejs";
type Params = { params: Promise<{ projectId: string }> };
const project = z.string().uuid();
const limit = 4 * 1024 * 1024;

export async function POST(request: Request, { params }: Params) {
  try {
    const type = request.headers.get("content-type") ?? "";
    if (!type.startsWith("multipart/form-data") || request.headers.get("x-mergeone-dce") !== "1")
      throw badRequest("Requête de dépôt invalide.");
    const reader = request.body?.getReader();
    if (!reader) throw badRequest("Envoi vide.");
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        throw badRequest("Envoi supérieur à 4 Mio.");
      }
      chunks.push(new Uint8Array(value));
    }
    const form = await new Response(new Blob(chunks), { headers: { "content-type": type } }).formData();
    const part = form.get("part");
    let cmd: unknown;
    try {
      cmd = JSON.parse(String(form.get("command")));
    } catch {
      throw badRequest("Instruction illisible.");
    }
    return ok(
      await dceAction(project.parse((await params).projectId), cmd, part instanceof File ? part : undefined),
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(request: Request, { params }: Params) {
  try {
    const q = new URL(request.url).searchParams;
    return await downloadDce(
      project.parse((await params).projectId),
      q.get("id"),
      q.has("index") ? Number(q.get("index")) : null,
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}
