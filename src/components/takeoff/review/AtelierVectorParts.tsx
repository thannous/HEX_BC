"use client";

import type { ReactNode, RefObject } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight, Hand, LoaderCircle, Maximize2, Minus, MousePointer2, Plus, Route, SquareDashed, X } from "lucide-react";

import { uiString } from "@/components/i18n/ui-copy";
import { PlanAnnotationButton } from "@/components/takeoff/plan-annotation-button";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import {
  useWorkspacePanels,
  workspaceContent,
  WorkspaceTool,
  WorkspaceToolbar,
  WorkspaceToolbarSelect,
  WorkspaceToolbarSeparator,
  WorkspaceToolbarText,
  WorkspaceToolButton,
  WorkspaceToolGroup,
  WorkspacePanel,
  type WorkspacePanelControl,
  type WorkspaceToolbarOption,
} from "@/components/workspace";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { formatDecimal } from "@/lib/format/fr";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

import styles from "../AtelierTypography.module.css";
import type { AtelierPanelName, AtelierPanels } from "../atelier/atelier-layout";

// The parts of the vector viewer that the metering workshop lays out in its floating panels and toolbar
// (TakeoffVectorViewer.tsx): the network toggles (the review's settings column shows them too), the inspector of the
// picked element and the workshop's toolbar.

type VectorItem = TakeoffVectorReadingResponse["pages"][number]["items"][number];
/** A network's toggle: its family, length and colour; `subNetworks`, the lengths of the sub-networks its labels print, if any. */
export type VectorNetwork = { name: string; length: number; color: string; subNetworks?: string | null };

/** How a host names the workshop's posts and post panels: the targeted review's « Lignes à revoir » and « Décision ». */
export type WorkshopPanelNames = Partial<Record<"posts" | "poste", {
  title: string;
  count?: ReactNode;
  landmark?: "region" | "complementary";
}>>;
/** A panel a host adds to the start column, under its posts (the targeted review's « Couverture »). Its state is the
 *  host's; Escape folds it as the others. A trace does not hold it: it neither leaves the plan nor holds a draft. */
export type WorkshopPanel = {
  panelKey: string;
  title: string;
  count?: ReactNode;
  /** The host screen's control of it (useWorkspacePanels). */
  control: WorkspacePanelControl;
  children: ReactNode;
};

/** Why the page's scale is not verified, in one sentence: what the member reads over the plan, or in the review's
 *  settings. */
export function unverifiedScaleWarning(calibrated: boolean, reason: string | null | undefined): string {
  if (!calibrated) return `Échelle non vérifiée (${reason ?? "raison inconnue"}) : ni longueur ni surface sur cette page.`;
  return reason === "ambiguous_scale" ? "Le détail ne possède pas de cadre d’échelle vérifiable. Les longueurs sont écartées."
    : "Une cote contredit la calibration. Les longueurs et surfaces de cette feuille passent par la revue.";
}

/** Why a page whose letters are drawn (page-images.ts hasDrawnLetters) measures nothing, and what gets it read: another
 *  file of the plan, added in the affaire's dossier. */
export function DrawnLettersMessage({ sayScale, projectId }: { sayScale: boolean; projectId: string | undefined }) {
  return <>
    <span>Texte non sélectionnable : {sayScale ? "échelle et étiquettes" : "étiquettes"} non lues. Demandez le DWG ou un PDF au texte sélectionnable.</span>{" "}
    {projectId ? <Link className="shrink-0 whitespace-nowrap underline underline-offset-4 pointer-coarse:py-2" href={`${affaireSectionHref(projectId, "dossier")}#intake`}>Voir le dossier</Link> : null}
  </>;
}

/** The page shown in the toolbar: « Page 2 / 5 » between its arrows, or the page a sheet fixes, saying so. With
 *  `choice`, the reading between the arrows opens the list of every page read (« Page lue »). */
export type WorkshopPageControl = { position: string; fixed?: string; previous?: () => void; next?: () => void;
  choice?: { value: string; options: readonly WorkspaceToolbarOption[]; choose: (value: string) => void } };

/** One handler for a toggle: React fires onClick and onChange for the same click, so Alt is read from the change's click. */
const isolating = (event: { nativeEvent: Event }) => (event.nativeEvent as MouseEvent).altKey === true;

/**
 * The toggle of each network of the page and of its surfaces: a checkbox shows or hides it, Alt-click shows it alone.
 * `atelier` draws them as the workshop's rows (a colour tick, the length in figures); the review keeps its list, where
 * `drawnLetters` says why it is empty (the workshop says it over the plan).
 */
export function VectorNetworkToggles({ drawnLetters, networks, surfaces, surfaceArea, sources, hidden, disabled, toggle, surfacesName, surfaceColor, atelier }: {
  drawnLetters?: ReactNode;
  networks: readonly VectorNetwork[];
  surfaces: number;
  surfaceArea: number;
  sources: ReadonlyMap<string, string>;
  hidden: ReadonlySet<string>;
  disabled: boolean;
  toggle: (name: string, isolate: boolean) => void;
  surfacesName: string;
  surfaceColor: string;
  atelier: boolean;
}) {
  if (atelier) return <>
    <div role="group" aria-label="Réseaux" className={styles.toggles}>
      {networks.length === 0 ? <p className="text-xs text-muted-foreground">Aucun réseau mesuré sur cette page.</p> : null}
      {networks.map((entry) => (
        <label key={entry.name} className={`${workspaceContent.row} ${styles.toggle}`} title="Alt-clic : n’afficher que ce réseau">
          <input type="checkbox" checked={!hidden.has(entry.name)} aria-label={`Afficher ${entry.name}`} disabled={disabled}
            onChange={(event) => toggle(entry.name, isolating(event))} />
          <span aria-hidden className={workspaceContent.tick} style={{ "--tick-color": entry.color } as React.CSSProperties} />
          <span className={styles.toggleName}>{entry.name}</span>
          <span className="typo-data">{formatDecimal(entry.length, 2)} m</span>
          {sources.get(entry.name) ? <span className={styles.toggleSource}>{sources.get(entry.name)}</span> : null}
          {entry.subNetworks ? <span className={styles.toggleSource}>{entry.subNetworks}</span> : null}
        </label>
      ))}
    </div>
    {surfaces > 0 ? (
      <div role="group" aria-label="Surfaces" className={styles.toggles}>
        <label className={`${workspaceContent.row} ${styles.toggle}`} title="Alt-clic : n’afficher que les surfaces">
          <input type="checkbox" checked={!hidden.has(surfacesName)} disabled={disabled} aria-label="Afficher les surfaces"
            onChange={(event) => toggle(surfacesName, isolating(event))} />
          <span aria-hidden className={`${workspaceContent.tick} ${styles.surfaceTick}`} style={{ "--tick-color": surfaceColor } as React.CSSProperties} />
          <span className={styles.toggleName}>{surfacesName} ({surfaces})</span>
          <span className="typo-data">{formatDecimal(surfaceArea, 2)} m²</span>
        </label>
      </div>
    ) : null}
  </>;
  return <>
    <div role="group" aria-label="Réseaux" className="flex flex-col gap-1">
      {drawnLetters ? <p className="text-xs text-warning">{drawnLetters}</p>
        : networks.length === 0 ? <p className="text-xs text-muted-foreground">Aucun réseau mesuré sur cette page.</p> : null}
      {networks.map((entry) => (
        <label key={entry.name} className="flex flex-wrap items-center gap-x-2 text-sm" title="Alt-clic : n’afficher que ce réseau">
          <input type="checkbox" checked={!hidden.has(entry.name)} aria-label={`Afficher ${entry.name}`}
            disabled={disabled}
            onChange={(event) => toggle(entry.name, isolating(event))} />
          <span aria-hidden className="inline-block size-3 rounded-tag" style={{ background: entry.color }} />
          <span className="font-medium">{entry.name}</span>
          <span className="ml-auto tabular-nums text-muted-foreground">{formatDecimal(entry.length, 2)} m</span>
          {sources.get(entry.name) ? <span className="basis-full pl-6 text-xs text-muted-foreground">{sources.get(entry.name)}</span> : null}
          {entry.subNetworks ? <span className="basis-full pl-6 text-xs text-muted-foreground">{entry.subNetworks}</span> : null}
        </label>
      ))}
    </div>
    {surfaces > 0 ? (
      <div role="group" aria-label="Surfaces" className="flex flex-col gap-1">
        <label className="flex items-center gap-2 text-sm" title="Alt-clic : n’afficher que les surfaces">
          <input type="checkbox" checked={!hidden.has(surfacesName)} disabled={disabled} aria-label="Afficher les surfaces"
            onChange={(event) => toggle(surfacesName, isolating(event))} />
          <span aria-hidden className="inline-block size-3 rounded-tag border-2" style={{ borderColor: surfaceColor }} />
          <span className="font-medium">{surfacesName} ({surfaces})</span>
          <span className="ml-auto tabular-nums text-muted-foreground">
            {formatDecimal(surfaceArea, 2)} m²
          </span>
        </label>
      </div>
    ) : null}
  </>;
}

/**
 * The element picked on the plan, in the workshop's end column under the post: what it is and what it measures. An
 * aside of its own (the member closes it, Escape too); its heading folds it like the other panels.
 */
export function AtelierInspector({ item, title, color, postLabel, sheet, metres, closeRef, onClose, onEditRoom }: {
  item: VectorItem;
  title: string;
  color: string | null;
  postLabel: string | null;
  sheet: string;
  metres: (length: number) => string;
  closeRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onEditRoom?: () => void;
}) {
  // Asked open as it shows up (the member's selection is the ask, so it is the sheet used last); the member's fold and
  // the frame's apart.
  const inspector = useWorkspacePanels(INSPECTOR_PANEL, {}, { inspector: true });
  const { length_m: length, area_m2: area, dn } = item.geometry;
  const details: DefinitionItem[] = [
    ...(postLabel !== null ? [{ term: "Poste", value: postLabel, mono: false }] : []),
    ...(length !== null ? [{ term: "Longueur du tracé", value: metres(length) }] : []),
    ...(area !== null ? [{ term: "Surface du tracé", value: `${area.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} m²` }] : []),
    ...(dn !== null ? [{ term: "Diamètre nominal", value: `DN ${dn}` }] : []),
    { term: "Feuille", value: sheet, mono: false },
  ];
  return <WorkspacePanel title="Élément sélectionné" landmark="complementary" control={inspector.control("inspector")}
    bodyClassName={workspaceContent.body}
    actions={<Button ref={closeRef} size="icon-sm" variant="ghost" aria-label="Replier l’inspecteur" onClick={onClose}><X aria-hidden /></Button>}>
    <p className={styles.inspectedTitle}>
      {color ? <span className={workspaceContent.tick} aria-hidden style={{ "--tick-color": color } as React.CSSProperties} /> : null}
      {title}
    </p>
    <DefinitionList items={details} />
    {onEditRoom ? (
      <div className="mt-2">
        <Button type="button" size="xs" variant="outline" onClick={onEditRoom}>
          Modifier cette pièce
        </Button>
      </div>
    ) : null}
  </WorkspacePanel>;
}

/** What a pipe trace holds while it goes: its panel lives in the settings, kept open; a post's link would leave the
 *  plan without the trace's guard, so the posts stay folded. Both headings say why instead of doing nothing. */
const TRACE_HOLDS: Partial<Record<AtelierPanelName, "open" | "collapsed">> = { settings: "open", posts: "collapsed" };
export const ATELIER_TRACE_LOCK = "Indisponible pendant le suivi de conduite : validez ou annulez d’abord le parcours.";

/** A workshop panel's props from the member's choice, unless a trace going on holds it (open whatever folded it). */
export function atelierPanelProps(name: AtelierPanelName, panels: AtelierPanels, tracing: boolean) {
  const held = tracing ? TRACE_HOLDS[name] : undefined;
  return {
    panelKey: name,
    control: panels.control(name, held === undefined ? undefined : held === "open"),
    locked: held ? ATELIER_TRACE_LOCK : undefined,
  };
}

const INSPECTOR_PANEL = ["inspector"] as const;

/** Marks the icon of a toolbar tool, to give it the focus back (the toolbar's buttons hold no ref of the screen). */
export const ATELIER_TOOL_ATTRIBUTE = "data-atelier-tool";
export function focusAtelierTool(root: HTMLElement | null, tool: "select" | "trace" | "room") {
  root?.querySelector(`[${ATELIER_TOOL_ATTRIBUTE}="${tool}"]`)?.closest<HTMLElement>("button")?.focus({ preventScroll: true });
}

/**
 * The workshop's toolbar, centred under the plan: the pointer's tools (select, pan, follow a pipe, measure a room),
 * the page shown, then the zoom of the plan and what goes with it (the surfaces' report, the plan being drawn).
 */
export function AtelierPlanToolbar({ panMode, toolsDisabled, setPanMode, trace, room, page, zoom, zoomBy, resetZoom, fit, extra, rendering }: {
  panMode: boolean | null;
  toolsDisabled: boolean;
  setPanMode: (pan: boolean) => void;
  trace: { disabled: boolean; start: () => void } | null;
  room?: { disabled: boolean; active: boolean; start: () => void } | null;
  page?: WorkshopPageControl | null;
  zoom: string;
  zoomBy: (factor: number) => void;
  resetZoom: () => void;
  fit: () => void;
  extra?: ReactNode;
  rendering: boolean;
}) {
  return <WorkspaceToolbar label="Zoom du plan">
    <WorkspaceToolGroup label="Outils de l’atelier" value={panMode === null ? null : panMode ? "pan" : "select"}
      onValueChange={(value) => setPanMode(value === "pan")}>
      <WorkspaceTool value="select" label="Sélectionner" disabled={toolsDisabled}
        icon={<MousePointer2 aria-hidden {...{ [ATELIER_TOOL_ATTRIBUTE]: "select" }} />} />
      <WorkspaceTool value="pan" label="Panoramique" disabled={toolsDisabled} icon={<Hand aria-hidden />} />
    </WorkspaceToolGroup>
    {trace && <WorkspaceToolButton label="Suivre cette conduite" disabled={trace.disabled} onClick={trace.start}
      icon={<Route aria-hidden {...{ [ATELIER_TOOL_ATTRIBUTE]: "trace" }} />} />}
    {room && <WorkspaceToolButton label={uiString("Mesurer une pièce")} disabled={room.disabled} pressed={room.active} onClick={room.start}
      icon={<SquareDashed aria-hidden {...{ [ATELIER_TOOL_ATTRIBUTE]: "room" }} />} />}
    {page ? <>
      <WorkspaceToolbarSeparator />
      {page.fixed ? <WorkspaceToolbarText>{page.position} · {page.fixed}</WorkspaceToolbarText> : <>
        <WorkspaceToolButton label="Page précédente" icon={<ChevronLeft aria-hidden />} disabled={!page.previous} onClick={() => page.previous?.()} />
        {page.choice ? <WorkspaceToolbarSelect label="Page lue" value={page.choice.value} options={page.choice.options}
          onValueChange={page.choice.choose}>{page.position}</WorkspaceToolbarSelect>
          : <WorkspaceToolbarText>{page.position}</WorkspaceToolbarText>}
        <WorkspaceToolButton label="Page suivante" icon={<ChevronRight aria-hidden />} disabled={!page.next} onClick={() => page.next?.()} />
      </>}
    </> : null}
    <WorkspaceToolbarSeparator />
    <WorkspaceToolButton label="Zoom arrière" icon={<Minus aria-hidden />} onClick={() => zoomBy(1 / 1.25)} />
    <WorkspaceToolButton label={`${zoom} · Rétablir le zoom à 100 %`} icon={<span className={styles.zoomValue}>{zoom}</span>} onClick={resetZoom} />
    <WorkspaceToolButton label="Zoom avant" icon={<Plus aria-hidden />} onClick={() => zoomBy(1.25)} />
    <WorkspaceToolButton label="Ajuster" icon={<Maximize2 aria-hidden />} onClick={fit} />
    <PlanAnnotationButton tool={WorkspaceToolButton} />
    {extra}
    {rendering ? <LoaderCircle aria-label="Rendu du plan" className={`${styles.rendering} animate-spin`} /> : null}
  </WorkspaceToolbar>;
}
