"use client";

import { useEffect, useRef, useState } from "react";

import { downloadBlob } from "@/lib/browser-download";
import { downloadFilename } from "@/lib/profile-export/filename";
import { INCOMPLETE_QUOTES_HEADER, type ExportOwner, type Inventory, type Preview, type Selection } from "@/lib/profile-export/selection";

export type Sample = Preview | { text: string } | { blob: Blob };
type Action = "inventory" | "archive" | "preview";

export function useExportRequest({ userId, tenantId, role }: ExportOwner) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);

  function reset() {
    request.current?.abort();
    request.current = null;
    setError("");
    setBusy(null);
  }

  async function run<T>(
    mode: Action, selection: Selection, read: (response: Response) => Promise<T>,
    result: (value: T) => void, file?: string,
  ) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(mode);
    setError("");
    try {
      const response = await fetch("/dashboard/profile/export", {
        method: "POST", cache: "no-store", redirect: "error", signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, tenantId, role, mode, ...selection, file }),
      });
      if (!response.ok) {
        const { error } = await response.json();
        if (!controller.signal.aborted) setError(error || "Export indisponible.");
        return;
      }
      const value = await read(response);
      if (!controller.signal.aborted) result(value);
    } catch {
      if (!controller.signal.aborted) setError("Impossible de récupérer les fichiers. Vérifiez la connexion et réessayez.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(null);
      }
    }
  }

  return {
    busy, error, reset,
    inventory: (selection: Selection, done: (value: Inventory) => void) =>
      run("inventory", selection, response => response.json(), done),
    preview: (selection: Selection, name: string, done: (value: Sample) => void) =>
      run("preview", selection, async response => response.headers.get("Content-Type")?.includes("application/json")
        ? response.json() : { blob: await response.blob() }, done, name),
    download: (selection: Selection, done: (incompleteQuotes: number) => void) =>
      run("archive", selection, async response => {
        if (response.headers.get("Content-Type") !== "application/zip") throw new Error();
        const incomplete = Number(response.headers.get(INCOMPLETE_QUOTES_HEADER));
        const filename = downloadFilename(response, {
          format: "zip", items: selection.items, extras: selection.extras, incomplete: incomplete > 0,
        });
        const blob = await response.blob();
        if (!blob.size) throw new Error();
        return { blob, filename, incomplete };
      }, ({ blob, filename, incomplete }) => { downloadBlob(blob, filename); done(incomplete); }),
  };
}
