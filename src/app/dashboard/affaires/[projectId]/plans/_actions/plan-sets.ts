"use server";

import { answerRefusal } from "@/lib/http/action-refusal";
import {
  createPlanSet,
  deletePlanSet,
  parseCreatePlanSetInput,
  planSetIdSchema,
} from "@/lib/takeoff/plans";

export async function createPlanSetAction(input: unknown) {
  const payload = parseCreatePlanSetInput(input);
  return answerRefusal(() => createPlanSet(payload));
}

export async function deletePlanSetAction(setId: string) {
  const parsedSetId = planSetIdSchema.parse(setId);
  return answerRefusal(() => deletePlanSet(parsedSetId));
}
