"use server";

import { revalidatePath } from "next/cache";
import { writeFinancePlan } from "@/lib/finance/server";

export async function saveFinance(tenantId: string, revision: string | null, input: unknown) {
  const result = await writeFinancePlan(tenantId, revision, input);
  if (result.revision) revalidatePath("/dashboard/finance");
  return result;
}
