import { createHash } from "node:crypto";

import type { TakeoffLevel } from "@/lib/takeoff/types";

export const TAKEOFF_PLAN_SET_LEVEL: TakeoffLevel = "C";

export function deriveDeterministicJobId(tenantId: string, idempotencyKey: string) {
  const seed = toHexSha256(`${tenantId}:${idempotencyKey}`);
  const bytes = Buffer.from(seed.slice(0, 32), "hex");

  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = bytes.toString("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

function toHexSha256(value: string | Buffer) {
  return createHash("sha256").update(value).digest("hex");
}
