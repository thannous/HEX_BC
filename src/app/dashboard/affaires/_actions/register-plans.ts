"use server";

import { applyRegisterPlanDecision, readRegisterPlans } from "@/lib/affaires/register-plan-server";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";

export async function readRegisterPlansAction(input: Parameters<typeof readRegisterPlans>[0]) {
  return runSafeTakeoffAction(() => readRegisterPlans(input));
}

export async function applyRegisterPlanDecisionAction(input: Parameters<typeof applyRegisterPlanDecision>[0]) {
  return runSafeTakeoffAction(() => applyRegisterPlanDecision(input));
}
