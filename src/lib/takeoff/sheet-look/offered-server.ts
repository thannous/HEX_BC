import "server-only";

import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** Whether the company asks Claude for cards: the switch, read in the database each time. Throws when it does not answer. */
export async function sheetCardOpen(tenantId: string): Promise<boolean> {
  const { data, error } = await createServiceRoleClient().rpc("takeoff_sheet_look_is_active", { p_tenant: tenantId, p_kind: "card" });
  if (error) throw new Error(`The switch of the sheet cards could not be read (${error.code || "no answer"}).`);
  return data === true;
}

/** Whether the card is offered on a screen: no answer offers none, and the page that asks never fails for it. */
export const sheetCardOffered = (tenantId: string): Promise<boolean> => sheetCardOpen(tenantId).catch(() => false);
