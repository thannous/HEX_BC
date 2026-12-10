import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import { createDimensionVariantsSchema } from "@/lib/estimates/assembly-dimension-variants-contract";
import {
  createDimensionVariants,
  getDimensionVariantProposal,
} from "@/lib/estimates/assembly-dimension-variants-server";
import { parseJsonBody, uuidRouteParam } from "@/lib/http/request";

/** « Décliner sur d'autres dimensions »: the grid of a model kit (active company). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ assemblyId: string }> }
) {
  try {
    const assemblyId = await uuidRouteParam(params, "assemblyId");
    return ok(await getDimensionVariantProposal(assemblyId));
  } catch (error) {
    return toErrorResponse(error);
  }
}

/** Creates the kits kept in the grid; a kit not created is reported, the others stay. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ assemblyId: string }> }
) {
  try {
    const assemblyId = await uuidRouteParam(params, "assemblyId");
    const body = createDimensionVariantsSchema.parse(await parseJsonBody(request, badRequest));
    return ok(await createDimensionVariants(assemblyId, body));
  } catch (error) {
    return toErrorResponse(error);
  }
}
