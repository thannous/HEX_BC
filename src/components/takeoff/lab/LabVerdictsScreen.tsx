"use client";

import { useCallback, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Check, RefreshCw, SkipForward, Undo2, X } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign } from "@/components/ui/state-sign";
import {
  bareKeyMayDecide, useWorkspaceNarrow, useWorkspacePanels, Workspace, WorkspaceNote, WorkspacePanel, WorkspaceStrip, WorkspaceToolAction,
  workspaceContent,
} from "@/components/workspace";
import { useTakeoffLab } from "@/components/takeoff/lab/TakeoffLabShell";
import { LabScreens, LabShellNote, LabStateStrip } from "@/components/takeoff/lab/LabTop";
import { AnswerBars } from "@/components/takeoff/lab/LabResultColumn";
import { LabPdfCanvas } from "@/components/takeoff/lab/LabPdfCanvas";
import { LabPdfToolbar, useLabPdfView, type LabPdfView } from "@/components/takeoff/lab/LabPdfToolbar";
import { errorMessage, labApi } from "@/components/takeoff/lab/lab-api";
import { configLabel, promptVersionLabel, type LabCampaignElement, type LabVerdict } from "@/lib/takeoff/lab/contracts";
import { plural } from "@/lib/text/plural";
import { pagePosition, usePageStatus } from "@/components/shell/page-status";

type StateFilter = "todo" | "all" | "good" | "bad";

/** What the line beside the decisions says until one is recorded: their keys, which the bar's hints hide on a phone. */
const KEYS_HELP = "B : pas bon · S : passer · G : bon · Échap : annuler le dernier verdict";

/** « 78 / 156 évalués · 17 bons · 61 pas bons · 77 à parcourir »: évalués = bons + pas bons; « Passer » only leaves « à parcourir ». */
/** The one panel this screen shows: the model's answer to judge. */
const ANSWER_PANEL = ["answer"] as const;

export function progressText(input: { total: number; good: number; bad: number; skipped: number }) {
  const judged = input.good + input.bad;
  const toBrowse = Math.max(0, input.total - judged - input.skipped);
  return `${judged} / ${input.total} évalués · ${plural(input.good, "bon", "bons")} · ${plural(input.bad, "pas bon", "pas bons")} · ${toBrowse} à parcourir`;
}

/** A filter of the verdict strip: its label inline before the select. */
function Filter({ id, label, children }: Readonly<{ id: string; label: string; children: React.ReactNode }>) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <label htmlFor={id} className="shrink-0 pl-2 text-xs text-muted-foreground">{label}</label>
      {children}
    </span>
  );
}

/**
 * The verdict bar along the bottom: the four decisions, then the plan's tools while an element is shown, and right
 * above it the line that says what was just recorded. On a narrow workspace the plan's tools fold behind « Outils du
 * plan ». One toolbar in every case: a decision that has the focus keeps it when the last element goes or the width
 * crosses 64rem.
 */
function VerdictToolbar({ actions, status, plan }: Readonly<{
  actions: React.ReactNode;
  status: React.ReactNode;
  plan: { view: LabPdfView; url: string | null; page: number } | null;
}>) {
  const narrow = useWorkspaceNarrow();
  return (
    <LabPdfToolbar label="Verdict" view={plan?.view ?? NO_PLAN} url={plan?.url ?? null} page={plan?.page ?? 1}
      plan={plan !== null} fold={narrow} status={status}>
      {actions}
    </LabPdfToolbar>
  );
}

const NO_PLAN: LabPdfView = { zoom: null, fit: 1, pages: 0, setZoom: () => {}, zoomBy: () => {}, setFit: () => {}, setPages: () => {} };

export function LabVerdictsScreen() {
  const fieldId = useId();
  const { state, refresh } = useTakeoffLab();
  const [campaign, setCampaign] = useState(state.latest_campaign ?? state.campaigns[0] ?? "");
  const [taskFilter, setTaskFilter] = useState("");
  const [configFilter, setConfigFilter] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("todo");
  const [elements, setElements] = useState<LabCampaignElement[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<Set<string>>(() => new Set());
  const [currentId, setCurrentId] = useState<string | null>(null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const pdfView = useLabPdfView();
  /** The campaign last asked for: a slower answer for another one is dropped. */
  const requested = useRef("");
  /**
   * The campaign whose elements are on screen. While another one loads, the previous elements are
   * cleared and every verdict action waits: a verdict would otherwise pair the new campaign with
   * an element of the old one, and « Annuler » would undo in a campaign not yet displayed.
   */
  const shown = useRef<string | null>(null);
  const [loadedCampaign, setLoadedCampaign] = useState<string | null>(null);

  const load = useCallback(async (name: string) => {
    requested.current = name;
    if (!name) return;
    if (shown.current !== name) {
      shown.current = null;
      setLoadedCampaign(null);
      setElements([]);
    }
    setLoading(true);
    setError(null);
    try {
      const campaignElements = (await labApi.campaign(name)).elements;
      if (requested.current === name) {
        setElements(campaignElements);
        shown.current = name;
        setLoadedCampaign(name);
      }
    } catch (cause) {
      if (requested.current !== name) return;
      setError(errorMessage(cause));
      setElements([]);
      shown.current = null;
      setLoadedCampaign(null);
    } finally {
      if (requested.current === name) setLoading(false);
    }
  }, []);
  const ready = loadedCampaign !== null && loadedCampaign === campaign;
  useEffect(() => { void load(campaign); }, [campaign, load]);

  const configKey = (element: LabCampaignElement) => configLabel(element);
  const filtered = useMemo(() => elements.filter((element) => (!taskFilter || element.task.id === taskFilter)
    && (!configFilter || configKey(element) === configFilter)), [elements, taskFilter, configFilter]);
  const queue = useMemo(() => filtered.filter((element) => stateFilter === "todo" ? element.verdict === null && !skipped.has(element.id)
    : stateFilter === "good" ? element.verdict === "good" : stateFilter === "bad" ? element.verdict === "bad" : true), [filtered, stateFilter, skipped]);
  const current = queue.find((element) => element.id === currentId) ?? queue[0] ?? null;
  // The member folds the answer for this element only (the next one to judge opens with its answer on screen); a fold
  // of the frame stays the frame's from element to element.
  const answerPanel = useWorkspacePanels(ANSWER_PANEL, { answer: true });
  const [answerFor, setAnswerFor] = useState(current?.id ?? null);
  if ((current?.id ?? null) !== answerFor) {
    setAnswerFor(current?.id ?? null);
    answerPanel.forget("answer");
  }
  const counts = useMemo(() => ({
    total: filtered.length,
    good: filtered.filter((element) => element.verdict === "good").length,
    bad: filtered.filter((element) => element.verdict === "bad").length,
    skipped: filtered.filter((element) => element.verdict === null && skipped.has(element.id)).length,
  }), [filtered, skipped]);
  const tasks = useMemo(() => [...new Map(elements.map((element) => [element.task.id, element.task.label])).entries()], [elements]);
  const configs = useMemo(() => [...new Set(elements.map(configKey))], [elements]);

  const next = useCallback((from: LabCampaignElement) => {
    const index = queue.findIndex((element) => element.id === from.id);
    return queue[index + 1] ?? null;
  }, [queue]);

  const judge = useCallback(async (verdict: LabVerdict) => {
    if (!ready || !current || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await labApi.judge(campaign, current.id, verdict);
      const following = stateFilter === "todo" ? null : next(current)?.id ?? null;
      setElements((list) => list.map((element) => element.id === current.id ? { ...element, verdict, verdict_at: new Date().toISOString() } : element));
      setSkipped((set) => { const copy = new Set(set); copy.delete(current.id); return copy; });
      setCurrentId(following);
      setNotice(`${verdict === "good" ? "Bon" : "Pas bon"} : verdict enregistré.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, [campaign, current, next, ready, stateFilter]);

  const skip = useCallback(() => {
    if (!ready || !current || saving.current) return;
    const following = next(current)?.id ?? null;
    setSkipped((set) => new Set(set).add(current.id));
    setCurrentId(following);
    setNotice("Passé : reste non évalué.");
  }, [current, next, ready]);

  const undo = useCallback(async () => {
    if (!ready || !campaign || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const undone = await labApi.undo(campaign);
      setElements((list) => list.map((element) => element.id === undone.element_id ? { ...element, verdict: null, verdict_at: null } : element));
      setSkipped((set) => { const copy = new Set(set); copy.delete(undone.element_id); return copy; });
      setStateFilter((value) => (value === "good" || value === "bad" ? "todo" : value));
      setCurrentId(undone.element_id);
      setNotice("Dernier verdict annulé.");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }, [campaign, ready]);

  // An Effect Event runs the handlers of the last committed render: React updates it during the commit,
  // before any later event. A listener re-registered by a passive effect would keep the previous render's
  // handlers until that effect runs, after the paint, and a key pressed meanwhile would be dropped (campaign
  // still « loading ») or judge the element just judged instead of the one on screen. Like the buttons, the
  // shortcuts wait while busy: a verdict's answer releases `saving` before React renders the next element.
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    // From the work only: never from the lab's navigation or its state strip, a field, a dialog or the menu drawer
    // (bareKeyMayDecide), and Escape never while it may be closing a tooltip.
    if (busy || event.repeat || !bareKeyMayDecide(event, root.current)) return;
    const key = event.key.toLowerCase();
    if (key === "g") { event.preventDefault(); void judge("good"); }
    else if (key === "b") { event.preventDefault(); void judge("bad"); }
    else if (key === "s") { event.preventDefault(); skip(); }
    else if (event.key === "Escape") { event.preventDefault(); void undo(); }
  });
  // Removed in the commit that closes the screen: a passive cleanup runs a task later, and a key pressed
  // meanwhile, once the screen was gone, still sent a verdict or undid the campaign's last one.
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onShortcut(event);
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const shownPage = current ? (current.crop ? current.crop.page : Math.min(Math.max(1, current.source_page ?? 1), current.document.pages)) : 1;
  const url = current ? labApi.documentUrl(current.document.id, current.document.sha256) : null;
  // The judged element's document and page, for the shell's status bar.
  usePageStatus(current ? { sheet: current.document.id, page: pagePosition(shownPage, current.document.pages) } : null);
  const toBrowse = Math.max(0, counts.total - counts.good - counts.bad - counts.skipped);
  const empty = loading ? "Chargement de la campagne…" : !campaign ? "Aucune campagne : lancez un essai."
    : stateFilter === "todo" ? "Rien à parcourir dans cette sélection." : "Aucun élément dans cette sélection.";

  const actions = (
    <>
      <WorkspaceToolAction icon={<Undo2 aria-hidden="true" />} shortcut="Échap" onClick={() => void undo()}
        disabled={busy || !ready || !campaign || !state.configured}>Annuler</WorkspaceToolAction>
      <WorkspaceToolAction icon={<X aria-hidden="true" />} shortcut="B" onClick={() => void judge("bad")}
        disabled={busy || !ready || !current || !state.configured}>Pas bon</WorkspaceToolAction>
      <WorkspaceToolAction icon={<SkipForward aria-hidden="true" />} shortcut="S" onClick={skip}
        disabled={busy || !ready || !current}>Passer</WorkspaceToolAction>
      <WorkspaceToolAction icon={<Check aria-hidden="true" />} shortcut="G" primary onClick={() => void judge("good")}
        disabled={busy || !ready || !current || !state.configured}>Bon</WorkspaceToolAction>
    </>
  );

  return (
    // The shortcuts answer only inside the screen: its root holds every pane of the Workspace.
    <div ref={root} className="h-full min-h-0">
      <Workspace
        canvasLabel="Zone jugée"
        // No result to judge, the canvas is only a sentence: no « Plan seul » over it.
        planOnly={current !== null}
        canvas={current ? (
          <LabPdfCanvas url={url} page={shownPage} view={pdfView} region={current.crop?.box ?? null} />
        ) : (
          <div className="flex size-full items-center justify-center p-4">
            <WorkspaceNote>{empty}</WorkspaceNote>
          </div>
        )}
        top={<LabScreens />}
        topEnd={<LabStateStrip />}
        notice={(
          <>
            <LabShellNote />
            <WorkspaceStrip label={<h2>Un résultat. Votre verdict.</h2>} className="flex-wrap">
              <p role="status" className="typo-data m-0 px-2 text-foreground">{progressText(counts)}</p>
              <StackedBar className="w-32" label="Avancement des verdicts" segments={[
                { value: counts.good, tone: "ink", label: "Bons" },
                { value: counts.bad, tone: "danger", label: "Pas bons" },
                { value: toBrowse + counts.skipped, tone: "soft", label: "À parcourir" },
              ]} />
              <Button size="sm" variant="ghost" leftIcon={<RefreshCw />} onClick={() => { void refresh(); void load(campaign); }}>Actualiser</Button>
            </WorkspaceStrip>
            <WorkspaceStrip className="flex-wrap">
              <Filter id={`${fieldId}-campaign`} label="Campagne">
                <NativeSelect id={`${fieldId}-campaign`} size="sm" className="typo-data w-48" value={campaign}
                  onChange={(event) => { setCampaign(event.target.value); setSkipped(new Set()); setCurrentId(null); }}>
                  {state.campaigns.length === 0 ? <option value="">Aucune campagne</option> : null}
                  {state.campaigns.map((name) => <option key={name} value={name}>{name}</option>)}
                </NativeSelect>
              </Filter>
              <Filter id={`${fieldId}-task`} label="Tâche">
                <NativeSelect id={`${fieldId}-task`} size="sm" className="w-40 text-xs" value={taskFilter}
                  onChange={(event) => { setTaskFilter(event.target.value); setCurrentId(null); }}>
                  <option value="">Toutes les tâches</option>
                  {tasks.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </NativeSelect>
              </Filter>
              <Filter id={`${fieldId}-config`} label="Configuration">
                <NativeSelect id={`${fieldId}-config`} size="sm" className="w-48 text-xs" value={configFilter}
                  onChange={(event) => { setConfigFilter(event.target.value); setCurrentId(null); }}>
                  <option value="">Toutes les configurations</option>
                  {configs.map((label) => <option key={label} value={label}>{label}</option>)}
                </NativeSelect>
              </Filter>
              <Filter id={`${fieldId}-state`} label="État">
                <NativeSelect id={`${fieldId}-state`} size="sm" className="w-32 text-xs" value={stateFilter}
                  onChange={(event) => { setStateFilter(event.target.value as StateFilter); setCurrentId(null); }}>
                  <option value="todo">À évaluer</option>
                  <option value="all">Tous</option>
                  <option value="good">Bons</option>
                  <option value="bad">Pas bons</option>
                </NativeSelect>
              </Filter>
            </WorkspaceStrip>
            {error ? <WorkspaceNote tone="danger" role="alert">{error}</WorkspaceNote> : null}
          </>
        )}
        end={current ? (
          // Open whenever there is something to judge, at every width: the member may fold it for this element only.
          <WorkspacePanel title="Réponse du modèle" bodyClassName={workspaceContent.flush} control={answerPanel.control("answer")}>
            <article aria-label="Élément à juger" className="flex min-w-0 flex-col">
              <header className="flex flex-col gap-1 border-b border-border-subtle px-4 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="typo-meta min-w-0 flex-1 truncate">{current.task.label}</span>
                  <Badge variant={current.verdict === "good" ? "success" : current.verdict === "bad" ? "danger" : "neutral"}>
                    <StateSign kind={current.verdict === "good" ? "validated" : current.verdict === "bad" ? "blocking" : "manual"} />
                    {current.verdict === "good" ? "Bon" : current.verdict === "bad" ? "Pas bon" : "À évaluer"}
                  </Badge>
                </div>
                <p className="typo-data m-0 truncate text-foreground" title={`${current.document.id} · ${current.label}`}>{current.document.id} · {current.label}</p>
                <p className="typo-data m-0 truncate text-muted-foreground">
                  {current.config_id} · {configLabel(current)} · {promptVersionLabel(current.prompt_version)}
                </p>
                <p className="m-0 text-xs text-muted-foreground">
                  Source : {current.crop?.box ? "zone recadrée" : `page ${shownPage}`}
                  {current.source_page ? ` · source_page ${current.source_page}` : ""}
                </p>
              </header>
              <div className="flex flex-col gap-4 p-4">
                {current.schema_error || current.config_message ? (
                  <Alert variant={current.schema_error ? "danger" : "warning"} className="px-4 py-2 text-xs">{current.config_message ?? current.detail}</Alert>
                ) : null}
                <p className="m-0 text-sm text-foreground">{current.label}{current.detail && !current.schema_error ? ` · ${current.detail}` : ""}</p>
                {current.answer ? <AnswerBars answer={current.answer} /> : null}
                {current.evidence ? (
                  <p className="m-0 text-xs"><span className="text-muted-foreground">Preuve : </span>« {current.evidence} »</p>
                ) : null}
                <div className="flex flex-col gap-1">
                  <h3 className="typo-meta m-0">JSON brut</h3>
                  <pre className="m-0 overflow-auto rounded-control bg-muted p-2 font-mono text-micro leading-relaxed whitespace-pre-wrap break-words text-foreground">
                    {typeof current.json === "string" ? current.json : JSON.stringify(current.json, null, 2)}
                  </pre>
                </div>
              </div>
            </article>
          </WorkspacePanel>
        ) : undefined}
        bottom={(
          <VerdictToolbar actions={actions} plan={current ? { view: pdfView, url, page: shownPage } : null}
            status={<WorkspaceNote>{notice ?? KEYS_HELP}</WorkspaceNote>} />
        )}
      />
    </div>
  );
}
