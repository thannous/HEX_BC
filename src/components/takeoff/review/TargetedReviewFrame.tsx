"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useCallback, useState, type ReactNode, type RefObject } from "react";

import { useAtelierLayout, type AtelierLayout, type AtelierPanelName } from "@/components/takeoff/atelier/atelier-layout";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Workspace, WorkspaceFreeArea, WorkspaceNote, WorkspacePanel, WorkspaceStrip } from "@/components/workspace";
import { plural } from "@/lib/text/plural";

import styles from "./targeted-review.module.css";

// The targeted review's frame: the strip with its one sending action, the notes over the plan, its panels' state, and
// the Workspace it lays itself out in when the plan's own frame (the vector reading's workshop) is not there.

/** The review's panels: the workshop's own (the lines in `posts`, the decision in `poste`) and the coverage. */
export type TargetedPanelName = AtelierPanelName | "coverage";
export type TargetedPanels = {
  layout: AtelierLayout;
  open: Record<TargetedPanelName, boolean>;
  set: (panel: TargetedPanelName, open: boolean) => void;
};

/** The lines and the decision side by side from 64rem; under it, the lines alone over the plan, the decision on demand. */
const PANEL_DEFAULTS: Record<AtelierLayout, Record<TargetedPanelName, boolean>> = {
  wide: { posts: true, poste: true, networks: false, settings: false, coverage: false },
  columns: { posts: true, poste: true, networks: false, settings: false, coverage: false },
  overlay: { posts: true, poste: false, networks: false, settings: false, coverage: false },
};
const PANEL_NAMES = Object.keys(PANEL_DEFAULTS.wide) as TargetedPanelName[];

/**
 * The member's choices, panel by panel, over the defaults of the workspace's width. An address that names a surface
 * (a link from the item, from the surfaces' report) comes for its deductions: the settings, where they live, open, on
 * arrival and each time the address names another surface.
 */
export function useTargetedPanels(root: RefObject<HTMLElement | null>, surfaceId: string | null): TargetedPanels {
  const layout = useAtelierLayout(root, true);
  const [choices, setChoices] = useState<Partial<Record<TargetedPanelName, boolean>>>(() => surfaceId ? { settings: true } : {});
  const [namedSurface, setNamedSurface] = useState(surfaceId);
  if (surfaceId !== namedSurface) {
    setNamedSurface(surfaceId);
    if (surfaceId) setChoices((current) => ({ ...current, settings: true }));
  }
  const set = useCallback((panel: TargetedPanelName, open: boolean) => {
    setChoices((current) => current[panel] === open ? current : { ...current, [panel]: open });
  }, []);
  const open = Object.fromEntries(PANEL_NAMES.map((name) => [name, choices[name] ?? PANEL_DEFAULTS[layout][name]])) as
    Record<TargetedPanelName, boolean>;
  return { layout, open, set };
}

/**
 * The step forward for this job, the screen's one ink: a plan read against the affaire's list of items is sent item by
 * item (« Envoyer ce plan au devis », offered only to whom may send it); any other job goes to the estimate table,
 * in ink once nothing blocks it, quiet and disabled while something does (the status under the lines says what).
 */
export function TargetedReviewSend({ itemList, canSendItems, blocked, statusId, onSendItems, onSendTable }: Readonly<{
  itemList: boolean; canSendItems: boolean; blocked: boolean; statusId: string; onSendItems: () => void; onSendTable: () => void;
}>) {
  if (itemList) return canSendItems ? <Button size="sm" className="shrink-0" onClick={onSendItems}>Envoyer ce plan au devis</Button> : null;
  return (
    <Button size="sm" className="shrink-0" variant={blocked ? "outline" : "primary"} disabled={blocked} aria-describedby={statusId}
      onClick={onSendTable}>Envoyer au tableau de chiffrage</Button>
  );
}

/** The top end: back to the métrés, the screen's name and job, its counts, the complete review and the sending. */
export function TargetedReviewStrip({ job, counts, pendingRetention, reviewHref, metresHref, send }: Readonly<{
  job: { name: string; version: number | null; level: string | null } | null;
  counts: { rejected: number; uncertain: number } | null;
  pendingRetention: boolean;
  reviewHref: string;
  metresHref: string;
  send: ReactNode;
}>) {
  const meta = job ? `${job.name}${job.version ? ` · V${job.version}` : ""}${job.level ? ` · niveau ${job.level}` : ""}` : null;
  return (
    <WorkspaceStrip label={<>
      <h1><span className="font-semibold text-foreground">Revue ciblée</span></h1>
      {meta ? <span title={meta} className="max-sm:hidden"> · {meta}</span> : null}
    </>}>
      <Link href={metresHref} className={buttonVariants({ variant: "ghost", size: "sm", className: "order-first shrink-0" })}>
        <ArrowLeft aria-hidden="true" className="size-4" /><span className="max-xl:sr-only">Métrés</span>
      </Link>
      {counts ? (
        <span className={styles.counts}>
          <Badge size="sm" variant={counts.rejected > 0 ? "danger" : "neutral"}>{plural(counts.rejected, "rejetée")}</Badge>
          <Badge size="sm" variant={counts.uncertain > 0 ? "warning" : "neutral"}>{plural(counts.uncertain, "incertaine")}</Badge>
          {pendingRetention ? <Badge size="sm" variant="warning">1 poste à retenir</Badge> : null}
        </span>
      ) : null}
      <Link href={reviewHref} className={buttonVariants({ variant: "ghost", size: "sm", className: "shrink-0 max-sm:hidden" })}>Revue complète</Link>
      {send}
    </WorkspaceStrip>
  );
}

/** A warning about the job told in one line, its detail in « Couverture »: « Voir » opens it. */
export function TargetedReviewWarning({ children, onShow }: Readonly<{ children: ReactNode; onShow: () => void }>) {
  return (
    <WorkspaceNote tone="warning">
      <span className="min-w-0">{children}</span>
      <Button size="xs" variant="ghost" className="shrink-0" onClick={onShow}>Voir</Button>
    </WorkspaceNote>
  );
}

/** The plan's place when no vector reading lies there: one muted sentence in what the panels leave free. */
export function TargetedReviewCanvasMessage({ children }: Readonly<{ children: ReactNode }>) {
  return <WorkspaceFreeArea className={styles.canvasMessage}><p className="m-0">{children}</p></WorkspaceFreeArea>;
}

/**
 * The review's own frame, for a level without vector reading (and while the reading's frame loads): the lines and the
 * coverage at the left, the decision at the right, the canvas left to a sentence.
 */
export function TargetedReviewWorkspace({ panels, strip, notice, lines, linesCount, coverage, decision, canvas }: Readonly<{
  panels: TargetedPanels; strip: ReactNode; notice: ReactNode; lines: ReactNode; linesCount: number | null; coverage: ReactNode;
  decision: ReactNode; canvas: ReactNode;
}>) {
  const panel = (name: TargetedPanelName) => ({
    collapsed: !panels.open[name],
    onCollapsedChange: (collapsed: boolean) => panels.set(name, !collapsed),
  });
  return (
    <Workspace canvasLabel="Plan" topEnd={strip} notice={notice} canvas={<TargetedReviewCanvasMessage>{canvas}</TargetedReviewCanvasMessage>}
      start={<>
        <WorkspacePanel title="Lignes à revoir" count={linesCount ?? undefined} {...panel("posts")}>{lines}</WorkspacePanel>
        <WorkspacePanel title="Couverture" {...panel("coverage")}>{coverage}</WorkspacePanel>
      </>}
      end={<WorkspacePanel title="Décision" landmark="complementary" {...panel("poste")}>{decision}</WorkspacePanel>} />
  );
}

/** The coverage inside the lines' panel, where the reading's frame lays out no panel of the review's own. */
export function TargetedReviewCoverageDisclosure({ open, onOpenChange, children }: Readonly<{
  open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode;
}>) {
  return (
    <details className={styles.coverageDisclosure} open={open} onToggle={(event) => {
      if (event.currentTarget.open !== open) onOpenChange(event.currentTarget.open);
    }}>
      <summary className={styles.coverageSummary}>Couverture</summary>
      <div className="pt-2">{children}</div>
    </details>
  );
}
