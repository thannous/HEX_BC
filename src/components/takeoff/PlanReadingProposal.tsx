"use client";
import { useState } from "react";
import Link from "next/link";
import { adoptPlanProposalAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { fetchItemLine } from "@/lib/takeoff/item-table-client";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { itemRetainedByPlan } from "@/lib/takeoff/item-table";
import type { PlanSheetRow, ReadingProposal } from "@/lib/takeoff/plan-sheet";
import { parseEnteredQuantity } from "@/lib/takeoff/quantity-entry";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";

export function PlanReadingProposal({ projectId, row, proposal, refresh }: {
  projectId: string; row: PlanSheetRow; proposal: ReadingProposal; refresh: () => void;
}) {
  const [line, setLine] = useState<ItemTableResponseLine | null>(null);
  const [total, setTotal] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const partial = row.pageCount === null || proposal.pages.length < row.pageCount;
  const prior = line?.readings.find((reading) => reading.planKey === row.key);
  const target = line?.targets.answers.find((answer) => answer.answerId === prior?.answer?.answerId);
  const retained = line && itemRetainedByPlan(line)?.find((part) => part.planKey === row.key);
  const current = retained ?? prior?.entry ?? prior?.answer?.quantity;
  const quantity = parseEnteredQuantity(total);
  async function open() {
    setBusy(true);
    setError("");
    setStale(false);
    try {
      const current = await fetchItemLine(projectId, proposal.itemId, true);
      if (!current.canReview) setError("Vous n’avez pas accès à la saisie de ce poste.");
      else {
        setLine(current.line);
        setTotal(partial ? "" : String(proposal.quantity));
      }
    } catch {
      setError("La lecture du poste a échoué. Réessayez.");
    } finally { setBusy(false); }
  }
  async function confirm() {
    if (!target || !quantity || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await adoptPlanProposalAction({
        projectId, proposalId: proposal.id, retainedId: target.answerId, planTotal: quantity,
        entryRevision: target.entryRevision, marksRevision: target.marksRevision ?? 0, decisionRevision: target.decisionRevision,
      });
      if (!result.ok) setError(result.error.message);
      else if (result.data === "stale") setStale(true);
      else {
        setLine(null);
        refresh();
      }
    } catch { setError("Impossible de confirmer la proposition. Rechargez le poste pour vérifier le total retenu."); }
    finally { setBusy(false); }
  }
  return <li>
    {proposal.label} · {proposal.quantity ?? "Quantité à vérifier"} {proposal.unit} · Pages {proposal.pages.join(", ")}{" "}
    <Link className="underline" href={takeoffItemDetailHref({ projectId, itemId: proposal.itemId, planKey: row.key,
      jobId: proposal.jobId, answerId: proposal.id })}>Vérifier cette lecture du poste</Link>
    {proposal.quantity !== null && proposal.unit && <Button variant="link" size="sm" disabled={busy} onClick={() => void open()}>
      Retenir cette proposition
    </Button>}
    {!line && error && <p role="alert">{error}</p>}
    {line && <Dialog open onOpenChange={(open) => { if (!open && !busy) setLine(null); }}>
      <DialogContent>
        <DialogHeader><DialogTitle>Retenir cette proposition</DialogTitle>
          <DialogDescription>{proposal.label} · {row.name}</DialogDescription></DialogHeader>
        <DialogBody>
          <p>Quantité actuelle · {current ? `${current.quantity} ${current.unit}` : "Aucune quantité"}
            {prior?.answer && ` · Pages ${prior.answer.searchedPages.join(", ")}`}</p>
          <p>Quantité proposée · {proposal.quantity} {proposal.unit} · Pages {proposal.pages.join(", ")}</p>
          {partial && <p>Seule une partie du plan a été relue. Incluez les autres pages dans le total à retenir.</p>}
          <label>Total de ce poste sur le plan, toutes pages comprises ({proposal.unit})
            <Input inputMode="decimal" value={total} disabled={busy || stale} onChange={(e) => setTotal(e.target.value)}/>
          </label>
          {(stale || !target) && <p role="alert">Le poste a changé. Rechargez-le avant de confirmer un nouveau total.</p>}
          {error && <p role="alert">{error}</p>}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => setLine(null)}>Annuler</Button>
          {stale || !target ? <Button onClick={() => { setLine(null); refresh(); }}>Recharger le poste</Button>
            : <Button disabled={busy || !quantity || quantity >= 1_000_000_000} onClick={() => void confirm()}>Confirmer le total</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>}
  </li>;
}
