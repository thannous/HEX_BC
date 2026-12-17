import { badRequest, ok, toErrorResponse } from "@/lib/http/api-response";
import {
  createEstimateAssemblySchema,
  listEstimateAssembliesQuerySchema,
} from "@/lib/estimates/schemas";
import { createEstimateAssembly, listEstimateAssemblies } from "@/lib/estimates/assemblies-server";
import { parseJsonBody, parsePositiveIntParam } from "@/lib/http/request";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);

    const filters = searchParams.get("browse");
    let browse: unknown;
    if (filters !== null) {
      if (filters.length > 3000) throw badRequest("Filtres trop longs.");
      try { browse = JSON.parse(filters); }
      catch { throw badRequest("Filtres de bibliothèque invalides."); }
    }
    const query = listEstimateAssembliesQuerySchema.parse({
      browse,
      search: searchParams.get("search"),
      scope: searchParams.get("scope") ?? undefined,
      limit: parsePositiveIntParam(searchParams.get("limit"), badRequest) ?? 20,
      order: searchParams.get("order") ?? undefined,
    });

    const data = await listEstimateAssemblies(query);
    return ok(data);
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const body = createEstimateAssemblySchema.parse(await parseJsonBody(request, badRequest));
    const data = await createEstimateAssembly(body);
    return ok(data, 201);
  } catch (error) {
    return toErrorResponse(error);
  }
}
