import type { UserProfile } from "@/lib/auth/user-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";

type Identity = Pick<UserProfile, "id" | "tenant_id" | "tenant_role">;
type PendingWorkbook = { ticket: string; user: string; tenant: string; file: File; expires: number };

// One tab, one intended workspace. Neither file bytes nor filenames go in browser storage or the URL.
let pending: PendingWorkbook | undefined;
const lifetime = 60_000;

export function offerWorkbookFile(file: File, profile: Identity): string | null {
  if (!profile.tenant_id || !profile.tenant_role || !canAddToCatalogue(profile.tenant_role)) return null;
  const ticket = crypto.randomUUID();
  pending = { file, ticket, user: profile.id, tenant: profile.tenant_id, expires: Date.now() + lifetime };
  window.setTimeout(() => { if (pending?.ticket === ticket) pending = undefined; }, lifetime);
  return ticket;
}

export function takeWorkbookFile(ticket: string, profile: Identity): File | null {
  const match = pending;
  if (!match || match.ticket !== ticket) return null;
  pending = undefined;
  if (match.user !== profile.id || match.tenant !== profile.tenant_id || Date.now() >= match.expires ||
    !profile.tenant_role || !canAddToCatalogue(profile.tenant_role)) return null;
  return match.file;
}
