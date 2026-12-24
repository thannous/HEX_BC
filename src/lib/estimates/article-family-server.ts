import type { SupabaseClient } from "@supabase/supabase-js";

import { articleFoTypeId } from "@/lib/estimates/fo-price-origin";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";

type Article = Parameters<typeof articleFoTypeId>[0];

/** The FO family each of these articles gives a line. The company's families are read only when a text has to name one. */
export async function readArticleFoTypes(supabase: SupabaseClient<Database>, tenantId: string, articles: readonly Article[]) {
  const named = articles.some((article) => !article.supply_type_id && article.product_type?.trim());
  const { data, error } = named
    ? await readAllRows(() => supabase.from("supply_types").select("id, code, name", { count: "exact" }).eq("tenant_id", tenantId))
    : { data: [], error: null };
  if (error) throw mapSupabaseError(error, "Impossible de charger les familles de fourniture.");
  return (article: Article) => articleFoTypeId(article, data ?? []);
}
