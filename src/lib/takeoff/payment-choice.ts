import { z } from "zod";
import { MAX_CEILING_CENTS } from "@/lib/ai/request-ceilings";

export const takeoffPaymentChoiceSchema = z.object({
  source: z.enum(["chatgpt_plan", "personal_api_key"]).optional(),
  useProfile: z.literal(true).optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.string().trim().min(1).max(32).nullish(),
  expectedConnectionId: z.string().min(1).max(200),
  /** Required when paying with a personal key. The current configuration must still match this amount. */
  expectedMaxCostCents: z.number().int().positive().optional(),
}).strict();

/** Only a new launch can customize its cap. Other gestures keep the regular payment contract. */
export const takeoffLaunchPaymentChoiceSchema = takeoffPaymentChoiceSchema.extend({
  customCeiling: z.strictObject({
    euroCents: z.number().int().positive().max(MAX_CEILING_CENTS),
    expectedDefaultCostCents: z.number().int().positive(),
  }).optional(),
});

export type TakeoffPaymentChoice = z.input<typeof takeoffLaunchPaymentChoiceSchema>;

export const TAKEOFF_NANO_USD_PER_CENT = 10_000_000;
export const TAKEOFF_PAYMENT_SETTINGS_CHANGED = "TAKEOFF_PAYMENT_SETTINGS_CHANGED";
export const TAKEOFF_PAYMENT_CHOICE_REQUIRED = "TAKEOFF_PAYMENT_CHOICE_REQUIRED";
