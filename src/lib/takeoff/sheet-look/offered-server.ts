import "server-only";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { LookKind } from "./reader";

/** Whether the company asks Claude for cards, or for checks of the drawing: each has its switch, read in the database each time. Throws when it does not answer. */
export async function sheetLookOpen(tenantId: string, kind: LookKind): Promise<boolean> {
  const { data, error } = await createServiceRoleClient().rpc("takeoff_sheet_look_is_active", { p_tenant: tenantId, p_kind: kind });
  if (error) throw new Error(`The switch of the sheet looks could not be read (${error.code || "no answer"}).`);
  return data === true;
}
export const sheetCardOpen = (tenantId: string) => sheetLookOpen(tenantId, "card");

/** Whether the card is offered on a screen: no answer offers none, and the page that asks never fails for it. */
export const sheetCardOffered = (tenantId: string): Promise<boolean> => sheetCardOpen(tenantId).catch(() => false);
