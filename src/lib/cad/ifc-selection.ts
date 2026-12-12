import { z } from "zod";

export const MAX_IFC_NETWORKS = 8192;
const digest = z.string().regex(/^[a-f0-9]{64}$/);

/** No model labels or external identifiers are needed to remember a document's choices. */
export const ifcSelectionSchema = z.object({
  sha256: digest,
  catalogue: digest,
  mask: z.string().min(1).max(MAX_IFC_NETWORKS).regex(/^[01]+$/),
}).strict();

export const ifcChoiceSchema = z.object({
  revision: z.number().int().min(0).max(999_999_999),
  selection: ifcSelectionSchema.nullable(),
}).strict();
export const saveIfcChoiceSchema = ifcChoiceSchema.extend({ selection: ifcSelectionSchema });
export type IfcChoice = z.infer<typeof ifcChoiceSchema>;
export type IfcSelection = z.infer<typeof ifcSelectionSchema>;
export type IfcIdentity = Omit<IfcSelection, "mask">;

export function matchesIfcChoice(selection: IfcSelection, identity: IfcIdentity, count: number) {
  return selection.sha256 === identity.sha256 && selection.catalogue === identity.catalogue && selection.mask.length === count;
}
