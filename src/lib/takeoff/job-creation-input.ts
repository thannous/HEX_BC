import { sha256Uuid } from "@/lib/takeoff/sha256";

/** The id of a job, or of what is recorded under the same rule: the same company and key, the same id. */
export const deriveDeterministicJobId = (tenantId: string, idempotencyKey: string) => sha256Uuid(`${tenantId}:${idempotencyKey}`);
