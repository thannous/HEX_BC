import { ok, toErrorResponse } from "@/lib/http/api-response";
import { assemblyPriceOptionsQuerySchema } from "@/lib/estimates/schemas";
import { getAssemblyPriceOptions } from "@/lib/estimates/kit-price-sources-server";

/** Kits lot B: the article lines of the kits about to be inserted, with their reference price and valid tariffs. */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const query = assemblyPriceOptionsQuerySchema.parse({
      version_id: searchParams.get("versionId"),
      assembly_ids: (searchParams.get("assemblyIds") ?? "").split(",").map((value) => value.trim()).filter(Boolean),
    });
    const data = await getAssemblyPriceOptions({ versionId: query.version_id, assemblyIds: query.assembly_ids });
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}
