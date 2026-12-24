"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { sectionNumber, sectionPlacement, type AppendSections, type SectionPlacement } from "@/lib/estimates/structure-proposal";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { useProposalSaveShortcut, type PasteSession } from "./proposal-context";

export type StructureProposal = {
  id: string;
  section: string | null;
  titres: string[];
  placement: SectionPlacement;
  session: PasteSession;
};
export function StructureProposalDialog({ proposal, append, close }: {
  proposal: StructureProposal; append: AppendSections; close(): void;
}) {
  const { session, titres } = proposal;
  const running = useRef(false);
  const sentRef = useRef(false);
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [placement, setPlacement] = useState(proposal.placement);
  useProposalSaveShortcut(true);
  useLayoutEffect(() => {
    if (session.signal.aborted) close();
    else session.signal.addEventListener("abort", close);
    return () => session.signal.removeEventListener("abort", close);
  }, [session, close]);
  function dismiss() {
    if (sentRef.current) return;
    session.finish();
  }
  async function confirm() {
    if (running.current || !session.valid()) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      const ids = await append(proposal.section, titres, token => {
        session.beforeSend(token);
        sentRef.current = true;
        setSent(true);
      }, (items, maxDepth) => {
        const actual = sectionPlacement(items, proposal.section, maxDepth);
        if (JSON.stringify(placement) !== JSON.stringify(actual)) {
          setPlacement(actual);
          throw new Error("La destination a changé. Vérifiez la numérotation et validez à nouveau.");
        }
      });
      if (!ids) throw new Error("Création interrompue. Vérifiez le devis.");
      session.finish();
    } catch (cause) {
      if (isEstimateApiError(cause) && cause.code === "LOCK_REQUIRED") session.finish();
      else setError(userErrorMessage(cause, "Vérifiez le devis."));
    } finally {
      session.settled();
      running.current = false;
      sentRef.current = false;
      setSent(false);
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent showCloseButton={false} data-agent-confirm="" className="overflow-hidden">
      <DialogTitle>Créer les sections proposées</DialogTitle>
      <div className="min-h-0 min-w-0 overflow-y-auto [overflow-wrap:anywhere]">
        <DialogDescription>Destination · {placement.destination}</DialogDescription>
        <ol>{titres.map((title, i) => <li key={i}>{sectionNumber(placement, i)} {title}</li>)}</ol>
      </div>
      {error && <p role="alert" className="[overflow-wrap:anywhere]">{error}</p>}
      <DialogFooter><Button variant="outline" disabled={busy && sent} onClick={dismiss}>{error ? "Fermer" : "Annuler"}</Button>
        <Button disabled={busy || session.signal.aborted} onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
          onClick={confirm}>Créer les sections</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
