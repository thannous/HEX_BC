"use client";

import { CircleDot, Spline, SquareDashed } from "lucide-react";
import { Fragment, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { UiText, uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { useWorkspaceWindowed, WorkspacePanel, workspaceContent, type WorkspacePanelControl } from "@/components/workspace";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { posteMeasure } from "@/lib/takeoff/manual-poste-contracts";
import { cn } from "@/lib/utils";

import styles from "./item-detail.module.css";

function UnitMark({ unit }: { unit?: string | null }) {
  const kind = posteMeasure(unit);
  if (!kind) return null;
  const Icon = kind === "u" ? CircleDot : kind === "m²" ? SquareDashed : Spline;
  return <Icon className="size-3.5 shrink-0" aria-hidden="true" />;
}

/**
 * A row of the list: the item, its state in words (the sign says it without colour) and its quantity, else « — ».
 * `plans`: how many plans that quantity adds up (itemTotalPlanCount); said under it from two on, so that the item's total
 * is never read as the plan shown's.
 */
export type ItemDetailPosteRow = { itemId: string; label: string; state: string; sign: StateSignKind | null; quantity: string | null;
  plans?: number;
  /** A poste the member added on this plan (« Nouveau poste »): said under its quantity, « à la main ». */
  manual?: boolean; unit?: string | null; waitingUnit?: string | null };

/** The sign of an item's state: validated once accepted, entered by hand, to decide, or failed. */
export function itemDetailPosteSign(line: ItemDetailLine, decided: boolean): StateSignKind | null {
  if (decided && line.decision === "accepted") return "validated";
  if (decided && line.decision === "entered") return "manual";
  if (line.state === "failed") return "blocking";
  if ((decided && line.decision === "pending") || line.state === "uncertain") return "proposed";
  return null;
}

type Props = {
  rows: readonly ItemDetailPosteRow[];
  /** The item shown, selected in the list when it is one of its rows. */
  itemId: string;
  /** « N à décider », else the number of items. */
  count: string | null;
  loading: boolean;
  /** The list is shown (a review whose items were all not found shows only their disclosure). */
  showList: boolean;
  list: RefObject<HTMLUListElement | null>;
  onListKey: (event: ReactKeyboardEvent<HTMLUListElement>) => void;
  onOpen: (itemId: string) => void;
  /** A note under the list's heading (« 2 postes retirés de la liste »). */
  note?: string | null;
  /** « Postes compatibles » (PostePreselection): what the plan pointed may go to, at the head of the list. */
  preselection?: ReactNode;
  scopes?: ReactNode;
  composer?: ReactNode;
  /** « Postes non trouvés (n) »: the review's items its analysis did not find, folded at the end. */
  notFound?: {
    count: number; open: boolean; rows: readonly ItemDetailPosteRow[]; firstItemId: string | null | undefined;
    onToggle: (open: boolean) => void;
  } | null;
  /** Under 64rem, the review's previous and next items (its own buttons), or the keys of the list. */
  steps?: { previous: boolean; next: boolean; onStep: (step: -1 | 1) => void; hidden: boolean } | null;
  /** Folded by the member; the detail opens it again before it gives the list the focus. Shown at every width until
   *  then: the list holds the keyboard, so a narrow workspace does not fold it into a sheet's heading. */
  control: WorkspacePanelControl;
  /** The panel's id in the page: what the button of its window names. */
  id?: string;
  /** Beside the heading: « Périmètre », which scopes the list, and under 64rem the poste's own actions. */
  actions?: ReactNode;
  /** As a window, the icon of its rail button (ITEM_DETAIL_WINDOW_ICONS). */
  icon?: ReactNode;
};

/**
 * The panel « Liste des postes » of the detail: the queue the table filtered, as a listbox the keyboard drives (↑ ↓ to move,
 * Entrée to the evidence, Échap back to the table, V E I Q (or F2) to decide), the review's items not found folded at its end.
 * Under 64rem its foot holds the review's previous and next, or the keys of the list. From 64rem, a window of the end
 * column, it has no foot: the end rail steps through the postes (« Poste précédent / suivant ») and the keys are listed
 * in « Raccourcis clavier » (KeyboardShortcutsModal); « Poste sélectionné » is docked under it, one block
 * (ItemDetailEndColumn), which shares its height as its class `postesWindow` says.
 */
export function ItemDetailPostesPanel({ rows, itemId, count, loading, showList, list, onListKey, onOpen, note, preselection, notFound, steps,
  control, id, actions, icon, scopes, composer }: Props) {
  const { text: uiText } = useUiLanguage();
  const selected = rows.some((row) => row.itemId === itemId);
  // The keys that move: each decision button already shows its own key (« Écarter E »), so the hint does not repeat them.
  const keys = ["↑ ↓ poste", "Entrée preuve", "Échap tableau"];
  const windowed = useWorkspaceWindowed();
  return (
    <WorkspacePanel title="Liste des postes" id={id} icon={icon} count={count ?? undefined} control={control} actions={actions}
      className={styles.postesWindow}
      footer={windowed ? null : steps ? (steps.hidden ? null : (
        <>
          <Button variant="ghost" size="xs" disabled={!steps.previous} onClick={() => steps.onStep(-1)}>Précédent</Button>
          <Button variant="ghost" size="xs" className="ml-auto" disabled={!steps.next} onClick={() => steps.onStep(1)}>Suivant</Button>
        </>
      )) : (
        // A hint is read whole: it wraps between its keys at any column width, never inside one, never cut.
        <p className="typo-meta m-0 min-w-0 normal-case">
          {keys.map((key, index) => (
            <Fragment key={key}>{index > 0 ? " - " : null}<span className="whitespace-nowrap">{key}</span></Fragment>
          ))}
        </p>
      )}>
      {scopes}
      {note ? <p className="border-b border-border-subtle px-4 py-2 text-xs text-muted-foreground">{note}</p> : null}
      {preselection}
      {loading ? (
        <p className="flex items-center gap-2 px-4 py-4 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement des postes…</p>
      ) : null}
      {showList ? (
        <ul ref={list} role="listbox" aria-label="Liste des postes" tabIndex={0} onKeyDown={onListKey}
          aria-keyshortcuts="ArrowUp ArrowDown Enter Escape V E I Q F2"
          aria-activedescendant={selected ? `poste-detail-${itemId}` : undefined} className={cn(styles.postes, composer && styles.composingList)}>
          {rows.map((row) => (
            <li key={row.itemId} id={`poste-detail-${row.itemId}`} role="option" aria-selected={row.itemId === itemId}
              title={`${row.label} - ${row.state}${row.manual ? " - ajouté à la main" : ""}${row.plans && row.plans > 1
                ? ` - ${uiFill(uiText("total de {count} plans"), { count: row.plans })}` : ""}`}
              onClick={() => { if (row.itemId !== itemId) onOpen(row.itemId); list.current?.focus(); }}
              className={cn(workspaceContent.row, styles.posteRow, styles.twoLines, row.itemId === itemId && workspaceContent.rowSelected)}>
              <span className="flex min-w-0 flex-1 items-start gap-1">
                <UnitMark unit={row.unit ?? row.waitingUnit} />
                <span className="min-w-0 text-start">
                  <span className={cn(styles.label, "font-medium text-foreground")}>{row.label}</span>
                  {row.waitingUnit ? <span className="block text-xs font-normal text-primary">À mesurer</span> : null}
                </span>
              </span>
              <span className="sr-only">{row.state}</span>
              <span className="flex flex-col items-end text-end">
                <span className="typo-data">{row.quantity ?? row.waitingUnit ?? "-"}</span>
                {row.manual && !row.waitingUnit ? <span className="typo-meta" data-testid="poste-ajoute-a-la-main">à la main</span> : null}
                {row.plans && row.plans > 1 ? <span className="typo-meta"><UiText value="{count} plans" values={{ count: row.plans }} /></span> : null}
              </span>
              <span className={styles.sign}>{row.sign ? <StateSign kind={row.sign} /> : null}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {composer}
      {notFound && notFound.count > 0 ? (
        <details className="border-t border-border-subtle px-2 py-1" open={notFound.open}
          onToggle={(event) => notFound.onToggle(event.currentTarget.open)}>
          <summary className={cn(workspaceContent.row, "cursor-pointer text-muted-foreground transition-colors duration-[120ms] hover:text-foreground")}>
            Postes non trouvés ({notFound.count})
          </summary>
          {notFound.rows.length > 0 ? (
            <ul className={styles.postes}>
              {notFound.rows.map((row) => (
                <li key={row.itemId}>
                  <Button type="button" variant="ghost" size="sm" aria-current={row.itemId === itemId ? "true" : undefined} title={row.label}
                    onClick={() => onOpen(row.itemId)}
                    className={cn(workspaceContent.row, styles.twoLines, "h-auto w-full justify-start font-normal", row.itemId === itemId && workspaceContent.rowSelected)}>
                    <span className={styles.label}>{row.label}</span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : notFound.firstItemId ? (
            <Button type="button" size="xs" variant="outline" className="my-1" onClick={() => onOpen(notFound.firstItemId!)}>
              Voir les postes non trouvés
            </Button>
          ) : null}
        </details>
      ) : null}
    </WorkspacePanel>
  );
}
