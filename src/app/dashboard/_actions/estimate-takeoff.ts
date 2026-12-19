"use server";

import { z } from "zod";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { ApiError } from "@/lib/http/api-error";
import { estimateLineTakeoffPlan } from "@/lib/takeoff/estimate-line-plan-server";

export async function readEstimateLineTakeoffPlan(versionId: string, lineId: string) {
  try {
    const member = await getAuthenticatedContext();
    const result = await estimateLineTakeoffPlan(member, z.uuid().parse(versionId), z.uuid().parse(lineId));
    return { ok: true as const, href: result.href, planCount: result.planCount };
  } catch (error) {
    return { ok: false as const, error: error instanceof ApiError && error.status === 409
      ? error.message : "Impossible d’ouvrir le poste de métré associé à cette ligne." };
  }
}
