"use client";

import { uiString } from "@/components/i18n/ui-copy";

import { useRef, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { usePosteMenuEntry } from "@/components/takeoff/item-detail/ItemDetailPosteWindow";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { readManualPosteRemoval, removeManualPoste } from "@/lib/takeoff/manual-poste-client";
import { manualPosteRemovalSummary, type ManualPosteRemovalPreview } from "@/lib/takeoff/manual-poste-contracts";

type Read = { state: "loading" } | { state: "ready"; preview: ManualPosteRemovalPreview } | { state: "error"; message: string };

/** The refusals after which what goes with the poste is read again before a new confirmation. */
const READ_AGAIN = new Set(["TAKEOFF_ITEM_LIST_STALE", "TAKEOFF_POSTE_REMOVAL_CHANGED", "TAKEOFF_ITEM_LIST_INTENT_CONFLICT"]);

/**
 * « Supprimer ce poste », on a poste added by hand: the confirmation says what goes with it (its tracés and its marks) or
 * why it stays (a quantity retained, a send to the estimate). The server decides again; one intention key per
 * confirmation read, kept across a retry, so that a lost answer never removes twice. In the « Poste sélectionné » window,
 * it is an action of the window's ⋯ menu (usePosteMenuEntry), its own button left out.
 */
export function RemoveManualPoste({ projectId, itemId, label, onRemoved }: {
  projectId: string;
  itemId: string;
  label: string;
  /** After the removal: the screen leaves the poste (the next one, or the list). */
  onRemoved: (removed: { itemId: string; label: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intent = useRef<string | null>(null);
  const asked = useRef(0);

  async function readPreview() {
    const call = ++asked.current;
    setRead({ state: "loading" });
    intent.current = null;
    try {
      const preview = await readManualPosteRemoval(projectId, itemId);
      if (call === asked.current) setRead({ state: "ready", preview });
    } catch (caught) {
      if (call === asked.current) {
        setRead({ state: "error", message: isTakeoffApiError(caught) ? caught.message : "Impossible de vérifier ce poste." });
      }
    }
  }

  async function remove(preview: ManualPosteRemovalPreview) {
    if (busy || preview.list_revision === null) return;
    setBusy(true);
    setError(null);
    intent.current ??= crypto.randomUUID();
    try {
      await removeManualPoste(projectId, itemId, { intent_key: intent.current, expected_revision: preview.list_revision,
        traces: preview.traces, marks: preview.marks });
      setOpen(false);
      onRemoved({ itemId, label: preview.label ?? label });
    } catch (caught) {
      setError(isTakeoffApiError(caught) ? caught.message : "Impossible de supprimer ce poste.");
      if (isTakeoffApiError(caught) && caught.code && READ_AGAIN.has(caught.code)) void readPreview();
    } finally {
      setBusy(false);
    }
  }

  function change(next: boolean) {
    if (busy) return;
    setOpen(next);
    setError(null);
    if (next) void readPreview();
    else asked.current += 1;
  }
  const inWindow = usePosteMenuEntry({ id: "remove", label: "Supprimer ce poste", destructive: true, run: () => change(true) });

  const preview = read.state === "ready" ? read.preview : null;
  const summary = preview ? manualPosteRemovalSummary(preview.traces, preview.marks) : null;
  return (
    <AlertDialog open={open} onOpenChange={change}>
      {inWindow ? null : (
        <AlertDialogTrigger render={<Button type="button" variant="outline" size="xs" className="pointer-coarse:min-h-11" />}>
          Supprimer ce poste
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Supprimer ce poste ?</AlertDialogTitle>
          {/* The dialog's description holds what the check finds, and one live region, mounted from the opening on,
              says the check then what goes with the poste: read with the question, and announced once it arrives. */}
          <AlertDialogDescription render={<div className="grid gap-2" />}>
            <span>« {preview?.label ?? label} » sera retiré de la liste des postes. Le journal garde la trace de la suppression.</span>
            <span role="status" aria-live="polite" className="text-sm text-foreground empty:hidden">
              {read.state === "loading" ? "Vérification du poste…"
                : preview && !preview.reason ? summary ?? "Aucun tracé ni repère n'est rattaché à ce poste." : null}
            </span>
            {read.state === "error" ? <span role="alert" className="text-sm text-danger">{uiString(read.message)}</span> : null}
            {preview?.reason ? <span role="alert" className="text-sm text-danger">{uiString(preview.reason)}</span> : null}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-danger">{uiString(error)}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Garder ce poste</AlertDialogCancel>
          <AlertDialogAction variant="danger" loading={busy} disabled={!preview || Boolean(preview.reason)}
            onClick={() => { if (preview) void remove(preview); }}>
            Supprimer
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
