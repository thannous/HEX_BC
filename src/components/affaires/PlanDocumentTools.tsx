"use client";

import { lazy, Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import type { SourcePdf } from "./PlanSheetAssembly";

const Assembly = lazy(() => import("./PlanSheetAssembly").then((m) => ({ default: m.PlanSheetAssembly })));
const Parts = lazy(() => import("./MixedPdfParts").then((m) => ({ default: m.MixedPdfParts })));
const Walls = lazy(() => import("./PdfWallReview").then((m) => ({ default: m.PdfWallReview })));
type PlanToolsProps = { projectId: string; documents: SourcePdf[]; canManage: boolean };

export function PlanDocumentTools(props: PlanToolsProps) {
  const [open, setOpen] = useState(false);
  if (!props.documents.length) return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Outils des plans
      </Button>
      <PlanDocumentToolsDialog {...props} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** The dialog alone, for a screen that opens it from a menu. */
export function PlanDocumentToolsDialog({ open, onOpenChange, ...props }: PlanToolsProps & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [mode, setMode] = useState("assembly");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="plan" className="overflow-auto">
        <DialogHeader>
          <DialogTitle>Outils des plans</DialogTitle>
        </DialogHeader>
        <label>
          Opération
          <NativeSelect value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="assembly">Assembler des feuilles et tracer un réseau</option>
            <option value="parts">Séparer ou reconstituer un PDF mixte</option>
            <option value="walls">Contrôler les cloisons et les hachures du PDF</option>
          </NativeSelect>
        </label>
        {open && (
          <Suspense fallback={<p role="status">Ouverture…</p>}>
            {mode === "assembly" ? (
              <Assembly {...props} />
            ) : mode === "parts" ? (
              <Parts {...props} />
            ) : (
              <Walls {...props} />
            )}
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}
