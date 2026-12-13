import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { DevisRecord } from "@/lib/purchase-orders/devis-response";
import { DEVIS_BUCKET } from "@/lib/storage/buckets";
import type { Database } from "@/types/database";

export const DEVIS_LINK_SECONDS = 600;
const BATCH_SIZE = 24;
type Link = { data: { signedUrl: string } | null; error: { message: string } | null };
type Storage = SupabaseClient<Database>["storage"];

function matchesObject(value: string, path: string) {
  const url = URL.parse(value);
  return url && url.pathname.endsWith(`/object/sign/${DEVIS_BUCKET}/${path}`) && url.searchParams.get("token");
}

/** After the order and documents are read with the user's session. Never pair
 * a link by array position: Storage can reorder results or omit a denied path. */
export async function signDevisLinks(
  storage: Storage,
  orderId: string,
  records: readonly Pick<DevisRecord, "storage_path">[]
): Promise<Link[]> {
  if (!records.length) return [];
  const bucket = storage.from(DEVIS_BUCKET);
  const prefix = `purchase-orders/${orderId}/`;
  const links: Link[] = [];
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    const paths = records.slice(offset, offset + BATCH_SIZE).map(record => record.storage_path);
    if (paths.length > 1 && new Set(paths).size === paths.length &&
        paths.every(path => path.startsWith(prefix) && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(path.slice(prefix.length)))) {
      // An older Storage endpoint can also reply with a payload the SDK rejects.
      const batch = await bucket.createSignedUrls(paths, DEVIS_LINK_SECONDS).catch(() => null);
      const data = batch?.data;
      if (Array.isArray(data) && data.length === paths.length) {
        const byPath = new Map<string, string>();
        for (const row of data) {
          if (row?.path && !row.error && row.signedUrl && matchesObject(row.signedUrl, row.path)) {
            byPath.set(row.path, row.signedUrl);
          }
        }
        if (paths.every(path => byPath.has(path))) {
          for (const path of paths) links.push({ data: { signedUrl: byPath.get(path)! }, error: null });
          continue;
        }
      }
    }

    // Same bucket, user and expiry for older names and incomplete batches.
    // The page can show available links. The API keeps its first error.
    links.push(...await Promise.all(paths.map(path => bucket.createSignedUrl(path, DEVIS_LINK_SECONDS))));
  }
  return links;
}
