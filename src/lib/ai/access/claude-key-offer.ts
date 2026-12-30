import "server-only";

import type { AiAccessOwner } from "@/lib/ai/access/api-key-store";
import { claudeKeyAccess } from "@/lib/ai/access/claude-api";
import type { ClaudeKeyAccessState } from "@/lib/ai/access/contracts";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** `closed`: the company no longer reads with Claude, the key can only be removed. */
export type ClaudeKeyView = ClaudeKeyAccessState & { closed?: true };

/** Whether one of the two readings by Claude is open to this company. The database decides; no answer counts as closed. */
export async function claudeKeyOpen(tenantId: string): Promise<boolean> {
  try {
    const service = createServiceRoleClient();
    const answers = await Promise.all((["card", "check"] as const)
      .map((kind) => service.rpc("takeoff_sheet_look_is_active", { p_tenant: tenantId, p_kind: kind })));
    return answers.some(({ data, error }) => !error && data === true);
  } catch {
    return false;
  }
}

/** What the member may see of a Claude key; null for nothing at all. A key still saved outlives the switch, to be removed. */
export async function claudeKeyView(owner: AiAccessOwner): Promise<ClaudeKeyView | null> {
  if (await claudeKeyOpen(owner.tenantId)) return claudeKeyAccess().state(owner);
  const left = await claudeKeyAccess().state(owner).catch(() => null);
  return left?.status === "saved" ? { ...left, closed: true } : null;
}

/** Decided with the page: a browser prints every 404 in its console, so where nothing is offered it asks nothing. */
export async function claudeKeyOffered(owner: AiAccessOwner): Promise<boolean> {
  return isLocalChatGptEnabled() && await claudeKeyView(owner).then((view) => view !== null, () => false);
}
