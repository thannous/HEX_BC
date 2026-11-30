"use client";

import { useEffect, useState, type ComponentProps, type ComponentType } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import type { TakeoffPreparationPanel } from "@/components/takeoff/TakeoffPreparationPanel";
import { TAKEOFF_READ_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";

type PreparationPanelProps = ComponentProps<typeof TakeoffPreparationPanel>;
type PreparationPanelModule = { TakeoffPreparationPanel: ComponentType<PreparationPanelProps> };

/**
 * How long the panel's code may load before the failure alert offers a retry: the limit the takeoff screens give a
 * read before saying it takes too long. The load goes on behind the alert, and a module that arrives late still
 * replaces it, so the bound never turns a slow load into a failure; it only ends a wait that would otherwise have none
 * (an import that never settles, #723).
 */
export const PREPARATION_PANEL_LOAD_TIMEOUT_MS = TAKEOFF_READ_REQUEST_TIMEOUT_MS;

const loadPreparationPanel = () => import("@/components/takeoff/TakeoffPreparationPanel");

export function LazyTakeoffPreparationPanel(props: PreparationPanelProps) {
  return <BoundedTakeoffPreparationPanel {...props} load={loadPreparationPanel} />;
}

/** The lazy panel with its loader as a parameter, for its tests. */
export function BoundedTakeoffPreparationPanel({ load, ...props }: PreparationPanelProps & { load: () => Promise<PreparationPanelModule> }) {
  const [Panel, setPanel] = useState<ComponentType<PreparationPanelProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    setFailed(false);
    const fail = () => { if (current) setFailed(true); };
    const timer = window.setTimeout(fail, PREPARATION_PANEL_LOAD_TIMEOUT_MS);
    // Any attempt's module is the same panel: a late one is taken even after a retry started.
    void load().then((module) => setPanel(() => module.TakeoffPreparationPanel), fail)
      .finally(() => window.clearTimeout(timer));
    return () => { current = false; window.clearTimeout(timer); };
  }, [attempt, load]);

  if (Panel) return <Panel {...props} />;
  if (failed) return <Alert variant="danger"><AlertDescription>
    La préparation n&apos;a pas pu être chargée. Vos réponses enregistrées sont conservées.
    <button type="button" className={buttonVariants({ variant: "outline", size: "sm" })} onClick={() => setAttempt((value) => value + 1)}>Réessayer le chargement de la préparation</button>
  </AlertDescription></Alert>;
  // The test ID tells this wait for the panel's code from the panel's own wait for its data, which reads the same.
  return <p role="status" data-testid="takeoff-preparation-code-loading" className="py-6 text-sm text-muted-foreground">Chargement de la préparation…</p>;
}
