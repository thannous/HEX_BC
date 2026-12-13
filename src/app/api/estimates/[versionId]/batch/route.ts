import { ESTIMATE_BATCH_MAX_BODY_BYTES } from "@/lib/estimates/batch-contracts";
import { executeEstimateBatch } from "@/lib/estimates/batch";
import { ApiError, badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { withPrivateNoStore } from "@/lib/http/response";
import { batchOperationsSchema } from "@/lib/estimates/schemas";
import { resolveConcurrencyToken, uuidRouteParam } from "@/lib/http/request";

async function parseJsonBody(request: Request): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase() !== "application/json" || !request.body) {
    throw badRequest("Payload JSON invalide.");
  }
  // A single edit usually arrives in one chunk. Copy it at its actual size. Only a fragmented body
  // needs more blocks. Fill each before allocating the next so even a stream of tiny chunks stays bounded.
  const reader = request.body.getReader();
  const fullBlocks: Uint8Array[] = [];
  let block = new Uint8Array(0);
  let used = 0;
  let length = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (part.value.byteLength > ESTIMATE_BATCH_MAX_BODY_BYTES - length) {
        throw new ApiError({ status: 413, code: "ESTIMATE_BATCH_PAYLOAD_TOO_LARGE", message: "Le batch dépasse la limite de 1 Mio." });
      }
      let chunk = part.value;
      const available = block.byteLength - used;
      if (chunk.byteLength > available) {
        if (available) {
          block.set(chunk.subarray(0, available), used);
          chunk = chunk.subarray(available);
        }
        if (block.byteLength) fullBlocks.push(block);
        const size = length ? Math.max(8192, chunk.byteLength) : chunk.byteLength;
        block = new Uint8Array(Math.min(ESTIMATE_BATCH_MAX_BODY_BYTES - length - available, size));
        used = 0;
      }
      block.set(chunk, used);
      used += chunk.byteLength;
      length += part.value.byteLength;
    }
    // Decode after checking the whole byte limit. A UTF-8 character may straddle blocks.
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = "";
    for (const full of fullBlocks) text += decoder.decode(full, { stream: true });
    return JSON.parse(text + decoder.decode(block.subarray(0, used)));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw badRequest("Payload JSON invalide.");
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function parseDryRunFlag(rawValue: string | null) {
  if (rawValue === null) return undefined;

  const value = rawValue.trim().toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw badRequest("dry_run invalide.");
}

function resolveDryRun(request: Request, fallback?: boolean) {
  const parameters = new URL(request.url).searchParams;
  if ([...parameters.keys()].some((key) => key !== "dry_run") || parameters.getAll("dry_run").length > 1) {
    throw badRequest("Paramètres de batch invalides.");
  }
  const parsedFromQuery = parseDryRunFlag(
    parameters.get("dry_run")
  );
  if (typeof parsedFromQuery === "boolean") {
    return parsedFromQuery;
  }
  return fallback === true;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const body = batchOperationsSchema.parse(await parseJsonBody(request));

    const data = await executeEstimateBatch(versionId, body.operations, {
      concurrencyToken: resolveConcurrencyToken(request, body.concurrency_token),
      operationKey: body.operation_key,
      dryRun: resolveDryRun(request, body.dry_run),
      currentContentRevision: true,
    });

    const response = ok(data);
    return withPrivateNoStore(response);
  } catch (error) {
    const response = toErrorResponse(error);
    return withPrivateNoStore(response);
  }
}
