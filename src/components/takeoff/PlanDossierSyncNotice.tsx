"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { reconcileProjectPlanDossier } from "@/lib/takeoff/activity-client";

export function PlanDossierSyncNotice({
  projectId, automatic = false, onSynchronized,
}: { projectId: string; automatic?: boolean; onSynchronized: (changed: boolean) => void }) {
  const [failure, setFailure] = useState<string | null>(automatic ? null : "La vérification des plans du dossier a échoué.");
  const [busy, setBusy] = useState(false);
  const callbackRef = useRef(onSynchronized);
  callbackRef.current = onSynchronized;

  const synchronize = useCallback(async () => {
    setBusy(true);
    try {
      const changed = await reconcileProjectPlanDossier(projectId);
      setFailure(null);
      callbackRef.current(changed);
    } catch (error) {
      setFailure(userErrorMessage(error, "La vérification des plans du dossier a échoué.", "Connexion interrompue."));
    } finally {
      setBusy(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (automatic) void synchronize();
  }, [automatic, synchronize]);

  if (!failure) return null;
  return (
    <Alert role="alert" variant="warning" className="mb-4" action={
      <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void synchronize()}>
        {busy ? "Actualisation…" : "Réessayer"}
      </Button>
    }>
      {failure}
    </Alert>
  );
}
