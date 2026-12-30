"use client";

import Link from "next/link";
import { ChevronRight, FileText, Hash, Maximize, Minimize, Ruler, Search, SquareDashed } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { workspaceContent, WorkspacePanel, WorkspaceStrip, WorkspaceTabs } from "@/components/workspace";
import { QUANTITY_FORMAT } from "@/lib/format/fr";
import { describeItemGap, describeItemGapPercent, describeItemGapUnavailable, describeItemReference, ITEM_COMPARISON_LABELS, itemComparison,
  type ItemListOrigin } from "@/lib/takeoff/item-comparison";
import { describeSheetAlternatives, describeSheetCounted, itemSheetSummary } from "@/lib/takeoff/item-sheet-summary";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity, ITEM_DECISION_LABELS, itemGapToVerify } from "@/lib/takeoff/item-table-labels";

import type { AtelierProof } from "../atelier-review-navigation";
import { atelierProofs } from "../atelier-review-navigation";
import type { AtelierPanels } from "./atelier-layout";

import styles from "../AtelierTypography.module.css";
import { INITIAL_REGISTER_FILTER, registerGroups, systemColor, type RegisterFilter, type RegisterIndex } from "./atelier-register";
import registerStyle from "./AtelierRegister.module.css";
import postRegister from "./PostRegister.module.css";

// The parts of the metering workshop's frame (AffaireQuantityReview.tsx) that the Workspace kit lays out: the sheets of
// the post along the top, the strip of the screen at the top end, and the post's panel at the top of the end column.

/** A sheet of the post: a page of a plan an answer read. `value` is unique among the post's sheets. */
export type AtelierSheet = { value: string; plan: string; page: number; kind?: string };

// Two revisions often differ only at the end of the drawing number. Keep both ends visible,
// and the unabridged identifier in the tab's accessible name and tooltip.
function compactPlanName(name: string, suffix = 12) {
  const chars = Array.from(name);
  return chars.length <= suffix + 7 ? name : `${chars.slice(0, 5).join("")}…${chars.slice(-suffix).join("")}`;
}

// Distinguish references that differ only in the hidden middle, including on touch screens.
function compactChoices(names: string[], suffix?: number) {
  const labels = names.map(name => compactPlanName(name, suffix));
  if (new Set(labels).size === labels.length) return labels;
  return labels.map((label, index) => `${index + 1} - ${label}`);
}

/** The post's sheets, one tab each: « p. 2 » then the plan's name. Choosing one opens it as a post's row does. */
export function AtelierSheetTabs({ sheets, value, onSelect }: {
  sheets: readonly AtelierSheet[];
  value: string | null;
  onSelect: (value: string) => void;
}) {
  // A sheet the address names that is none of the post's (a stale bookmark: a page the answer does not designate) keeps
  // no tab selected: the tabs would otherwise select its neighbour, and open another sheet than the one asked for.
  const selected = value !== null && sheets.some(sheet => sheet.value === value) ? value : null;
  const labels = compactChoices(sheets.map(sheet => sheet.plan));
  return <WorkspaceTabs label="Feuilles du poste" value={selected} onValueChange={next => { if (next !== selected) onSelect(next); }}
    tabs={sheets.map((sheet, index) => ({ value: sheet.value, label: sheet.kind ? `${sheet.kind} - ${labels[index]}` : labels[index], name: `${sheet.plan} - page ${sheet.page}`,
      icon: <span className={`typo-data ${styles.sheetPage}`}>p. {sheet.page}</span> }))} />;
}

/** The strip of the top end: the affaire and the screen, extra actions, the count's switch when the sheet has one, fullscreen. */
export function AtelierStrip({ name, count, fullscreen, extraAction }: {
  name: string;
  count: { pressed: boolean; toggle: () => void } | null;
  fullscreen: { on: boolean; ref: RefObject<HTMLButtonElement | null>; toggle: () => void } | null;
  extraAction?: ReactNode;
}) {
  const fullscreenLabel = fullscreen?.on ? "Quitter le plein écran" : "Plein écran";
  return <WorkspaceStrip label={`${name} - Métré`}>
    {extraAction}
    {count && <Button size="sm" variant="ghost" aria-pressed={count.pressed} onClick={count.toggle}>
      {count.pressed ? "Vue du plan" : "Comptage des symboles"}
    </Button>}
    {fullscreen && <Button ref={fullscreen.ref} size="sm" variant="ghost" aria-label={fullscreenLabel} aria-pressed={fullscreen.on}
      title={fullscreenLabel} className={styles.fullscreen} onClick={fullscreen.toggle}>
      {fullscreen.on ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
      <span>{fullscreenLabel}</span>
    </Button>}
  </WorkspaceStrip>;
}

/** The sign and tone of each decision on a post: the board's validated, proposed and manual states. */
const DECISION_STATE: Record<ItemTableResponseLine["decision"], { sign: StateSignKind | null; tone: "success" | "warning" | "neutral" }> = {
  accepted: { sign: "validated", tone: "success" },
  pending: { sign: "proposed", tone: "warning" },
  entered: { sign: "manual", tone: "neutral" },
  set_aside: { sign: null, tone: "neutral" },
  none: { sign: null, tone: "neutral" },
};

/**
 * The post shown, at the top of the end column: its decision, its lot, its name and what the plans measure (the figure,
 * with its perimeter), then the DPGF and the gap computed on the whole affaire, the same as the review's (TI-854), and
 * what the sheet shown holds apart from that total. No decision here: the post's detail takes them.
 * `affaireLine`: in a plan's scope, the post over the whole affaire once read; without it the gap says its perimeter.
 */
export function AtelierPostePanel({ line, affaireLine, listOrigin, wholeAffaire, sheet, shown, showQuantities = true }: {
  line: ItemTableResponseLine;
  affaireLine?: ItemTableResponseLine | null;
  listOrigin: ItemListOrigin | null | undefined;
  wholeAffaire: boolean;
  showQuantities?: boolean;
  sheet: string | null;
  /** The sheet shown: the answer that read it and its page. */
  shown?: { answerId: string; page: number } | null;
}) {
  const affaire = wholeAffaire ? line : affaireLine ?? null;
  // What the gap and the figure are read on: the whole affaire, or the plan's own reading until the affaire is read.
  const total = affaire ?? line;
  const comparison = itemComparison(total, { listOrigin, wholeAffaire: affaire !== null });
  const state = DECISION_STATE[line.decision];
  const { gap, unavailable } = comparison;
  const gapPercent = gap ? describeItemGapPercent(gap) : null;
  const reference = describeItemReference(comparison.reference);
  const onSheet = shown ? itemSheetSummary(line, shown.answerId, shown.page) : null;
  const alternatives = onSheet ? describeSheetAlternatives(onSheet) : null;
  const corrected = shown && line.readings.find(r => r.answer?.answerId === shown.answerId)?.answer?.observations
    .some(o => o.page === shown.page && o.role === "contribution" && o.row && !o.row.isExcluded && o.row.quantity !== o.quantity);
  const details: DefinitionItem[] = [
    ...(reference ? [{ term: ITEM_COMPARISON_LABELS.reference, value: reference, mono: comparison.reference.kind === "value" }] : []),
    // One row, a figure or the reason there is none: « no comparison possible » never reads as « no gap ».
    // A list that comes from no DPGF has nothing to compare with: no row at all.
    // The words of `describeItemGapFigure`; in a narrow panel a long gap breaks between its quantity and its percentage.
    ...(gap ? [{ term: corrected ? "Écart initial" : ITEM_COMPARISON_LABELS.gap, value: gapPercent
      ? <><span className="whitespace-nowrap">{describeItemGap(gap)}</span>, <span className="whitespace-nowrap">soit {gapPercent}</span></>
      : describeItemGap(gap),
      tone: gap.quantity !== 0 && itemGapToVerify(total) ? "warning" as const : "default" as const }]
      : unavailable !== "no_reference" ? [{ term: ITEM_COMPARISON_LABELS.gap,
        value: describeItemGapUnavailable(unavailable), tone: "muted" as const, mono: false }] : []),
    ...(onSheet ? [{ term: corrected ? "Feuille après correction" : "Sur cette feuille", value: describeSheetCounted(onSheet) }] : []),
    ...(alternatives ? [{ term: "Variante non retenue", value: alternatives, tone: "muted" as const }] : []),
    // Keep the sheet suffix and page visible even on a touch screen without hover.
    ...(sheet ? [{ term: "Feuille", value: <span className="wrap-anywhere" title={sheet}>{compactPlanName(sheet, 19)}</span>, mono: false }] : []),
  ];
  // The figure is the one the review shows for this post, also while a reading of it is still to verify.
  const observed = total.observed;
  const note = [affaire ? "Affaire entière" : "Ce plan seul", observed?.partial ? "partiel" : null,
    total.state === "uncertain" ? "à vérifier" : null].filter(Boolean).join(" - ");
  return <div className={workspaceContent.body}>
    <div className={styles.posteHead}>
      <Badge variant={state.tone}>{state.sign && <StateSign kind={state.sign} />}{ITEM_DECISION_LABELS[line.decision]}</Badge>
      {line.sectionPath.length > 0 && <OneLine as="p" className="typo-meta">{line.sectionPath.join(" › ")}</OneLine>}
      <p className={workspaceContent.sectionTitle}>{line.label}</p>
    </div>
    {showQuantities && <KeyFigure size="atelier" label={corrected ? "Mesure initiale" : ITEM_COMPARISON_LABELS.measured} value={observed ? QUANTITY_FORMAT.format(observed.quantity) : "-"}
      unit={observed?.unit} note={note} />}
    {showQuantities && details.length > 0 && <DefinitionList items={details} />}
  </div>;
}

/** The post's panel where the workshop lays it out itself (the count): the viewer lays it in its end column. */
export function AtelierPosteFrame({ panels, footer, children }: { panels: AtelierPanels; footer?: ReactNode; children: ReactNode }) {
  return <WorkspacePanel title="Poste sélectionné" control={panels.control("poste")} footer={footer}>
    {children}
  </WorkspacePanel>;
}

/** The sheet of a post as the posts' list names it: which one was picked there. */
export const atelierPostPick = (target: { itemId: string; answerId: string; page: number }) =>
  `${target.itemId}:${target.answerId}:${target.page}`;

/** A sheet picked from « Liste des postes », kept until the list shown with it has taken the keyboard back (`taken`). */
export type AtelierPostsPick = { sheet: string; taken: boolean };

/**
 * Where the keyboard goes as the workshop shows another sheet: a sheet picked from « Liste des postes » gives it back to the list
 * shown with it, once (AtelierPostsTable); any other way to a sheet, or a picked sheet that ends without the list (its
 * plan unavailable, a page its answer does not name), gives it to the workshop's heading. `shown`: the sheet shown
 * (atelierPostPick); `waiting`: what decides the frame is still loading; `postsShown`: the frame shows the list.
 */
export function useAtelierSheetFocus(heading: RefObject<HTMLElement | null>, { workshop, shown, waiting, postsShown }: {
  workshop: boolean; shown: string; waiting: boolean; postsShown: boolean;
}) {
  const picked = useRef<AtelierPostsPick | null>(null);
  useEffect(() => {
    const pick = picked.current;
    if (workshop && pick?.sheet === shown) {
      // Already taken (the list shown in the same commit): nothing left to give.
      if (pick.taken) picked.current = null;
      return;
    }
    picked.current = null;
    if (workshop) heading.current?.focus({ preventScroll: true });
  }, [heading, workshop, shown]);
  useEffect(() => {
    const pick = picked.current;
    if (!pick || pick.taken || waiting || postsShown) return;
    picked.current = null;
    heading.current?.focus({ preventScroll: true });
  }, [heading, waiting, postsShown]);
  /** A sheet picked in the list: kept only once `leave` has left for it (a leave the guard refuses keeps nothing). */
  const pick = useCallback((target: { itemId: string; answerId: string; page: number }, leave: () => boolean) => {
    if (leave()) picked.current = { sheet: atelierPostPick(target), taken: false };
  }, []);
  return { picked, pick };
}

/**
 * The posts the workshop shows (a lot, the gaps to settle), in the start column: each row opens its sheet, one per
 * sheet when a post was read on several; the post shown is on sand and its sheet is not a link.
 * `picked`, kept by the workshop (useAtelierSheetFocus): the sheet last picked here. The frame is mounted again with the
 * sheet it opens, and the keyboard lost with the link: the list shown with that sheet takes it back on the post shown,
 * once, unless the member moved it elsewhere meanwhile.
 */
export function AtelierPostsTable({ rows, selected, sections, gapReview, planKey, proofName, open, picked, register }: {
  rows: readonly ItemTableResponseLine[];
  selected: { itemId: string; answerId: string; page: number };
  sections: readonly string[] | null | undefined;
  gapReview: boolean;
  planKey: string | undefined;
  proofName: (answerId: string, page: number, index: number) => string;
  open: (target: AtelierProof) => void;
  picked?: RefObject<AtelierPostsPick | null>;
  register?: {
    includeManual?: boolean;
    index: RegisterIndex;
    showQuantities: boolean;
    filters: RegisterFilter;
    change: (filter: RegisterFilter) => void;
    total: number;
    status?: string;
    onDetail: (itemId: string) => void;
  };
}) {
  const [local, setLocal] = useState(INITIAL_REGISTER_FILTER);
  const filters = register?.filters ?? local;
  const change = register?.change ?? setLocal;
  const groups = registerGroups(rows, register?.index ?? new Map(), filters, planKey);
  const visible = groups.reduce((count, group) => count + group.rows.length, 0);
  const quantities = register?.showQuantities ?? true;
  const shown = useRef<HTMLSpanElement>(null);
  const shownPick = atelierPostPick(selected);
  useEffect(() => {
    // A selection opened from the review or by WebMCP may be below the fold.
    // Show its quantities too, without moving the member's keyboard focus.
    shown.current?.closest("tr")?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    const pick = picked?.current;
    if (!pick || pick.taken || pick.sheet !== shownPick) return;
    // Once: a list mounted again later for the same sheet (another revision, another visit) leaves the keyboard be.
    pick.taken = true;
    const focused = document.activeElement;
    // A focus the member moved elsewhere meanwhile stays where it is.
    if (focused && focused !== document.body && focused.isConnected) return;
    shown.current?.focus({ preventScroll: true });
  }, [picked, shownPick]);
  return <div className={`${postRegister.frame} ${registerStyle.register}`}>
    <div className={registerStyle.filters}>
      <label><Search size={16} aria-hidden />
        <span className="sr-only">Rechercher dans les postes affichés</span>
        <Input size="sm" className="border-0 shadow-none px-0" type="search" placeholder="Poste, réseau, Ø, repère…" value={filters.query}
          onChange={event => change({ ...filters, query: event.target.value })} />
      </label>
      <div>
        <NativeSelect size="sm" aria-label="Système" value={filters.system} onChange={event => change({ ...filters, system: event.target.value })}>
          <option value="">Tous les systèmes</option>
          {groups.map(group => <option key={group.key} value={group.key}>{group.name}</option>)}
        </NativeSelect>
        <NativeSelect size="sm" aria-label="Filtrer les postes" value={filters.filter}
          onChange={event => change({ ...filters, filter: event.target.value as RegisterFilter["filter"] })}>
          <option value="all">Tous les postes</option>
          <option value="pending">À décider</option>
          <option value="located">Avec vue</option>
          <option value="unlocated">Sans vue</option>
        </NativeSelect>
      </div>
      {register?.status && <p role="status">{register.status}</p>}
    </div>
    <table aria-label="Postes affichés dans l'atelier" className={`register-table ${styles.posts}`} data-register="atelier">
    <caption className="typo-meta">
      {sections?.join(" - ") || "Tous les lots"}{gapReview && <> - <span className={styles.gap}>Écarts à arbitrer</span></>}
    </caption>
    <thead><tr><th scope="col">Poste</th>{quantities && <><th scope="col" data-figure>DPGF</th><th scope="col" data-figure>Observé</th></>}</tr></thead>
    {groups.filter(group => group.rows.length).map(group => {
      const expanded = !filters.folded.has(group.key);
      return <tbody key={group.key}>
        <tr className={registerStyle.system}><th scope="rowgroup" colSpan={quantities ? 3 : 1}>
          <Button variant="ghost" size="sm" type="button" aria-expanded={expanded} onClick={() => {
            const folded = new Set(filters.folded);
            if (expanded) folded.add(group.key);
            else folded.delete(group.key);
            change({ ...filters, folded });
          }}>
            <ChevronRight size={15} aria-hidden /><span aria-hidden className={registerStyle.dot} style={{ backgroundColor: systemColor(group.name) }} />
            {group.name}<span className={registerStyle.number}>{group.rows.length}</span>
          </Button>
        </th></tr>
        {expanded && group.rows.map(row => {
          const current = row.itemId === selected.itemId;
          const Unit = /^(m|ml)$/i.test(row.expectedUnit ?? "") ? Ruler : /^m[²2]$/i.test(row.expectedUnit ?? "") ? SquareDashed
            : /^u$/i.test(row.expectedUnit ?? "") ? Hash : FileText;
          const targets = atelierProofs(row, planKey, register?.includeManual, selected.page);
          const names = targets.length > 1 ? targets.map((target, index) => proofName(target.answerId, target.page, index)) : [];
          const labels = compactChoices(names, 19);
          return <tr key={row.itemId} aria-current={current ? "true" : undefined} data-selected={current || undefined}>
            <th scope="row">
              <Unit className={registerStyle.unit} size={15} aria-hidden />
              {row.reference?.dpgfReference && <small className={registerStyle.ref}>{row.reference.dpgfReference}</small>}
              {!targets.length && register
                ? <Button variant="link" className={styles.postLink} onClick={() => register.onDetail(row.itemId)}>{row.label} - Sans vue</Button>
                : targets.length !== 1 && row.label}
              {targets.map((target, index) => {
                const key = `${target.answerId}:${target.page}`;
                const proof = names[index];
                const full = proof ? `${row.label} - ${proof}` : undefined;
                const label = labels[index] ?? row.label;
                return current && target.answerId === selected.answerId && target.page === selected.page
                  ? <span key={key} title={full} ref={shown} tabIndex={-1} className={styles.postLabel}>{label}</span>
                  : <Button key={key} title={full} aria-label={full} variant="link" className={styles.postLink} onClick={() => open(target)}>{label}</Button>;
              })}</th>
            {quantities && <><td data-figure><span aria-hidden="true" className={postRegister.figureLabel}>DPGF</span>{row.reference ? formatItemQuantity(row.reference.quantity, row.expectedUnit) : "-"}</td>
            <td data-figure><span aria-hidden="true" className={postRegister.figureLabel}>Observé</span>{row.observed ? <>{formatItemQuantity(row.observed.quantity, row.observed.unit)}
              {row.observed.partial ? " (partiel)" : null}</> : "-"}</td></>}
          </tr>;
        })}</tbody>;
    })}
  </table>
  {!visible && <p className={styles.postsNote}>Aucun poste sur cette page.</p>}
  <div className={registerStyle.summary}>
    <span>{visible} / {rows.length} postes{register && register.total > rows.length ? ` sur cette page - ${register.total} au total` : ""}</span>
    {(filters.query || filters.system || filters.filter !== "all" || filters.folded.size > 0) &&
      <Button variant="ghost" size="sm" type="button" onClick={() => change(INITIAL_REGISTER_FILTER)}>Tout afficher</Button>}
  </div>
  </div>;
}

/** The way to the post's detail, under the post's panel: kept while work on the plan is not saved. */
export function AtelierPosteLink({ href, blocksNavigation }: { href: string; blocksNavigation: RefObject<(() => boolean) | null> }) {
  return <Link href={href} className={styles.posteLink}
    onNavigate={(event) => { if (blocksNavigation.current?.()) event.preventDefault(); }}>Ouvrir le poste de métré</Link>;
}

/** The workshop's trail, at every width, at the start of its top row (AtelierTopStart). */
export function AtelierCompactTrail({ children }: { children: ReactNode }) {
  return <nav aria-label="Fil d'Ariane de l'Atelier" className={styles.compactTrail}>{children}</nav>;
}

/**
 * The start of the workshop's top row: its trail, then the post's sheets. One row with them, so the trail takes no
 * line of its own over the plan; they wrap when the row is too narrow. The row's start leaves in « Plan seul ».
 */
export function AtelierTopStart({ trail, sheets }: { trail: ReactNode; sheets: ReactNode }) {
  return <div className={styles.topStart}>{trail}{sheets}</div>;
}
