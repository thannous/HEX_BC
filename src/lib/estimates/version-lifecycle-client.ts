import { GATING_LINES_HEADER, gatingLines, unpackGatingLines, type GatingLine } from "@/lib/estimates/send-gating-lines";
import { fetchEstimateEditorData } from "@/lib/estimates/editor-read-client";
import { estimateSendBlockersSchema, type DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import { displaySendBlockers, sendControlLineIds } from "@/lib/estimates/send-blockers";
import { toNumber, toBooleanValue, getRootPayload, pickArray } from "@/lib/estimates/client-json";
import { requestJson } from "@/lib/estimates/client-requests";
import { parseEstimateStatusResponse } from "@/lib/estimates/write-response-contracts";
import type { EstimateStatus } from "@/lib/estimates/status";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";
import type { EstimateVersionRow } from "@/lib/estimates/editor-items";

export type EstimateSendGatingFlag = {
  key: string;
  category?:
    | "documents"
    | "register"
    | "estimate_quality"
    | "pdf"
    | "approvals";
  severity: "blocking" | "warning";
  count: number;
  itemIds: string[];
  label: string;
  description: string;
  details?: Record<string, unknown>;
};

export type EstimateSendGatingResponse = {
  versionUpdatedAt?: string;
  draft?: boolean;
  canSend: boolean;
  blockingFlags: EstimateSendGatingFlag[];
  warningFlags: EstimateSendGatingFlag[];
  stalePriceDays: number;
  checkedAt: string;
};

function parseEstimateSendGatingFlag(
  value: unknown
): EstimateSendGatingFlag | null {
  if (!isRecord(value)) return null;

  const key = toNonEmptyString(value.key);
  const categoryRaw = toNonEmptyString(value.category);
  const severityRaw = toNonEmptyString(value.severity);
  const count = toNumber(value.count);
  const label = toNonEmptyString(value.label);
  const description = toNonEmptyString(value.description);
  const itemIdsRaw = pickArray(value, ["item_ids", "itemIds"]);
  const itemIds = itemIdsRaw
    .map((itemId) => toNonEmptyString(itemId))
    .filter((itemId): itemId is string => Boolean(itemId));

  if (
    !key ||
    !severityRaw ||
    (severityRaw !== "blocking" && severityRaw !== "warning") ||
    count === null ||
    !label ||
    !description
  ) {
    return null;
  }

  return {
    key,
    category:
      categoryRaw === "documents" ||
      categoryRaw === "register" ||
      categoryRaw === "estimate_quality" ||
      categoryRaw === "pdf" ||
      categoryRaw === "approvals"
        ? categoryRaw
        : undefined,
    severity: severityRaw,
    count,
    itemIds,
    label,
    description,
    details: isRecord(value.details)
      ? (value.details as Record<string, unknown>)
      : undefined,
  };
}

function parseEstimateSendGatingResponse(
  payload: unknown
): EstimateSendGatingResponse | null {
  const root = getRootPayload(payload);
  if (!isRecord(root)) return null;

  const canSend = toBooleanValue(root.canSend) ?? toBooleanValue(root.can_send);
  const stalePriceDays =
    toNumber(root.stalePriceDays) ?? toNumber(root.stale_price_days);
  const checkedAt =
    toNonEmptyString(root.checkedAt) ?? toNonEmptyString(root.checked_at);
  const blockingRaw = pickArray(root, ["blockingFlags", "blocking_flags"]);
  const warningRaw = pickArray(root, ["warningFlags", "warning_flags"]);

  if (canSend === null || stalePriceDays === null || !checkedAt) {
    return null;
  }

  return {
    ...(typeof root.versionUpdatedAt === "string" && { versionUpdatedAt: root.versionUpdatedAt }),
    ...(typeof root.draft === "boolean" && { draft: root.draft }),
    canSend,
    stalePriceDays,
    checkedAt,
    blockingFlags: blockingRaw
      .map((entry) => parseEstimateSendGatingFlag(entry))
      .filter((entry): entry is EstimateSendGatingFlag => entry !== null),
    warningFlags: warningRaw
      .map((entry) => parseEstimateSendGatingFlag(entry))
      .filter((entry): entry is EstimateSendGatingFlag => entry !== null),
  };
}

export async function updateEstimateStatus(
  versionId: string,
  status: EstimateStatus,
  updatedAtToken: string,
  options: { force?: boolean } = {}
): Promise<EstimateVersionRow> {
  const payload = await requestJson(
    `/api/estimates/${versionId}/status`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "If-Match": updatedAtToken,
      },
      body: JSON.stringify({
        status,
        updated_at: updatedAtToken,
        force: options.force === true ? true : undefined,
      }),
    },
    "Impossible de mettre à jour le statut.",
    value => parseEstimateStatusResponse(value, versionId, status),
    { mutation: { versionId: versionId, structural: false } }
  );

  return payload.version;
}

export async function fetchEstimateSendGating(
  versionId: string, signal?: AbortSignal, confirmedItems?: readonly GatingLine[]
): Promise<EstimateSendGatingResponse> {
  const lines = confirmedItems && await gatingLines(versionId, confirmedItems);
  const payload = await requestJson<unknown>(
    `/api/estimates/${versionId}/gating`,
    {
      method: "GET", signal,
      ...(lines && { headers: { [GATING_LINES_HEADER]: lines.digest } }),
    },
    "Impossible de vérifier les préconditions d'envoi."
  );

  const root = getRootPayload(payload);
  if (isRecord(root) && ("byLine" in root || "lineSet" in root)) {
    if (!lines) throw new Error("Impossible de lire les préconditions d'envoi.");
    const full = unpackGatingLines(root, lines);
    const parsed = full && parseEstimateSendGatingResponse(full);
    if (full && parsed && typeof parsed.versionUpdatedAt === "string" && typeof parsed.draft === "boolean" &&
        parsed.blockingFlags.length === full.blockingFlags.length &&
        parsed.warningFlags.length === full.warningFlags.length) return parsed;
    // A malformed compact response cannot clear an alert. Ask for the ordinary format once.
    return fetchEstimateSendGating(versionId, signal);
  }
  const parsed = parseEstimateSendGatingResponse(
    isRecord(root) && root.gating !== undefined ? root.gating : root
  );

  if (!parsed) {
    throw new Error("Impossible de lire les préconditions d'envoi.");
  }

  return parsed;
}

/** Read the page's correction links. A previous server may ignore the view and return a full verdict instead. */
export async function fetchEstimateSendBlockers(versionId: string, updatedAt: string, signal?: AbortSignal): Promise<DisplaySendBlocker[]> {
  const payload = await requestJson<unknown>(
    `/api/estimates/${versionId}/gating?view=blockers`,
    { method: "GET", signal },
    "Impossible de vérifier les préconditions d'envoi."
  );
  const data = getRootPayload(payload);
  if (isRecord(data) && "blockers" in data) {
    const parsed = estimateSendBlockersSchema.safeParse(data);
    if (parsed.success && parsed.data.draft && parsed.data.versionId === versionId && parsed.data.versionUpdatedAt === updatedAt) return parsed.data.blockers;
  } else if (isRecord(data) && isRecord(data.gating) && Array.isArray(data.gating.blockingFlags)) {
    const legacy = parseEstimateSendGatingResponse(data.gating);
    if (legacy && legacy.draft === true && legacy.versionUpdatedAt === updatedAt && legacy.blockingFlags.length === data.gating.blockingFlags.length) {
      const flags = legacy.blockingFlags;
      const needsLines = flags.some(flag => sendControlLineIds(flag, versionId).length > 0);
      signal?.throwIfAborted();
      const editor = needsLines ? await fetchEstimateEditorData(versionId) : null;
      if (editor && (editor.version.updated_at !== updatedAt || editor.version.status !== "draft")) {
        throw new Error("La version du devis a changé.");
      }
      return displaySendBlockers(flags.map(({ itemIds, ...flag }) => ({ ...flag, item_ids: itemIds })), versionId, editor?.items ?? []);
    }
  }
  throw new Error("Impossible de lire les préconditions d'envoi.");
}
