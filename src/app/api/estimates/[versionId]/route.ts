import { acceptsEditorColumns, EDITOR_COLUMNS_MEDIA_TYPE, packEditorItems } from "@/lib/estimates/editor-item-columns";
import { parseSaveEstimateVersionResponse } from "@/lib/estimates/write-response-contracts";
import { validateEstimateResponse } from "@/lib/estimates/response-validation-server";

import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { patchEstimateVersionSchema } from "@/lib/estimates/schemas";
import { readUnchangedEstimateVersion } from "@/lib/estimates/read-all-items-server";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { patchEstimateVersion } from "@/lib/estimates/version-settings-server";
import { parseJsonBody, resolveConcurrencyToken, uuidRouteParam } from "@/lib/http/request";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    // The editor opens on this read. A write still in flight when the page reloads (the second write of an undo)
    // crosses it: read again rather than refuse to open the version.
    const data = await readUnchangedEstimateVersion(() => getEstimateVersionDetails(versionId, { includeEditorTaxRates: true }));
    const columns = acceptsEditorColumns(request.headers.get("Accept")) ? packEditorItems(data.items) : null;
    const response = ok(columns ? { ...data, items: columns } : data);
    if (columns) response.headers.set("Content-Type", EDITOR_COLUMNS_MEDIA_TYPE);
    response.headers.set("Vary", "Accept");
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ versionId: string }> }
) {
  try {
    const versionId = await uuidRouteParam(params, "versionId");
    const body = patchEstimateVersionSchema.parse(await parseJsonBody(request, badRequest));
    const token = resolveConcurrencyToken(request, body.updated_at);
    const data = await patchEstimateVersion(versionId, body, token);
    return ok(validateEstimateResponse(() => parseSaveEstimateVersionResponse(data, versionId)));
  } catch (error) {
    return toErrorResponse(error);
  }
}
