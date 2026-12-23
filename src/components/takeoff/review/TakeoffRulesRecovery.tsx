"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { fetchTakeoffReview, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";

type RecoveryInput = {
  jobId: string;
  items: ReadonlyArray<Pick<TakeoffJobDetailResponse["items"]["data"][number], "rules_stale" | "rule_results">>;
  disabled: boolean;
  beginRevision: () => number;
  getRevision: () => number;
  onRefreshed: (detail: Pick<TakeoffJobDetailResponse, "items">) => void;
};

export type TakeoffRulesRecoveryState = ReturnType<typeof useTakeoffRulesRecovery>;

/**
 * Job-level recovery, independent of quantity editing. Persisted stale lines continue to block application. The state
 * (a recompute under way) lives where this hook is called: a screen that shows the note in two places, one after the
 * other (a loading frame, then the plan's own), calls it once above both, so the second never offers a second POST.
 */
export function useTakeoffRulesRecovery({ jobId, items, disabled, beginRevision, getRevision, onRefreshed }: RecoveryInput) {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = items.some((item) => item.rules_stale);
  // Completed jobs from before targeted withdrawals can have a current rule without an actionable target.
  const canRefresh = !disabled && items.some((item) => item.rule_results?.some((result) =>
    result.status === "fail" && !result.details?.reduction_target &&
    (result.code === "ZONE_OVERLAP_DUPLICATE" || result.code === "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN")));
  async function recover() {
    if (running.current) return;
    running.current = true;
    const revision = beginRevision();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/rules/recompute`, {
        method: "POST", credentials: "same-origin", signal: AbortSignal.timeout(TAKEOFF_WRITE_REQUEST_TIMEOUT_MS),
      });
      const body = await response.json();
      if (!response.ok || body.ok !== true || typeof body.data?.pending !== "boolean") throw new Error("Recalcul indisponible. Réessayez avec le bouton.");
      const detail = await fetchTakeoffReview(jobId);
      if (getRevision() !== revision) return;
      onRefreshed(detail);
      if (body.data.pending) setError("Des règles restent à recalculer. L’application reste bloquée.");
    } catch (caught) {
      setError(userErrorMessage(caught, "Impossible de recalculer les règles."));
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return { shown: pending || canRefresh || busy || error !== null, pending, busy, error, disabled, recover };
}

/** The recovery's note: what stands, and « Recalculer les règles ». Nothing while there is nothing to recover. */
export function TakeoffRulesRecoveryNote({ recovery }: { recovery: TakeoffRulesRecoveryState }) {
  const { shown, pending, busy, error, disabled, recover } = recovery;
  if (!shown) return null;
  return <span className="flex flex-wrap items-center gap-2 text-xs" role="status">
    {(error || busy || pending) && <span>{error ?? (busy ? "Recalcul en cours…" : "Règles à recalculer")}</span>}
    <Button size="sm" variant="outline" disabled={disabled || busy} onClick={() => { void recover(); }}>
      Recalculer les règles
    </Button>
  </span>;
}

/** The recovery with its own state, for a screen that shows it in one place. */
export function TakeoffRulesRecovery(props: RecoveryInput) {
  return <TakeoffRulesRecoveryNote recovery={useTakeoffRulesRecovery(props)} />;
}
