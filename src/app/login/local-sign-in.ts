"use server";

import { headers } from "next/headers";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { TenantRole } from "@/lib/auth/tenant-context";
import { localAccountsEnabled, localLoginHost, readLocalAccounts } from "./local-accounts";

export async function signInAsLocalAccount(role: TenantRole): Promise<boolean> {
  if (!localAccountsEnabled()) return false;
  const request = await headers();
  const host = localLoginHost(request);
  if (!host || request.get("origin") !== `http://${host}`) return false;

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
