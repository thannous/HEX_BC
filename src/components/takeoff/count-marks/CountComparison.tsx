"use client";

import { Columns2, ListChecks, Ruler } from "lucide-react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  canRemoveRecordedCountMark, countMarkPlace, COUNT_MARK_SHOWN_STATE_LABELS, isDrawnCountMark, mayBeSameCountObject, retainedNeighbours,
} from "@/lib/takeoff/count-marks-view";
import { recordedViews, viewReference } from "@/lib/takeoff/count-view-link";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";

import { ComparisonDialog, type Drawing } from "../atelier/ComparisonDialog";
import styles from "../atelier/AtelierRegister.module.css";
import { useCountMarks, type CountMarksContextValue } from "./countMarksContext";

const Comparison = createContext<{
  verifying: boolean; change: (verify: boolean) => void; open?: (id: string) => void;
} | null>(null);

export function useDirectComparison() {
  const mode = useContext(Comparison);
  return mode?.verifying ? mode.open : undefined;
}

export function CountComparisonModes() {
  const mode = useContext(Comparison);
  const marks = useCountMarks();
  if (!mode || !marks) return null;
  const verifying = mode.verifying && marks.mode.kind === "idle";
  const active = marks.shown.find(mark => mark.markId === marks.activeId && isDrawnCountMark(mark));
  return <div className={styles.actions}>
    <div className={styles.modes} role="group" aria-label="Travail sur les repères">
      <Button type="button" size="sm" variant="ghost" aria-pressed={!verifying} onClick={() => mode.change(false)}>
        <Ruler aria-hidden />Mesurer</Button>
      <Button type="button" size="sm" variant="ghost" aria-pressed={verifying} disabled={marks.mode.kind !== "idle"}
        onClick={() => mode.change(true)}><ListChecks aria-hidden />Vérifier</Button>
    </div>
    <Button type="button" size="sm" variant="outline" aria-label="Voir les vues" title={active ? "Voir les vues" : "Sélectionnez un repère"}
      className={styles.eye} disabled={!mode.open || !active} onClick={() => active && mode.open?.(active.markId)}>
      <Columns2 aria-hidden /><span>Voir les vues</span>
    </Button>
  </div>;
}

/** Only an explicit click opens the comparison. Selecting a mark on return from preparation does not. */
export function CountComparisonScope({ label, children }: { label: string; children: ReactNode }) {
  const marks = useCountMarks();
  const [verifying, change] = useState(false);
  const [opened, setOpened] = useState<{ key: string; id: string } | null>(null);
  const loaded = marks?.loaded;
  const frame = marks?.planFrame;
  const ready = marks && loaded && marks.status === "ready" && marks.mode.kind === "idle" && !marks.pointingBlocked
    && !marks.question && !marks.refusedQuestion && !marks.dialog && !marks.saving && !marks.readFailed
    && frame?.painted && frame.page === marks.page && frame.drawing?.answerId === loaded.answerId
    && marks.answer?.answerId === loaded.answerId && loaded.page === marks.page;
  const key = ready ? JSON.stringify([marks.screen, loaded.view.viewerId, loaded.answerId, marks.page, loaded.view.revision,
    loaded.view.geometry?.plan_file_id, loaded.view.geometry?.plan_generation]) : null;
  if (opened && (opened.key !== key || opened.id !== marks?.activeId)) setOpened(null);
  const requestRemoved = marks && !marks.removed && loaded?.view.summary.pages.some(p => p.page === marks.page && p.removed > 0)
    ? marks.showRemoved : undefined;
  const show = useCallback((id: string) => {
    if (!key) return;
    setOpened({ id, key });
    requestRemoved?.(true);
  }, [key, requestRemoved]);
  const open = ready && !marks.reloading ? show : undefined;
  return <Comparison.Provider value={{ verifying, change, open }}>
    {children}
    {opened && ready && opened.key === key && opened.id === marks.activeId &&
      <CompareMarks marks={marks} label={label} close={() => setOpened(null)} />}
  </Comparison.Provider>;
}

function point({ x, y }: { x: number; y: number }) {
  return { x0: x, x1: x, y0: y, y1: y };
}

function CompareMarks({ marks, label, close }: { marks: CountMarksContextValue; label: string; close: () => void }) {
  const { loaded, removed, shown, page, activeId, planFrame } = marks;
  const sheet = planFrame?.drawing?.canvas;
  const selected = shown.find(mark => mark.markId === activeId && isDrawnCountMark(mark));
  if (!loaded || !sheet || !selected) return null;
  const { view } = loaded;
  const { summary } = view;
  const facts = summary.pages.find(p => p.page === page);
  const partial = marks.reloading || loaded.nextAfter || loaded.marks.length !== view.total || !facts || summary.revision !== view.revision
    || (removed ? removed.revision !== view.revision || removed.nextAfter || removed.marks.length !== facts.removed
      || removed.total !== facts.removed : facts.removed > 0);
  const superseded = view.edit.reason === "replaced" || view.edit.reason === "comparison";
  const dirty = Boolean(marks.draft?.entries.length || marks.staleEntries.size || marks.inFlight.size);
  const { links, stale } = recordedViews(view, loaded.marks, removed?.marks ?? []);
  const unsaved = new Set(shown.filter(mark => mark.unsaved).map(mark => mark.markId));
  const proofs = (links.get(selected.markId) ?? []).filter(mark => !unsaved.has(mark.markId));
  const draw = (mark: typeof selected, index: number): Drawing => ({
    id: mark.markId, label: `Repère ${index + 1}`, role: mark.unsaved ? "Non enregistré"
      : mark.state === "retained" ? "Pointage retenu" : COUNT_MARK_SHOWN_STATE_LABELS[mark.state],
    box: point(mark), detail: countMarkPlace(mark),
  });
  const first = draw(selected, shown.indexOf(selected));
  const kept = selected.mark;
  const number = shown.indexOf(selected) + 1;
  const others = [
    ...proofs.map((proof, i) => ({ id: proof.markId, label: `Autre vue ${i + 1}`, box: point(proof), detail: countMarkPlace(proof),
      preferred: true, role: partial || dirty || superseded ? "À vérifier" : "Justificatif" })),
    ...shown.flatMap((mark, i) => mark !== selected && isDrawnCountMark(mark) ? [draw(mark, i)] : []),
  ];
  const manage = () => { close(); marks.panel.set(true); };
  const load = loaded.nextAfter ? marks.loadMore : removed?.nextAfter ? marks.loadMoreRemoved
    : facts?.removed && !removed ? () => marks.showRemoved(true) : null;

  function result(id?: string) {
    if (superseded) return { title: "Lecture antérieure", text: "Vérifiez les repères sur la lecture actuelle de ce poste." };
    if (partial || dirty) return { title: "Rapprochement à vérifier", text: partial
      ? "La lecture des repères de cette feuille est incomplète." : "Enregistrez ou annulez les modifications avant de vérifier ce rapprochement." };
    const proof = proofs.find(mark => mark.markId === id);
    if (proof) {
      // A new mark may even cover the removed proof. Neighbourhood is a
      // reason to check, never sufficient to withdraw a point.
      const overlap = kept && [kept, ...proofs].some(location =>
        retainedNeighbours(shown, location, marks.pageSize, first.id).length > 0
        || location.possibleDuplicates.some(twin => shown.some(mark => mark.markId === twin && mark.state === "retained" && twin !== first.id)));
      const counted = summary.counted && facts?.state === "verified" && facts.reread === facts.retained
        && facts.reread > 0 && facts.reread === shown.filter(m => m.state === "retained").length
        && summary.state === "verified" && summary.quantity !== null && summary.quantity === summary.reread
        && !stale.has(first.id) && !overlap;
      const total = counted && summary.quantity !== null ? ` Total vérifié du poste sur ce plan : ${formatItemQuantity(summary.quantity, summary.unit)}.` : "";
      return { linked: true, counted, title: counted ? "Compté une seule fois pour ce poste"
        : summary.counted ? "Lien enregistré · comptage à vérifier" : "Lien enregistré · sans quantité",
        text: stale.has(first.id) ? "Un autre justificatif a changé. Vérifiez les repères retirés."
          : overlap ? "Un autre pointage recouvre l’une de ces vues. Vérifiez s’il représente un objet distinct."
          : `Pour ces deux vues, seul le repère ${number} est retenu. L’autre sert de justificatif.${total}`,
        action: marks.canEdit ? { label: "Rétablir le repère", question: `Rétablir le pointage de l’autre vue ${proofs.indexOf(proof) + 1} et défaire ce rapprochement ?`,
          apply: () => { marks.decide("restore", proof.markId); manage(); } } : undefined };
    }
    if (stale.has(first.id) || (id && stale.has(id)) || (stale.size && !id)) return { title: "Rapprochement à vérifier",
      text: "Un repère associé a changé ou manque sur cette feuille. Contrôlez les repères retirés." };
    const candidate = shown.find(mark => mark.markId === id);
    if (!candidate && others.length) return { title: "Quelle vue voulez-vous contrôler ?",
      text: "Choisissez un autre repère du poste. La feuille entière situe le premier." };
    if (!candidate) return { title: "Un seul emplacement affiché", text: "La feuille entière situe le même repère. Aucune autre vue confirmée." };
    const other = candidate.mark;
    const nearby = kept && other && marks.pageSize && mayBeSameCountObject(kept, other, marks.pageSize);
    if (nearby) return { title: "Repères voisins", text: "Ces points sont très proches. Vérifiez les doublons dans le volet de comptage." };
    const note = kept && other && canRemoveRecordedCountMark(other.state) && !links.has(other.markId)
      ? viewReference(view, kept, other) : null;
    const action = note && marks.canEdit && summary.counted ? {
      label: "Même élément pour ce poste", question: `Garder le repère ${number} et retirer le repère ${shown.indexOf(candidate) + 1} comme doublon de ce poste ?`,
      apply: () => { marks.remove(candidate.markId, "duplicate", note); manage(); },
    } : undefined;
    if (!marks.canEdit || !summary.counted) return { title: "Comparaison visuelle",
      text: "Ces deux repères sont indépendants. Aucune quantité n’est modifiée." };
    if (other && links.has(other.markId)) return { title: "Rapprochement à vérifier",
      text: "Le second repère porte déjà un justificatif. Examinez ce lien avant de le remplacer." };
    return { title: "Correspondance à vérifier", text: action
      ? "Les deux repères restent séparés. Rapprochez-les uniquement pour le même objet et la même prestation."
      : "Ces repères sont indépendants. Pour les rapprocher, partez du pointage à conserver. Les autres postes restent inchangés.", action };
  }
  return <ComparisonDialog label={label} page={page} sheet={sheet} first={first} others={others} result={result} close={close} manage={manage}
    more={load && <Button type="button" variant="outline" disabled={marks.reloading} onClick={load}>Charger les repères manquants</Button>} />;
}
