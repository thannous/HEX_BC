import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database";
import { mapSupabaseError } from "@/lib/http/api-response";
import { verticalLineSource, type VerticalLineSource } from "./vertical-line-source";

export async function readVerticalLineSources(supabase: SupabaseClient<Database>, tenantId: string,
  projectId: string, versionId: string, ids: string[]) {
  const proofs = new Map<string, VerticalLineSource>();
  for (let start = 0; start < ids.length; start += 250) {
    const result = await supabase.rpc("read_takeoff_vertical_line_sources", {
      p_tenant: tenantId, p_project: projectId, p_version: versionId, p_lines: ids.slice(start,start+250),
    });
    if (result.error) throw mapSupabaseError(result.error, "Impossible de lire les apports verticaux du devis.");
    for (const [id, proof] of Object.entries(z.record(z.uuid(), verticalLineSource).parse(result.data))) proofs.set(id,proof);
  }
  return proofs;
}
