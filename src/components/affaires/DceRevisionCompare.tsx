import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usable } from "@/lib/affaires/dce";
import type { Triage } from "@/lib/affaires/dce-client";
import { labels } from "@/lib/affaires/dce-triage";
import { drawingReference } from "@/lib/affaires/dce-plan-stamp";
import { revisionName } from "@/lib/affaires/dce-revision-name";
import { canRetainAlso } from "@/lib/affaires/dce-revision-selection";
import type { PresentedRow } from "./dce-presentation";

type Props = {
  row: PresentedRow;
  inventory: PresentedRow[];
  selection: Triage;
  url: (i: number) => string;
  choose: (index: number, mode?: "only" | "also") => void;
  disabled?: boolean;
};

function evidence(row: PresentedRow) {
  const block = row.heading;
  const code = drawingReference(block?.number ?? row.name);
  const index = block?.revision ?? revisionName(row.name, block?.number ?? code?.number).index;
  return [code?.issuer, index && "Indice " + index,
    block?.issueDate?.split("-").reverse().join("/"), block?.phase,
    block?.building ?? code?.building, block?.level ?? code?.level].filter(Boolean).join(" · ");
}

export function DceRevisionCompare({row, inventory, selection, url, choose, disabled}: Props) {
  const [open, setOpen] = useState(false);
  const match = row.match;
  if (!match || row.copy !== undefined) return null;
  const distinct = match.kind === "distinct";
  const allowAnother = open && canRetainAlso(inventory, selection, row);
  return (
    <div className="px-4 pb-2 text-xs">
      <Button type="button" size="sm" variant="link" className="h-auto max-w-full gap-1 py-1 text-left whitespace-normal"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight className={"size-4 shrink-0 " + (open ? "rotate-90" : "")} aria-hidden />
        {match.reason} · {distinct ? "Voir les périmètres" : "Comparer les indices"} ({match.members.length})
      </Button>
      {open && <div className="mt-1 space-y-2 rounded-card border border-border bg-background p-2">
        <p className="font-medium">{distinct ? "Le repère est commun, mais les zones, niveaux ou lots diffèrent."
          : match.latest !== undefined ? "Même feuille · les indices et les dates concordent sur les PDF."
          : "Le nom du fichier, la date ou le numéro court ne suffisent pas à confirmer un remplacement."}</p>
        <div className="grid gap-2 @xl:grid-cols-2 @4xl:grid-cols-3">
          {match.members.map(i => {
            const item = inventory[i];
            const heading = item.heading;
            const value = selection.decisions[i];
            const confirmed = selection.confirmed.includes(i);
            return <div key={i} className="flex min-w-0 flex-col gap-1 rounded-card border border-border bg-surface p-4">
              <strong className="wrap-anywhere">{item.name.split(".").at(-1)?.toUpperCase()} · {evidence(item) || "Pièce " + (i + 1)}</strong>
              <span className="wrap-anywhere text-muted-foreground">{heading?.revision
                ? (heading.datedIndex ? "Ligne de révision" : "Cartouche") + " · p. " + heading.page
                : "Indice non vérifié · nom du fichier"}</span>
              <a className="wrap-anywhere text-primary underline" href={url(i)} download>{item.name}</a>
              <span className="wrap-anywhere text-muted-foreground">{item.folder}</span>
              <span className="mt-auto pt-2 font-medium">
                {value === "keep" ? "Retenue" : value === "skip" ? "Écartée" : labels[value]}
                {confirmed && " · Choix manuel"}
              </span>
              {!distinct && usable(item.file) && item.copy === undefined && item.retainedBy === undefined &&
                <>
                  <Button type="button" size="sm" variant="outline" className="mt-1 h-auto self-start whitespace-normal"
                    disabled={disabled} onClick={() => choose(i)}>
                    Retenir uniquement la pièce {i + 1}
                  </Button>
                  {allowAnother && value !== "keep" &&
                    <Button type="button" size="sm" variant="link" className="h-auto self-start whitespace-normal"
                      disabled={disabled} onClick={() => choose(i, "also")}>
                      Retenir aussi la pièce {i + 1} comme distincte
                    </Button>}
                </>}
            </div>;
          })}
        </div>
        {!distinct && <p>Si vous retenez une seule pièce, les autres versions retenues ou à vérifier passent dans « Pour information ».
          Les vérifications demandées manuellement restent ouvertes.
          Les originaux et les métrés existants sont conservés.</p>}
      </div>}
    </div>
  );
}
