import type { DimensionVariantProposal } from "@/lib/estimates/assembly-dimension-variants";
import {
  dimensionVariantProposalSchema,
  dimensionVariantsCreationSchema,
  type CreateDimensionVariantsInput,
  type DimensionVariantsCreation,
} from "@/lib/estimates/assembly-dimension-variants-contract";
import { jsonRequest } from "@/lib/estimates/client-http";
import { requestJson } from "@/lib/estimates/client-requests";

const path = (assemblyId: string) => `/api/estimates/assemblies/${encodeURIComponent(assemblyId)}/dimension-variants`;

/** « Décliner sur d'autres dimensions »: the sizes and articles proposed for a model kit. */
export async function fetchDimensionVariantProposal(assemblyId: string, signal?: AbortSignal): Promise<DimensionVariantProposal> {
  return requestJson(
    path(assemblyId),
    { method: "GET", signal },
    "Impossible de préparer la déclinaison du kit.",
    (value) => dimensionVariantProposalSchema.parse(value) as DimensionVariantProposal
  );
}

/** Creates the kits kept in the grid: those created and those that were not (name taken, write refused). */
export async function createDimensionVariants(
  assemblyId: string,
  input: CreateDimensionVariantsInput
): Promise<DimensionVariantsCreation> {
  return requestJson(
    path(assemblyId),
    jsonRequest("POST", input),
    "Impossible de créer les kits déclinés.",
    (value) => dimensionVariantsCreationSchema.parse(value)
  );
}
