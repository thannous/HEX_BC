import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/types/database";
import { mapSupabaseError } from "@/lib/http/api-response";
import { verticalLineSource, type VerticalLineSource } from "./vertical-line-source";

export async function readVerticalLineSources(supabase: SupabaseClient<Database>, tenantId: string,
  projectId: string, versionId: string, lineId?: string) {
  const { data, error } = await supabase.rpc("read_takeoff_vertical_line_sources", {
    p_tenant: tenantId, p_project: projectId, p_version: versionId,
    ...(lineId ? {p_lines:[lineId]} : {}),
  });
  if (error) throw mapSupabaseError(error, "Impossible de lire les apports verticaux du devis.");
  return new Map<string, VerticalLineSource>(Object.entries(z.record(z.uuid(),verticalLineSource).parse(data)));
}
