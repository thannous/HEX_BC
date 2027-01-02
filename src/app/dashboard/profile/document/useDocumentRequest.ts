import { useEffect, useEffectEvent, useRef, useState } from "react";

import { downloadBlob } from "@/lib/browser-download";
import { docxMime, type Contents, type Sheet } from "@/lib/profile-export/document/contents";
import { downloadFilename } from "@/lib/profile-export/filename";
import type { ExportOwner } from "@/lib/profile-export/selection";

type Operation = "models" | "drafts" | "download";

async function request(owner: ExportOwner, mode: Operation, signal: AbortSignal, ids?: string[]) {
  const response = await fetch("/dashboard/profile/document", {
    method: "POST", cache: "no-store", redirect: "error", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...owner, mode, ids }),
  });
  if (!response.ok) {
    const { error } = await response.json();
    throw new Error(error || "Document indisponible.");
  }
  return response;
}

export function useDocumentRequest(owner: ExportOwner) {
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<Operation | null>("models");
  const [error, setError] = useState("");
  const [models, setModels] = useState<Sheet[]>([]);
  const [drafts, setDrafts] = useState<Contents | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  async function run(mode: Operation, work: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const pending = new AbortController();
    controller.current = pending;
    setBusy(mode);
    setError("");
    try {
      await work(pending.signal);
    } catch (reason) {
      if (!pending.signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError)
        ? reason.message : "Connexion interrompue. Réessayez.");
    } finally {
      if (controller.current === pending) {
        controller.current = null;
        setBusy(null);
      }
    }
  }

  function loadModels() {
    return run("models", async signal => {
      const result: Contents = await (await request(owner, "models", signal)).json();
      if (signal.aborted) return;
      setModels(result.sheets);
      setSelected(result.sheets.map(s => s.id));
    });
  }

  const initialLoad = useEffectEvent(loadModels);
  useEffect(() => {
    void initialLoad();
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
    // ProfileExport remounts on every change of account, workspace or role.
  }, []);

  function withDrafts(ready: (sheets: Sheet[]) => void) {
    if (drafts) return ready(drafts.sheets);
    void run("drafts", async signal => {
      const result: Contents = await (await request(owner, "drafts", signal)).json();
      if (signal.aborted) return;
      setDrafts(result);
      ready(result.sheets);
    });
  }

  function download() {
    return run("download", async signal => {
      const response = await request(owner, "download", signal, selected);
      if (response.headers.get("Content-Type") !== docxMime) throw new Error("Format inattendu.");
      const blob = await response.blob();
      if (!blob.size) throw new Error("Document vide.");
      const chapters = [...models, ...(drafts?.sheets ?? [])]
        .filter(sheet => selected.includes(sheet.id)).map(sheet => sheet.chapter);
      if (!signal.aborted) downloadBlob(blob, downloadFilename(response, { format: "docx", chapters }));
    });
  }

  return { busy, error, models, drafts, selected, setSelected, withDrafts, loadModels, download };
}
