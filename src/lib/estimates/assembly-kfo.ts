import { automaticSupplyFactor, type FoProvisionBySupplyTypeId } from "./fo-provision";
import { asRecord } from "@/lib/value-guards";

/** An unmarked non-neutral coefficient predates the mode flag and is a fixed value.
 * Keep historical unclassified inputs until a family or an explicit mode is chosen. */
export function isAutomaticAssemblyKfo(value: number, metadata: unknown, familyId?: string | null) {
  const manual = asRecord(metadata)?.k_fo_manual;
  return typeof manual === "boolean" ? !manual : value === 1 && Boolean(familyId);
}

export function assemblyKfo(
  value: number,
  metadata: unknown,
  familyId: string | null | undefined,
  transport: string | null | undefined,
  company: FoProvisionBySupplyTypeId,
) {
  const automatic = isAutomaticAssemblyKfo(value, metadata, familyId);
  const kFo = automatic && (!familyId || company.has(familyId.toLowerCase()))
    ? automaticSupplyFactor(familyId, company, transport)
    : value;
  return { kFo, automatic };
}
