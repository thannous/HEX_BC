"use client";

import { useEffect, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { AffaireHubPanel, AffaireHubPanelData } from "@/lib/affaires/hub-panels";

type Settled<Panel extends AffaireHubPanel> =
  | { status: "loaded"; data: AffaireHubPanelData[Panel] }
  | { status: "failed"; message: string };

/**
 * `server`: the first response carried the panel (its props). `idle`: left out, its section is closed. Then `loading`,
 * `loaded` or `failed` once the section shows it.
 */
export type AffaireHubPanelRead<Panel extends AffaireHubPanel> =
  | { status: "server" | "idle" | "loading" }
  | Settled<Panel>;

async function readPanel<Panel extends AffaireHubPanel>(projectId: string, panel: Panel, versionId: string | null) {
  // The page's own address carries the panel's filters (register, journal, timeline page), as it does for the server.
  const params = new URLSearchParams(window.location.search);
  params.delete("versionId");
  if (versionId) params.set("versionId", versionId);
  const response = await fetch(`/api/affaires/${encodeURIComponent(projectId)}/hub/${panel}?${params}`, {
    cache: "no-store", headers: { accept: "application/json" },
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
 * A panel the page's first response left out (`deferred`), read once when its section shows it (`open`) and again on
 * `retry`. A new server render (`render`, an object of its props) starts over, as a page reload would.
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
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ render: object; attempt: number; read: Settled<Panel> } | null>(null);
  const read = settled?.render === render && settled.attempt === attempt ? settled.read : null;
  const reading = deferred && open && read === null;

  useEffect(() => {
    if (!reading) return;
    let current = true;
    readPanel(projectId, panel, versionId).then(
      (data) => { if (current) setSettled({ render, attempt, read: { status: "loaded", data } }); },
      (error: unknown) => {
        if (current) setSettled({ render, attempt, read: { status: "failed", message: error instanceof Error ? error.message : String(error) } });
      },
    );
    return () => { current = false; };
  }, [reading, projectId, panel, versionId, render, attempt]);

  const state: AffaireHubPanelRead<Panel> = !deferred ? { status: "server" }
    : read ?? { status: reading ? "loading" : "idle" };
  return { state, retry: () => setAttempt((value) => value + 1) };
}

/** Where a panel read on demand stands while it is not shown: a loading line, or its failure with a retry. */
export function AffaireHubPanelPending({ state, loading, failure, onRetry }: {
  state: AffaireHubPanelRead<AffaireHubPanel>;
  /** « Chargement de l’historique des versions… » */
  loading: string;
  /** « Impossible de charger l’historique des versions » */
  failure: string;
  onRetry: () => void;
}) {
  if (state.status === "failed") {
    return (
      <Alert variant="danger">
        <AlertTitle>{failure}</AlertTitle>
        <AlertDescription>
          {state.message}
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
