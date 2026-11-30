import { createClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database";

/**
 * A real supabase-js client whose fetch records each PostgREST request of the analysis progress poll and answers it
 * from fictional rows: the marker row on the tenant, the tenant's flag, one affaire of the member, and pieces.
 */
export function createAnalysisProgressSupabaseFake({ tenantId, projectId }: { tenantId: string; projectId: string }) {
  const state = {
    sent: [] as Array<{ table: string; params: URLSearchParams }>,
    markerRow: {} as Record<string, unknown>,
    documents: { live: [] as Record<string, unknown>[], ended: [] as Record<string, unknown>[] },
    reset() {
      this.sent.length = 0;
      this.markerRow = { id: tenantId, documentLive: [], documentEnd: [], requests: [], jobLive: [], flag: [{ enabled: true }] };
      this.documents = { live: [], ended: [] };
    },
  };
  state.reset();

  function answer(table: string, params: URLSearchParams): unknown[] {
    if (table === "tenants") return [params.get("select")?.includes("documentLive:") ? state.markerRow : { id: tenantId }];
    if (table === "feature_flags") return [{ enabled: true }];
    if (table === "estimate_projects") return [{ id: projectId }];
    if (table === "affaire_intake_documents") {
      return params.get("or")?.includes("classification_status.in.") ? state.documents.ended : state.documents.live;
    }
    return [];
  }

  const supabase = createClient<Database>("http://127.0.0.1:54321", "fixture-public-key", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        const table = url.pathname.replace("/rest/v1/", "");
        state.sent.push({ table, params: url.searchParams });
        return new Response(JSON.stringify(answer(table, url.searchParams)), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
  });
  return { supabase, state };
}
