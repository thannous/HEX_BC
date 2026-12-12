import { z } from "zod";

// Only a deliberate brief edit sets a rule. Unsourced observations can also be generated.
export const scopeInstructionSchema = z.strictObject({
  text: z.string().trim().min(1).max(900),
  mode: z.enum(["areas", "filters"]),
});
export type ScopeInstruction = z.infer<typeof scopeInstructionSchema>;

export function readScopeInstruction(metadata: unknown) {
  if (!metadata || typeof metadata !== "object" || !("scope_instruction" in metadata)) return undefined;
  const value = metadata.scope_instruction;
  // A malformed restriction cannot silently turn into an unrestricted launch.
  return value == null ? undefined : scopeInstructionSchema.parse(value);
}

export function sameInstruction(a?: ScopeInstruction, b?: ScopeInstruction) {
  return a?.text === b?.text && a?.mode === b?.mode;
}
