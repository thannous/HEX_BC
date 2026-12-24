"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { downloadDossierSelection } from "@/lib/affaires/download-dossier-selection";

export function DossierDownloadButton({ projectId, pieces, disabled, compact = false, shortLabel = false }: {
  projectId: string;
  pieces: DossierDocument[];
  disabled: boolean;
  compact?: boolean;
  shortLabel?: boolean;
}) {
  const request = useRef<AbortController | null>(null);
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  useEffect(() => () => {
    // Activity preserves state while the dossier is hidden. Release this request
    // immediately so the selection can be downloaded again on return.
    const pending = request.current;
    request.current = null;
    pending?.abort();
    if (pending) setProgress("");
  }, []);

  async function download() {
    if (request.current || disabled || !pieces.length) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setProgress("Téléchargement…");
    let current = pieces[0];
    try {
      await downloadDossierSelection(projectId, pieces, controller.signal, index => {
        if (request.current !== controller) return;
        current = pieces[index];
        setProgress(`Préparation du ZIP (${index + 1}/${pieces.length})`);
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setError(cause instanceof RangeError
        ? "Sélection trop volumineuse. Téléchargez les pièces en plusieurs fois."
        : `Téléchargement impossible pour « ${current.fileName} ». Réessayez ou retirez cette pièce de la sélection.`);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setProgress("");
      }
    }
  }

  return <>
    <Button type="button" variant="outline" size={compact ? "sm" : "md"}
      aria-label={progress || "Télécharger la sélection"}
      className={shortLabel ? "dossier-download" : undefined}
      disabled={disabled || Boolean(progress)} aria-busy={Boolean(progress)}
      title={pieces.length > 1 ? "Télécharger les pièces cochées dans un fichier ZIP" : pieces[0]?.fileName}
      onClick={() => { void download(); }}>
      <Download aria-hidden="true" />
      <span aria-live="polite">{progress || (shortLabel ? "Télécharger" : "Télécharger la sélection")}</span>
    </Button>
    {error && <span role="alert" className="basis-full break-words">{error}</span>}
  </>;
}
