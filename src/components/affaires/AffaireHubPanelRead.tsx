"use client";

import { useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { AffaireHubPanel, AffaireHubPanelData } from "@/lib/affaires/hub-panels";

type Outcome = { status: "loaded" } | { status: "failed"; message: string };

/**
 * `server`: the first response carried the panel (its props). `idle`: left out, its section is closed. Then `loading`
 * until a first read answers, `loaded` with the data, or `failed` with nothing to show. A later read (a new server
 * render, a retry) keeps the data on screen: `loaded` again when it answers, `loaded` with its `failure` when it fails.
 */
export type AffaireHubPanelRead<Panel extends AffaireHubPanel> =
  | { status: "server" | "idle" | "loading" }
  | { status: "loaded"; data: AffaireHubPanelData[Panel]; failure?: string }
  | { status: "failed"; message: string };

async function readPanel<Panel extends AffaireHubPanel>(projectId: string, panel: Panel, versionId: string | null, signal: AbortSignal) {
  // The page's own address carries the panel's filters (register, journal, timeline page), as it does for the server.
  const params = new URLSearchParams(window.location.search);
  params.delete("versionId");
  if (versionId) params.set("versionId", versionId);
  const response = await fetch(`/api/affaires/${encodeURIComponent(projectId)}/hub/${panel}?${params}`, {
    cache: "no-store", headers: { accept: "application/json" }, signal,
  });
  const payload = await response.json().catch(() => null) as
    | { ok?: boolean; data?: AffaireHubPanelData[Panel]; error?: { message?: string } }
    | null;
  if (!response.ok || !payload?.ok || payload.data === undefined) {
    throw new Error(payload?.error?.message || "Lecture impossible pour le moment.");
  }
  return payload.data;
}

/**
 * A panel the page's first response left out (`deferred`), read when its section shows it (`open`), again on `retry`
 * and after each new server render (`render`, an object of its props), as a reload would. What a read showed for this
 * affaire, panel and version stays on screen until the next read answers. A read is aborted when its section closes,
 * the hub unmounts or the affaire changes; its answer is never shown then.
 */
export function useAffaireHubPanel<Panel extends AffaireHubPanel>(input: {
  projectId: string;
  panel: Panel;
  versionId: string | null;
  deferred: boolean;
  open: boolean;
  render: object;
}) {
  const { projectId, panel, versionId, deferred, open, render } = input;
  const key = `${projectId}:${panel}:${versionId ?? ""}`;
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<{ key: string; render: object; attempt: number; outcome: Outcome } | null>(null);
  const [shown, setShown] = useState<{ key: string; data: AffaireHubPanelData[Panel] } | null>(null);
  const outcome = read?.key === key && read.render === render && read.attempt === attempt ? read.outcome : null;
  const reading = deferred && open && outcome === null;

  useEffect(() => {
    if (!reading) return;
    const controller = new AbortController();
    readPanel(projectId, panel, versionId, controller.signal).then(
      (data) => {
        if (controller.signal.aborted) return;
        setShown({ key, data });
        setRead({ key, render, attempt, outcome: { status: "loaded" } });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setRead({ key, render, attempt, outcome: { status: "failed", message: error instanceof Error ? error.message : String(error) } });
      },
    );
    return () => controller.abort();
  }, [reading, key, projectId, panel, versionId, render, attempt]);

  const previous = shown?.key === key ? shown : null;
  const state: AffaireHubPanelRead<Panel> = !deferred ? { status: "server" }
    : outcome?.status === "failed"
      ? previous ? { status: "loaded", data: previous.data, failure: outcome.message } : outcome
      : previous ? { status: "loaded", data: previous.data }
        : { status: reading ? "loading" : "idle" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}

/**
 * Where a panel read on demand stands: a loading line before its first answer, or a failure with a retry (above the data
 * a former read showed, when there is some).
 */
export function AffaireHubPanelPending({ state, loading, failure, onRetry }: {
  state: AffaireHubPanelRead<AffaireHubPanel>;
  /** « Chargement de l’historique des versions… » */
  loading: string;
  /** « Impossible de charger l’historique des versions » */
  failure: string;
  onRetry: () => void;
}) {
  const message = state.status === "failed" ? state.message : state.status === "loaded" ? state.failure : undefined;
  if (message !== undefined) {
    return (
      <Alert variant="danger">
        <AlertTitle>{failure}</AlertTitle>
        <AlertDescription>
          {message}
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onRetry}>Réessayer</Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (state.status === "loading") {
    return <Card role="status" className="p-4 text-sm text-muted-foreground">{loading}</Card>;
  }
  return null;
}
