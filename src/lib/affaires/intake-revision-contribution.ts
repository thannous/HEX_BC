import { z } from "zod";

const surfaceBinding = z.object({
  geometry_id: z.uuid(),
  page_id: z.uuid(),
  source_hash: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

export type RevisionContribution = {
  page: number;
  geometryId: string | null;
  binding?: { pageId: string; sourceHash?: string };
  quantity: number | null;
  unit: string | null;
};

type Observation = {
  page: number;
  job_id: string;
  vector_item_id: string | null;
  takeoff_item_id: string | null;
  quantity: number | null;
  unit: string | null;
  item: { job_id: string; source_page: number | null; is_excluded: boolean; quantity: number; unit: string; quantity_entry_category: string | null; binding: unknown } | null;
};

export function revisionContribution(observation: Observation): RevisionContribution {
  const { page, quantity, unit, item } = observation;
  const historical = { page, quantity, unit };
  if (observation.takeoff_item_id && (!item || item.job_id !== observation.job_id || item.is_excluded)) {
    return { ...historical, geometryId: null };
  }
  if (item?.binding != null) {
    const binding = surfaceBinding.safeParse(item.binding);
    if (!binding.success || item.source_page !== page || item.quantity_entry_category !== null)
      return { page, quantity: item.quantity, unit: item.unit, geometryId: null };
    return {
      page, geometryId: binding.data.geometry_id, quantity: item.quantity, unit: item.unit,
      binding: { pageId: binding.data.page_id, sourceHash: binding.data.source_hash },
    };
  }
  return { ...historical, geometryId: observation.vector_item_id ?? observation.takeoff_item_id };
}
