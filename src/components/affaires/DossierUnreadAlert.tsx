"use client";

import { useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/** The dossier could not be read: why, and one way to read it again, which says when it failed once more. */
export function DossierUnreadAlert({ reason, onRetry }: { reason: string; onRetry: () => Promise<boolean> }) {
  const [state, setState] = useState<"idle" | "reading" | "failed">("idle");
  const retry = async () => {
    setState("reading");
    setState(await onRetry() ? "idle" : "failed");
  };
  return (
    <Alert variant="danger" className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <AlertTitle>Dossier non lu</AlertTitle>
          <AlertDescription>{state === "failed" ? "Toujours impossible. Réessayez dans un instant." : reason}</AlertDescription>
        </div>
        <Button variant="outline" loading={state === "reading"} onClick={() => void retry()}>Réessayer</Button>
      </div>
    </Alert>
  );
}
