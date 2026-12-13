import { createHash } from "node:crypto";

/** A consistency check for the order directory. The server still authenticates and scopes every read. */
export function orderDirectoryScope({ userId, tenantId }: { userId: string; tenantId: string }) {
  return createHash("sha256").update(`orders:${userId}:${tenantId}`).digest("hex");
}
