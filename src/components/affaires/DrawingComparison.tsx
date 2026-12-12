import { useMemo, useState } from "react";
import { compareDrawings } from "@/lib/affaires/drawing-evidence";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { drawingLabels } from "@/lib/takeoff/drawing-view";

export function DrawingComparison({ documents, selection, onOpen }: {
  documents: DossierDocument[]; selection: string[]; onOpen: (id: string, page: number) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const { checks, applicable, partial, chosen } = useMemo(() => {
    const ids = new Set(selection);
    const drawings = documents.filter(doc => doc.detectedCategory === "plans" && doc.extractedMetadata.drawingView &&
      !doc.isBeingDeleted && doc.uploadStatus === "uploaded" && ["classified", "ambiguous"].includes(doc.classificationStatus ?? ""));
    const selected = drawings.filter(doc => ids.has(doc.documentId));
    const chosen = selected.length >= 2;
    return { ...compareDrawings(chosen ? selected : drawings), chosen };
  }, [documents, selection]);
  if (!applicable) return null;
  const differences = checks.filter(check => check.state === "difference");
  const pending = checks.filter(check => check.state === "check");
  const shared = checks.filter(check => check.state === "shared");
  const list = [...differences, ...pending, ...shared];
  return <details className="shrink-0 border-b border-border bg-surface-subtle text-xs">
    <summary className="cursor-pointer px-4 py-2 font-medium">
      {chosen ? "Vues sélectionnées" : "Vues du dossier"} · {checks.length === 0 ? "Rapprochement à faire" :
        `${differences.length} écart${differences.length === 1 ? "" : "s"} possible${differences.length === 1 ? "" : "s"} · ${pending.length} à vérifier · ${shared.length} en commun`}
    </summary>
    <div className="max-h-[32dvh] space-y-2 overflow-auto px-4 pb-2">
      <p>Comparaison des repères lisibles sur les vues enregistrées. Vérifiez la zone et l’indice avant de conclure.
        Aucune quantité n’est ajoutée. {chosen ? "" : "Cochez au moins deux vues pour limiter la comparaison."}</p>
      {partial && <p>Lecture partielle. Certaines pages ou annotations restent à vérifier sur les originaux.</p>}
      {!list.length && <p>Aucun repère exploitable. Comparez les vues à la main.</p>}
      <ul className="space-y-2">
        {list.slice(0, showAll ? list.length : 15).map(({ title, state, message, evidence }, index) =>
          <li key={index} className="border-t border-border pt-2">
            <strong>{state === "difference" ? "Écart possible · " : ""}{title}</strong> — {message}
            {evidence.map((entry, i) => <div key={i} className="mt-1 wrap-anywhere">
              <button type="button" className="text-left text-primary underline" onClick={() => onOpen(entry.documentId, entry.page)}>
                {drawingLabels[entry.kind]} · {entry.fileName} · p. {entry.page}
              </button> — {entry.text}
            </div>)}
          </li>)}
      </ul>
      {list.length > 15 && <button type="button" className="text-primary underline" onClick={() => setShowAll(!showAll)}>
        {showAll ? "Réduire la liste" : `Voir les ${list.length} repères`}
      </button>}
    </div>
  </details>;
}
