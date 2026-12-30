import "server-only";
import { createHash } from "node:crypto";
import type { PipeTraceSheet } from "@/lib/takeoff/pipe-trace-contracts";
import { pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { PIPE_TRACE_SCOPE_READING_VERSION } from "@/lib/takeoff/vectors/pipe-trace";
import { EXTENTS_TO_CHECK } from "@/lib/takeoff/vectors/items";
import { PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

/** `included`: what a card proposes is a pipe like the others once a person includes it, and only then, whatever its name says. */
export function pipeTraceExcluded(designation: string | null, exclusionReason: string | null, geometry: unknown, included = false) {
  const stored = geometry as { kind?: string; groups?: string[]; proposed?: true } | null;
  if (stored?.kind !== "network") return false;
  const namedOutside = (value: string) =>
    /\b(?:hors perimetre|existant(?:e|es|s)? (?:a conserver|conserve(?:e|es|s)?))\b/u.test(
      value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[_-]/g, " "),
    );
  return Boolean(
    (stored.proposed ? !included : EXTENTS_TO_CHECK.some((words) => designation?.includes(words))) ||
    namedOutside(designation ?? "") ||
    namedOutside(exclusionReason ?? "") ||
    (stored.groups?.length && stored.groups.every(namedOutside)),
  );
}

type TraceGroupRow = { takeoff_item_id: string; geometry: unknown };

/** Before scope-aware measurement, the saved groups of an unsized line may also describe a sized pipe of its family. */
export function ambiguousOldTraceItems(rows: TraceGroupRow[], readingVersion: number) {
  const ambiguous = new Set<string>();
  if (readingVersion >= PIPE_TRACE_SCOPE_READING_VERSION) return ambiguous;
  const groups = new Map<string, Set<string>>();
  const candidates = rows.flatMap((row) => {
    const geometry = row.geometry as {
      kind?: string;
      network?: NetworkCode | null;
      dn?: number | null;
      groups?: string[];
    } | null;
    if (geometry?.kind !== "network" || !geometry.network || !geometry.groups?.length) return [];
    const family = PARENT_NETWORK[geometry.network] ?? geometry.network;
    if (geometry.dn == null) return [{ id: row.takeoff_item_id, family, groups: geometry.groups }];
    const sized = groups.get(family) ?? new Set<string>();
    geometry.groups.forEach((group) => sized.add(group));
    groups.set(family, sized);
    return [];
  });
  for (const candidate of candidates)
    if (candidate.groups.some((group) => groups.get(candidate.family)?.has(group))) ambiguous.add(candidate.id);
  return ambiguous;
}

export function pipeTraceSheet(
  source: TakeoffPreparationSource,
  current: TakeoffPreparationSource | undefined,
  pageId: string,
  pageNumber: number,
  reading: VectorPageRecord,
  resolved: boolean,
  canEdit: boolean,
  rows: Array<{ takeoff_item_id: string; geometry: unknown; pipe_trace_excluded?: true }>,
): PipeTraceSheet {
  const retained = Boolean(
    resolved &&
    current &&
    current.active &&
    current.confirmed &&
    current.kind === "plan" &&
    current.source_version === source.source_version &&
    current.revision === source.revision &&
    (!current.content_hash || current.content_hash === source.content_hash) &&
    current.plan_set_id === source.plan_set_id &&
    (!current.pages.length || current.pages.includes(pageNumber)),
  );
  const scaleUsable = reading.mode !== "raster" && pipeTraceScaleUsable(reading.scale);
  const digest = createHash("sha256").update(
    JSON.stringify([
      1,
      source.document_id,
      source.content_hash,
      source.source_version,
      source.revision,
      pageId,
      pageNumber,
      reading.scale,
      reading.reading_version,
      reading.scope_review_networks ?? [],
    ]),
  );
  // Rows arrive in item-id order from the reader. Include exactly the topology used for proposal and validation.
  for (const row of rows) {
    const geometry = row.geometry as {
      kind: string;
      segments_m: unknown;
      scale_zone?: number;
      material: unknown;
      dn: unknown;
      network: unknown;
    };
    if (geometry.kind === "network")
      digest.update(
        JSON.stringify([
          row.takeoff_item_id,
          row.pipe_trace_excluded ?? false,
          geometry.network,
          geometry.material,
          geometry.dn,
          geometry.segments_m,
          ...(geometry.scale_zone === undefined ? [] : [geometry.scale_zone]),
        ]),
      );
  }
  return {
    name: source.document_name,
    index: source.revision,
    source_sha256: source.content_hash!,
    revision: digest.digest("hex"),
    retained,
    scale_usable: scaleUsable,
    can_validate: canEdit && retained && scaleUsable,
  };
}
