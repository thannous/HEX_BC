import "server-only";

import { ANSWER_RULE, strictOpenAiSchema } from "@/lib/ai/access/openai-api";
import { OPENAI_PRICE_TABLE } from "@/lib/ai/access/openai-pricing";
import { tileAnswerSchema } from "./answer";
import type { PromptPart } from "./prompt";
import { OBJECT_READER } from "./reader";

/**
 * The exact body of one zone's request, as the member's key adapter (openai-api.ts) sends a structured call, with what
 * its transport does not carry yet: parts in order, the picture at its own size, and the end of the constant part.
 * Written by the bench, for a person to read or send; request.test.ts compares it with the adapter's own body.
 */
export function objectRequestBody(parts: readonly PromptPart[], kinds: readonly string[]) {
  const schema = strictOpenAiSchema(tileAnswerSchema(kinds));
  if (!schema) throw new Error("The answer's schema is outside the provider's strict subset.");
  return {
    model: OBJECT_READER.model,
    reasoning: { effort: OBJECT_READER.effort },
    input: [{ role: "developer", content: ANSWER_RULE }, { role: "user", content: parts.map((part) => (part.type === "text"
      ? { type: "input_text", text: part.text, ...(part.endOfPrefix ? { prompt_cache_breakpoint: { mode: "explicit" } } : {}) }
      : { type: "input_image", image_url: `data:image/png;base64,${part.data}`, detail: OBJECT_READER.detail })) }],
    text: { format: { type: "json_schema", name: "mergeone_extraction", schema, strict: true } },
    store: false,
    max_output_tokens: OBJECT_READER.outputCap,
    service_tier: OPENAI_PRICE_TABLE.serviceTier,
    prompt_cache_options: { mode: "explicit" },
  };
}
