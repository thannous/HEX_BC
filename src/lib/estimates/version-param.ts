import { notFound } from "next/navigation";

import { UUID_PATTERN } from "@/lib/value-guards";

/**
 * The version an address names. A malformed id names none: answered before any read, which the database would refuse
 * (22P02) and the monitoring would then take for a failure.
 */
export async function estimateVersionParam(params: Promise<{ versionId: string }>) {
  const { versionId } = await params;
  if (!UUID_PATTERN.test(versionId)) notFound();
  return versionId;
}
