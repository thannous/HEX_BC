"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { useUiLanguage } from "@/components/i18n/ui-copy";
import { useAtelierLayout, type AtelierLayout, type AtelierPanelName } from "@/components/takeoff/atelier/atelier-layout";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { StateSign } from "@/components/ui/state-sign";
import {
  useWorkspacePanels, Workspace, WorkspaceFreeArea, WorkspaceNote, WorkspacePanel, WorkspaceStrip, type WorkspaceEndResize,
  type WorkspacePanelControl,
} from "@/components/workspace";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

import styles from "./targeted-review.module.css";

// The targeted review's frame: the strip with its one sending action, the notes over the plan, its panels' state, and
// the Workspace it lays itself out in when the plan's own frame (the vector reading's workshop) is not there.

/** The review's panels, named alike in both of its frames. */
export function useTargetedPanelTitles() {
  const { text: uiText } = useUiLanguage();
  return { posts: uiText("Lignes à revoir"), coverage: uiText("Couverture"), poste: uiText("Décision") };
}

/** The review's panels: the workshop's own (the lines in `posts`, the decision in `poste`), the coverage and, over a vector
 *  reading, the questions its strokes leave. */
export type TargetedPanelName = AtelierPanelName | "coverage" | "questions";
export type TargetedPanels = {
  layout: AtelierLayout;
  /** Whether each panel shows open now (a fold of the frame included). */
  open: Record<TargetedPanelName, boolean>;
  /** The member's or the screen's choice: it opens a panel the frame folded. */
  set: (panel: TargetedPanelName, open: boolean) => void;
  /** The control to give the panel's WorkspacePanel; `held`: a task holds it so. */
  control: (panel: TargetedPanelName, held?: boolean) => WorkspacePanelControl;
};

/** The lines and the decision side by side from 64rem; under it, the plan first, each panel a sheet on demand, one at a
 *  time (the frame's rule for its sheets). */
const PANEL_DEFAULTS: Record<AtelierLayout, Record<TargetedPanelName, boolean>> = {
  wide: { posts: true, poste: true, networks: false, settings: false, coverage: false, questions: false },
  columns: { posts: true, poste: true, networks: false, settings: false, coverage: false, questions: false },
  overlay: { posts: false, poste: false, networks: false, settings: false, coverage: false, questions: false },
};
const PANEL_NAMES = Object.keys(PANEL_DEFAULTS.wide) as TargetedPanelName[];

/**
 * The member's choices, panel by panel, over the defaults of the workspace's width. « Décision » is open by default only
 * while a line is chosen (`lineChosen`): with none (no line to review, or none yet), it is folded to its heading rather
 * than cover the plan for one sentence; a member's own press holds either way. An address that names a surface
 * (a link from the item, from the surfaces' report) comes for its deductions: the settings, where they live, open, on
 * arrival and each time a navigation names a surface again (`surfaceRequest`: the address as the router read it, which
 * an in-place write leaves as it was, so a link naming the same surface again is a new request). The screen opens them
 * itself when the surfaces' report locates a zone without a navigation. An address that asks for the questions
 * (`questionsAsked`) opens them on arrival.
 */
export function useTargetedPanels(root: RefObject<HTMLElement | null>, surfaceRequest: string | null, lineChosen: boolean, questionsAsked = false): TargetedPanels {
  const layout = useAtelierLayout(root, true);
  const defaults = { ...PANEL_DEFAULTS[layout], poste: PANEL_DEFAULTS[layout].poste && lineChosen };
  const panels = useWorkspacePanels(PANEL_NAMES, defaults, surfaceRequest ? { settings: true } : questionsAsked ? { questions: true } : {});
  const [namedSurface, setNamedSurface] = useState(surfaceRequest);
  if (surfaceRequest !== namedSurface) {
    setNamedSurface(surfaceRequest);
    if (surfaceRequest) panels.set("settings", true);
  }
  return { layout, open: panels.open as Record<TargetedPanelName, boolean>, set: panels.set, control: panels.control };
}

/**
 * The step forward for this job, the screen's one ink: a plan read against the affaire's list of items is sent item by
 * item (« Envoyer ce plan au devis », offered only to whom may send it); any other job goes to the estimate table,
 * in ink once nothing blocks it, quiet and disabled while something does (the send's note over the plan says what).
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

/**
 * The way to « Réseaux à nommer », beside the counts of the lines: what the plan leaves to name. Gone while they are open;
 * folded again, it takes back the focus their panel held.
 */
export function TargetedReviewQuestions({ count, open, onOpen }: Readonly<{ count: number | null; open: boolean; onOpen: () => void }>) {
  const button = useRef<HTMLButtonElement>(null), wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) {
      const focus = document.activeElement;
      if (!focus || focus === document.body || focus.closest('[data-workspace-panel="questions"]')) button.current?.focus({ preventScroll: true });
    }
    wasOpen.current = open;
  }, [open]);
  if (open) return null;
  const words = count === null ? "Réseaux à nommer" : plural(count, "réseau à nommer", "réseaux à nommer");
  return (
    <Button ref={button} variant="outline" size="sm" aria-label={words} onClick={onOpen}
      className={cn("shrink-0 pointer-coarse:h-11", count ? "border-warning-border bg-warning-subtle text-warning hover:border-warning hover:bg-warning-subtle hover:text-warning" : null)}>
      <span>{count === null ? words : <>{count} <span className="max-lg:hidden">{count > 1 ? "réseaux" : "réseau"} </span>à nommer</>}</span>
    </Button>
  );
}

/** The top end: back to the métrés, the screen's name and job, its counts, the complete review and the sending. */
export function TargetedReviewStrip({ job, counts, pendingRetention, reviewHref, metresHref, questions, send }: Readonly<{
  job: { name: string; version: number | null; level: string | null } | null;
  counts: { rejected: number; uncertain: number } | null;
  pendingRetention: boolean;
  reviewHref: string;
  metresHref: string;
  /** TargetedReviewQuestions, on a plan that leaves some. */
  questions?: ReactNode;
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
      {/* Under 48rem the lines' panel counts the lines and the send's note what blocks; the post to retain stays named. */}
      {counts ? (
        <span className={styles.counts}>
          <Badge size="sm" variant={counts.rejected > 0 ? "danger" : "neutral"} className={counts.rejected > 0 ? undefined : "max-lg:hidden"}>{plural(counts.rejected, "rejetée")}</Badge>
          <Badge size="sm" variant={counts.uncertain > 0 ? "warning" : "neutral"}>{plural(counts.uncertain, "incertaine")}</Badge>
        </span>
      ) : null}
      {questions}
      {pendingRetention ? <Badge size="sm" variant="warning" className="shrink-0">1 poste à retenir</Badge> : null}
      {/* A phone reaches the complete review from the send's note when a blocker names it. */}
      <Link href={reviewHref} className={buttonVariants({ variant: "ghost", size: "sm", className: "shrink-0 max-sm:hidden" })}>Revue complète</Link>
      {send}
    </WorkspaceStrip>
  );
}

/** A thing « Couverture » holds that the member should see: its sentence, and where it lies in the panel. */
export type TargetedCoveragePoint = { key: string; sentence: string; target: string };

/** The count of the coverage's points, for its panel's heading: the sign of a thing to see, and their number. */
export function targetedCoverageCount(points: readonly TargetedCoveragePoint[]): ReactNode {
  return points.length > 0 ? <span className="inline-flex items-center gap-1"><StateSign kind="proposed" />{points.length} à voir</span> : undefined;
}

/**
 * The coverage's one warning over the plan: its point's own sentence, or how many there are, and « Voir la couverture »
 * (the panel opens, its heading takes the focus, the point named scrolls into view). Mounted before its first message,
 * so a point that arrives later is announced; empty, it takes no room (targeted-review.module.css).
 */
export function TargetedReviewCoverageNote({ points, onShow }: Readonly<{
  points: readonly TargetedCoveragePoint[]; onShow: (target: string) => void;
}>) {
  const [first] = points;
  return (
    <WorkspaceNote tone="warning" className={styles.quiet}>
      {first ? <>
        <span className="min-w-0">{points.length > 1 ? `${points.length} points de couverture à voir.` : first.sentence}</span>
        <Button size="xs" variant="ghost" className="shrink-0" onClick={() => onShow(first.target)}>Voir la couverture</Button>
      </> : null}
    </WorkspaceNote>
  );
}

/** The plan's place when no vector reading lies there: one muted sentence in what the panels leave free. */
function TargetedReviewCanvasMessage({ children }: Readonly<{ children: ReactNode }>) {
  return <WorkspaceFreeArea className={styles.canvasMessage}><p className="m-0">{children}</p></WorkspaceFreeArea>;
}

/**
 * The review's own frame, for a level without vector reading (and while the reading's frame loads): the lines and the
 * coverage at the left, the decision at the right (as wide as the member keeps it), the canvas left to a sentence.
 */
export function TargetedReviewWorkspace({ panels, strip, notice, lines, linesCount, coverage, coverageCount, decision, canvas, endResize }: Readonly<{
  panels: TargetedPanels; strip: ReactNode; notice: ReactNode; lines: ReactNode; linesCount: number | null; coverage: ReactNode;
  coverageCount: ReactNode; decision: ReactNode; canvas: ReactNode; endResize: WorkspaceEndResize;
}>) {
  const titles = useTargetedPanelTitles();
  const panel = (name: keyof typeof titles) => ({
    panelKey: name, title: titles[name], control: panels.control(name),
  });
  return (
    <Workspace canvasLabel="Plan" topEnd={strip} notice={notice} canvas={<TargetedReviewCanvasMessage>{canvas}</TargetedReviewCanvasMessage>}
      endResize={endResize} planOnly={false}
      start={<>
        <WorkspacePanel count={linesCount ?? undefined} {...panel("posts")}>{lines}</WorkspacePanel>
        <WorkspacePanel closeOnEscape count={coverageCount} {...panel("coverage")}>{coverage}</WorkspacePanel>
      </>}
      end={<WorkspacePanel landmark="complementary" {...panel("poste")}>{decision}</WorkspacePanel>} />
  );
}
