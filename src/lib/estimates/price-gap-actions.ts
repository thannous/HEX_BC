"use server";

import { z } from "zod";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { IN_FILTER_CHUNK_SIZE } from "@/lib/supabase/in-chunks";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const readInput = z.object({ versionId: z.uuid(), fingerprints: z.array(digest).max(IN_FILTER_CHUNK_SIZE) });
const writeInput = z.object({ versionId: z.uuid(), sessionId: z.uuid(), fingerprint: digest, reason: z.string().trim().min(1).max(1000) });

export async function readPriceGapReasons(versionId: string, fingerprints: string[]) {
  const valid = readInput.safeParse({ versionId, fingerprints });
  if (!valid.success) return { data: null, error: "invalid" };
  const client = await createSupabaseServerClient();
  const { data, error } = await client.rpc("read_estimate_price_gap_reviews", {
    p_version_id: valid.data.versionId, p_fingerprints: valid.data.fingerprints,
  });
  return { data, error: error?.code ?? null };
}

export async function savePriceGapReason(input: z.input<typeof writeInput>) {
  const valid = writeInput.safeParse(input);
  if (!valid.success) return { data: null, error: "invalid" };
  const { versionId, sessionId, fingerprint, reason } = valid.data;
  const client = await createSupabaseServerClient();
  const { data, error } = await client.rpc("justify_estimate_price_gap", {
    p_version_id: versionId, p_session_id: sessionId, p_fingerprint: fingerprint, p_reason: reason,
  });
  return { data, error: error?.code ?? null };
}
