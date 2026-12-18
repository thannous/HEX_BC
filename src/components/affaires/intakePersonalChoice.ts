import type { IntakeAiChoice, IntakeAiOptions } from "@/lib/affaires/intake-ai-settings";
import { defaultAiRequestSettings, type AiRequestSettingsValue } from "@/lib/ai/request-settings";

/** Never substitute another payer or use the classification rules when the chosen connection is missing. */
export function intakePersonalChoice(
  data: IntakeAiOptions,
  { source, preferences }: AiRequestSettingsValue = defaultAiRequestSettings(data.defaultSource, data.sources),
): IntakeAiChoice | null {
  if (!source || source === "decisions" || !preferences || !data.sources[source]?.available) return null;
  const expectedConnectionId = source === "chatgpt_plan" ? data.planConnectionId : data.keyConnectionId;
  if (!expectedConnectionId) return null;
  return { source, model: preferences.model, effort: preferences.reasoningEffort, expectedConnectionId };
}
