import { PLAN_SELECTION_LIMIT, planSelectionMessage } from "@/lib/takeoff/plan-selection-limit";
import { z } from "zod";

const digest = z.string().regex(/^[0-9a-f]{64}$/);

export const briefPlanSelectionSchema = z.array(z.object({
  id: z.string().uuid().transform((id) => id.toLowerCase()),
  version: digest,
}).strict()).max(PLAN_SELECTION_LIMIT, planSelectionMessage).refine(
  (plans) => new Set(plans.map(({ id }) => id)).size === plans.length, "Un plan ne peut être choisi qu’une fois.",
);
export type BriefPlanSelection = z.infer<typeof briefPlanSelectionSchema>;

export const briefPlanReadingState = z.enum(["analysed", "in_progress", "unverified", "not_analysed"]);
export type BriefPlanOption = BriefPlanSelection[number] & { name: string; state: z.infer<typeof briefPlanReadingState> };

export const sealedBriefPlansSchema = z.record(z.string().uuid(), z.object({ version: digest, sha256: digest }));
export type SealedBriefPlans = z.infer<typeof sealedBriefPlansSchema>;
/** Why no plan is offered for a launch with the brief although the dossier may hold some: the launch itself is not open. */
export type BriefPlanLaunchUnavailable = "takeoff_disabled" | "plan_launch_inactive";

export const BRIEF_PLAN_CHANGED = "Un plan choisi a changé ou a été retiré. Rouvrez la liste des plans avant de confirmer.";
