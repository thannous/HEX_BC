import { z } from "zod";

export const ASSISTANT_TAKEOFF_DECISION_TOOL = "lire_arbitrage_metre";
export const assistantTakeoffDecisionInput = z.strictObject({
  versionId: z.uuid(),
  lineId: z.uuid(),
});
