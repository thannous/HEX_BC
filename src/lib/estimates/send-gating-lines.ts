import { isRecord } from "@/lib/value-guards";
import type { EstimateGatingFlag, EstimateSendGatingResult } from "./gating";

export const GATING_LINES_HEADER = "X-Estimate-Line-Set";

export type GatingLine = { id: string; item_type: string };
type Lines = { ids: string[]; digest: string };

/** A single read can use the document's line ids only when both sides agree on the entire list. */
export async function gatingLines(versionId: string, rows: readonly GatingLine[]): Promise<Lines | null> {
  if (rows.length < 128 || !globalThis.crypto?.subtle) return null;
  const ids = rows.filter(row => row.item_type === "line").map(row => row.id).sort();
  if (ids.length < 128 || ids.some((id, i) => !id || id === ids[i - 1])) return null;
  try {
    const bytes = new TextEncoder().encode(JSON.stringify([versionId, ids]));
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const digest = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
    return { ids, digest };
  } catch {
    return null;
  }
}

// Four line positions per hex digit. Leave sparse, unsorted or non-line lists in their original form.
function packFlag(flag: EstimateGatingFlag, ids: string[]) {
  const { item_ids: items, ...rest } = flag;
  const size = Math.ceil(ids.length / 4);
  if (flag.count !== items.length || items.length < 8 || size >= items.length * 20) return flag;
  const digits = new Uint8Array(size);
  let next = 0;
  for (let i = 0; i < ids.length && next < items.length; i++) {
    if (ids[i] !== items[next]) continue;
    digits[i >> 2] |= 1 << (i & 3);
    next++;
  }
  if (next !== items.length) return flag;
  return { ...rest, lineMask: Array.from(digits, value => value.toString(16)).join("") };
}

export async function packGatingLines(
  versionId: string,
  rows: readonly GatingLine[],
  expected: string,
  gating: EstimateSendGatingResult & { versionUpdatedAt: string; draft: boolean }
) {
  if (![...gating.blockingFlags, ...gating.warningFlags].some(flag => flag.item_ids.length >= 8)) return { gating };
  const lines = await gatingLines(versionId, rows);
  if (!lines || lines.digest !== expected) return { gating };
  const pack = (flag: EstimateGatingFlag) => packFlag(flag, lines.ids);
  const blockingFlags = gating.blockingFlags.map(pack);
  const warningFlags = gating.warningFlags.map(pack);
  if (![...blockingFlags, ...warningFlags].some(flag => "lineMask" in flag)) return { gating };
  return { lineSet: expected, byLine: { ...gating, blockingFlags, warningFlags } };
}

function unpackFlags(flags: unknown, ids: string[]) {
  if (!Array.isArray(flags)) return null;
  const result = [];
  for (const flag of flags) {
    if (!isRecord(flag)) return null;
    if (!("lineMask" in flag)) {
      if (!Array.isArray(flag.item_ids) || flag.item_ids.some(id => typeof id !== "string" || !id.trim())) return null;
      result.push(flag);
      continue;
    }
    const { lineMask, ...rest } = flag;
    if ("item_ids" in flag || "itemIds" in flag || typeof lineMask !== "string" ||
        lineMask.length !== Math.ceil(ids.length / 4) || !/^[0-9a-f]+$/.test(lineMask)) return null;
    const items: string[] = [];
    for (let i = 0; i < lineMask.length; i++) {
      const digit = parseInt(lineMask[i], 16);
      for (let bit = 0; bit < 4; bit++) {
        if (!(digit & (1 << bit))) continue;
        const id = ids[4 * i + bit];
        if (!id) return null;
        items.push(id);
      }
    }
    if (items.length !== flag.count || !items.length) return null;
    result.push({ ...rest, item_ids: items });
  }
  return result;
}

export function unpackGatingLines(payload: Record<string, unknown>, lines: Lines | null) {
  if (!lines || payload.lineSet !== lines.digest || !isRecord(payload.byLine)) return null;
  const blockingFlags = unpackFlags(payload.byLine.blockingFlags, lines.ids);
  const warningFlags = unpackFlags(payload.byLine.warningFlags, lines.ids);
  if (!blockingFlags || !warningFlags) return null;
  return { ...payload.byLine, blockingFlags, warningFlags };
}
