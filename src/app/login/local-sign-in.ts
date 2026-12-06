"use server";

import { headers } from "next/headers";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { TenantRole } from "@/lib/auth/tenant-context";
import { localAccountsEnabled, localLoginOrigin, readLocalAccounts } from "./local-accounts";

export async function signInAsLocalAccount(role: TenantRole): Promise<boolean> {
  if (!localAccountsEnabled()) return false;
  const request = await headers();
  const origin = localLoginOrigin(request);
  if (!origin || request.get("origin") !== origin) return false;

  const accounts = readLocalAccounts();
  if (typeof role !== "string" || !accounts || !Object.hasOwn(accounts, role)) return false;
  try {
    const supabase = await createSupabaseServerClient("route");
    const { error } = await supabase.auth.signInWithPassword(accounts[role]);
    return !error;
  } catch {
    return false;
  }
}
