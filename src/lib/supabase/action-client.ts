/**
 * The signed-in account may have changed in another tab while the SDK was loading.
 * Refuse a stale form before submitting it. Authorization stays with the RPC and RLS.
 */
export async function loadActionClient(expectedUserId: string | undefined) {
  if (!expectedUserId) return null;
  const { createSupabaseBrowserClient } = await import("./client");
  const client = createSupabaseBrowserClient();
  const { data, error } = await client.auth.getSession();
  return !error && data.session?.user.id === expectedUserId ? client : null;
}

export const SESSION_CHANGED = "Votre session a changé. Rechargez la page avant de continuer.";
