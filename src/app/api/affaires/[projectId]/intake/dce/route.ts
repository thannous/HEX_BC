import { z } from "zod";
import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { DCE_PARTS_HEADER, MAX_PARTS_PER_REQUEST } from "@/lib/affaires/dce";
import { dceAction, downloadDce, previewDceDrawing, previewDceOffice } from "@/lib/affaires/dce-server";

export const runtime = "nodejs";
type Params = { params: Promise<{ projectId: string }> };
const project = z.string().uuid();
const limit = 4 * 1024 * 1024;

export async function POST(request: Request, { params }: Params) {
  try {
    const type = request.headers.get("content-type") ?? "";
    if (!type.startsWith("multipart/form-data") || request.headers.get("x-mergeone-dce") !== "1")
      throw badRequest("Requête de dépôt invalide.");
    if (!request.body) throw badRequest("Envoi vide.");
    let size = 0;
    const bounded = request.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > limit) throw badRequest("Envoi supérieur à 4 Mio.");
        controller.enqueue(chunk);
      },
    }));
    const form = await new Response(bounded, { headers: { "content-type": type } }).formData();
    const part = form.get("part");
    let cmd: unknown;
    try {
      cmd = JSON.parse(String(form.get("command")));
    } catch {
      throw badRequest("Instruction illisible.");
    }
    const reading = cmd && typeof cmd === "object" && "action" in cmd && cmd.action === "read";
    const response = ok(
      await dceAction(
        project.parse((await params).projectId), cmd, part instanceof File ? part : undefined,
        reading ? request.signal : undefined,
      ),
    );
    response.headers.set(DCE_PARTS_HEADER, String(MAX_PARTS_PER_REQUEST));
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function GET(request: Request, { params }: Params) {
  try {
    const q = new URL(request.url).searchParams;
    const projectId = project.parse((await params).projectId);
    const id = q.get("id");
    const index = q.has("index") ? Number(q.get("index")) : null;
    if (!q.has("preview")) return await downloadDce(projectId, id, index, request.signal);

    // Never pass an arbitrary command or extraction flag from a GET to the deposit handler.
    if (request.headers.get("x-mergeone-dce") !== "1") throw badRequest("Requête de consultation invalide.");
    if (q.get("preview") === "drawing") return await previewDceDrawing(projectId, id, index, request.signal);
    if (q.get("preview") === "office") {
      const sheet = z.coerce.number().int().min(0).max(255).parse(q.get("sheet") ?? 0);
      const response = ok(await previewDceOffice(projectId, id, index, sheet, request.signal));
      response.headers.set("Cache-Control", "private, no-store");
      return response;
    }
    const action = z.enum(["list", "open", "read"]).parse(q.get("preview"));
    const command =
      action === "list"
        ? { action }
        : action === "open"
          ? { action, id }
          : { action, id, index, cached: true, pages: Number(q.get("pages") ?? 1) };
    const response = ok(await dceAction(projectId, command, undefined, request.signal));
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}
