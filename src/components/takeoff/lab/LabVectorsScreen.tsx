"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ClipboardCopy, Eye, EyeOff, Sparkles, Tags } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { Spinner } from "@/components/ui/spinner";
import { StateSign } from "@/components/ui/state-sign";
import { useWorkspacePanels, Workspace, WorkspaceNote, WorkspacePanel, WorkspaceStrip, workspaceContent } from "@/components/workspace";
import { LabFlowPoints } from "./LabFlowPoints";
import { LabSideHints } from "./LabSideHints";
import { scaleWarning, useLabAxisTool } from "./useLabAxisTool";
import { useTakeoffLab } from "@/components/takeoff/lab/TakeoffLabShell";
import { LabScreens, LabShellNote, LabStateStrip } from "@/components/takeoff/lab/LabTop";
import { LabField, LabHistoryPanel, LabStep } from "@/components/takeoff/lab/LabPanelParts";
import { ConfigStatusBadge, LabResultColumn } from "@/components/takeoff/lab/LabResultColumn";
import { LabPdfCanvas } from "@/components/takeoff/lab/LabPdfCanvas";
import { LabPdfToolbar, useLabPdfView } from "@/components/takeoff/lab/LabPdfToolbar";
import { errorMessage, formatInteger, formatLatency, formatPercent, formatRatio, labApi } from "@/components/takeoff/lab/lab-api";
import {
  defaultCampaignName, LAB_CAMPAIGN_ERROR, LAB_NAME_PATTERN, LAB_VECTOR_TASK_ID, promptVersionLabel,
  type LabRun, type LabRunSummary, type LabVectorClassSource, type LabVectorGroup, type LabVectorPage,
} from "@/lib/takeoff/lab/contracts";
import { CLASS_SOURCE_LABELS } from "@/lib/takeoff/vectors/classify";
import { cn } from "@/lib/utils";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";
import { pagePosition, usePageStatus } from "@/components/shell/page-status";

// Vectors page of the takeoff lab (TI-662), on the lab's Workspace: the page fills the canvas with the visible groups
// of traces drawn over it; the start panel holds the document and its layers and colours (one row per group: shown
// or not, class, confidence and source, keyword guess, length and segments; Alt-click on a box shows that group
// alone) with « Classer avec Decisions » at its foot; the end panel the Decisions run (latency, tokens,
// probabilities, raw JSON), the history under it. The page's facts (scale, detection, groups shown, measured
// lengths) float at the top of the canvas. The checked groups are the selection « Copier la sélection » gives as
// the dataset's truth/groups JSON: the lab never writes the dataset. An essai that answers after the document or
// page changed is not applied to the new selection: a notice points to its document's history. A run « Afficher »
// loads from that history is shown only if the selection did not change meanwhile. The reading shown is only ever
// the asked document, page and run's: while it is read, or when it fails, nothing of another reading is shown or
// acted on.

const RESULTS_MIN = 320;
const PALETTE = ["var(--color-chart-1)", "var(--color-chart-2)", "var(--color-chart-3)", "var(--color-chart-4)", "var(--color-chart-5)"];
const SCALE_LABELS: Record<LabVectorPage["scale"]["status"], string> = {
  verified: "vérifiée par une cote", format: "format conforme", calibrated: "calibrée", unverified: "non vérifiée", zoned: "par zone",
};
const SOURCE_LABELS: Record<LabVectorClassSource, string> = CLASS_SOURCE_LABELS;

function classText(group: Pick<LabVectorGroup, "class" | "confidence" | "candidates" | "proposal">) {
  if (group.class === null) return group.candidates.length > 0 ? `${group.candidates.join(" ou ")} ?` : group.proposal ? `à revoir · ${group.proposal}` : "à revoir";
  return group.confidence === null ? group.class : `${group.class} ${formatPercent(group.confidence)}`;
}

function lengthText(metres: number | null) {
  return metres === null ? "— m" : `${formatRatio(metres)} m`;
}

/** One SVG path per group: its segments as move / line pairs, in page points. */
function pathOf(geometry: readonly number[]) {
  let path = "";
  for (let index = 0; index + 3 < geometry.length; index += 4) {
    path += `M${geometry[index]} ${geometry[index + 1]}L${geometry[index + 2]} ${geometry[index + 3]}`;
  }
  return path;
}

/** The one panel this screen opens itself: its results. */
const RESULTS_PANEL = ["results"] as const;

export function LabVectorsScreen({ webMcp = false }: { webMcp?: boolean }) {
  const { state, refresh } = useTakeoffLab();
  const task = state.tasks.find((entry) => entry.id === LAB_VECTOR_TASK_ID) ?? null;
  const [documentId, setDocumentId] = useState(state.documents[0]?.id ?? "");
  const document = state.documents.find((entry) => entry.id === documentId) ?? null;
  const [page, setPage] = useState(1);
  const [campaign, setCampaign] = useState(() => (documentId ? defaultCampaignName(documentId, new Date()) : ""));
  const [campaignEdited, setCampaignEdited] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [run, setRun] = useState<LabRun | null>(null);
  // The classement's fold, once the member or a result decided it: a classement just finished or shown opens it.
  // The results' panel: no choice at first (its default), the member's choice and the frame's fold apart.
  const results = useWorkspacePanels(RESULTS_PANEL);
  // The last reading answered, with the (document, page, run) it answers.
  const [answered, setAnswered] = useState<{ key: string; reading: LabVectorPage | null; error: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const readingKey = JSON.stringify([documentId, page, runId, attempt]);
  const current = answered?.key === readingKey ? answered : null;
  const reading = current?.reading ?? null;
  const readingError = current?.error ?? null;
  useLabAxisTool(webMcp, reading, !!readingError);
  const loading = documentId !== "" && current === null;
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [launchNotice, setLaunchNotice] = useState<string | null>(null);
  // A copy is of one reading: its notice and JSON go with it.
  const [copied, setCopied] = useState<{ of: LabVectorPage; status: "copied" | "refused"; json: string; count: number } | null>(null);
  const copy = copied && copied.of === reading ? copied : null;
  const [history, setHistory] = useState<LabRunSummary[]>([]);
  const [resultsWidth, setResultsWidth] = useState(420);
  const pdfView = useLabPdfView();
  const fieldId = useId();
  // The selection now, read when an essai or a history run answers: one asked before a document or page change stays with its own page.
  const selection = useRef({ documentId, page });
  useEffect(() => { selection.current = { documentId, page }; }, [documentId, page]);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!documentId) return;
    // An answer for a selection left meanwhile is dropped.
    let active = true;
    void labApi.vectors(documentId, page, runId).then((next) => {
      if (active) setAnswered({ key: readingKey, reading: next, error: null });
    }, (error: unknown) => {
      if (active) setAnswered({ key: readingKey, reading: null, error: errorMessage(error) });
    });
    return () => { active = false; };
  }, [documentId, page, runId, readingKey]);

  const loadHistory = useCallback(async () => {
    if (!state.configured) return;
    try {
      setHistory((await labApi.runs()).filter((entry) => entry.task.id === LAB_VECTOR_TASK_ID));
    } catch {
      setHistory([]);
    }
  }, [state.configured]);
  useEffect(() => { void loadHistory(); }, [loadHistory]);
  const documentHistory = history.filter((entry) => entry.document.id === documentId);

  function resetPage() {
    setRunId(null);
    setRun(null);
    setHidden(new Set());
  }

  function chooseDocument(id: string) {
    setDocumentId(id);
    setPage(1);
    resetPage();
    if (!campaignEdited) setCampaign(defaultCampaignName(id, new Date()));
  }

  function choosePage(next: number) {
    setPage(next);
    resetPage();
  }

  async function showRun(id: string) {
    const clicked = selection.current;
    try {
      const shown = await labApi.run(id);
      // The document or page changed since the click: the run stays in its document's history.
      if (selection.current.documentId !== clicked.documentId || selection.current.page !== clicked.page) return;
      if (shown.document.id !== clicked.documentId) chooseDocument(shown.document.id);
      setPage(shown.crop?.page ?? 1);
      setHidden(new Set());
      setRun(shown);
      setRunId(shown.id);
      results.set("results", true);
    } catch (error) {
      setLaunchError(errorMessage(error));
    }
  }

  const groups = useMemo(() => reading?.groups ?? [], [reading]);
  const colorOf = useMemo(() => new Map(groups.map((group, index) => [group.id, PALETTE[index % PALETTE.length]])), [groups]);
  const shownGroups = groups.filter((group) => !hidden.has(group.id));
  const pending = groups.filter((group) => group.visible && !group.near_white && group.class === null && group.candidates.length === 0).length;
  const networks = useMemo(() => {
    const totals = new Map<string, number | null>();
    for (const entry of reading?.networks ?? []) {
      const known = totals.get(entry.network);
      totals.set(entry.network, entry.length_m === null || known === null ? null : (known ?? 0) + entry.length_m);
    }
    return [...totals.entries()].sort(([left], [right]) => (left < right ? -1 : 1));
  }, [reading]);

  const toggle = (id: string, isolate: boolean) => setHidden((current) => {
    if (isolate) return new Set(groups.map((group) => group.id).filter((entry) => entry !== id));
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });
  const showOnly = (keep: (group: LabVectorGroup) => boolean) => setHidden(new Set(groups.filter((group) => !keep(group)).map((group) => group.id)));

  async function copySelection() {
    if (!reading) return;
    const selected = shownGroups.filter((group) => group.class !== null);
    const json = JSON.stringify({ schema_version: 1, document: reading.document.id,
      groups: selected.map((group) => ({ page: reading.page, group: group.id, class: group.class })) }, null, 2);
    try {
      await navigator.clipboard.writeText(json);
      setCopied({ of: reading, status: "copied", json, count: selected.length });
    } catch {
      setCopied({ of: reading, status: "refused", json, count: selected.length });
    }
  }

  function moveFocus(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const boxes = [...(list.current?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])];
    const index = boxes.indexOf(event.currentTarget);
    const next = boxes[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  }

  const campaignInvalid = !LAB_NAME_PATTERN.test(campaign);
  const blocked = !state.configured ? state.message ?? "Dataset non configuré."
    : !document ? "Choisissez un document."
    : !task ? "La tâche « classe de calque » est absente."
    : campaignInvalid ? LAB_CAMPAIGN_ERROR
    : !state.decisions.available ? state.decisions.message
    : !reading ? (readingError ?? "La page se lit…")
    : null;

  async function launch() {
    if (blocked || !task || !document) return;
    setLaunching(true);
    setLaunchError(null);
    setLaunchNotice(null);
    try {
      const result = await labApi.launch({
        documentId: document.id, campaign, taskId: task.id, crop: document.pages > 1 ? { page, box: null } : null,
        prompt: task.defaultPrompt, configs: [{ provider: "decisions" }], image: null,
      });
      if (result.document.id === selection.current.documentId && (result.crop?.page ?? 1) === selection.current.page) {
        setRun(result);
        setRunId(result.id);
        results.set("results", true);
      } else {
        setLaunchNotice(`Ce classement porte sur une autre sélection (${result.document.id}, page ${result.crop?.page ?? 1}) : retrouvez-le dans l’historique de ce document.`);
      }
      await Promise.all([refresh(), loadHistory()]);
    } catch (error) {
      setLaunchError(errorMessage(error));
    } finally {
      setLaunching(false);
    }
  }

  const overlay = reading ? (
    <svg role="img" aria-label="Groupes de tracés affichés" className="block size-full" viewBox={`0 0 ${reading.size_pt[0]} ${reading.size_pt[1]}`}
      preserveAspectRatio="none">
      {shownGroups.filter((group) => group.geometry.length > 0).map((group) => (
        <path key={group.id} data-group={group.id} d={pathOf(group.geometry)} fill="none" stroke={colorOf.get(group.id)} strokeWidth={3}
          strokeOpacity={0.85} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  ) : null;
  const scale = reading?.scale ?? null;
  const config = run?.configs[0] ?? null;
  const url = document ? labApi.documentUrl(document.id) : null;
  // The plan file, its page and a scale the reading stands behind, for the shell's status bar.
  const trustedScale = scale?.denominator && (scale.status === "verified" || scale.status === "format" || scale.status === "calibrated") ? `1/${formatDenominator(scale.denominator)}` : null;
  usePageStatus(document ? { sheet: document.label, scale: trustedScale, page: pagePosition(page, document.pages) } : null);
  const launchLine = blocked ?? `${pending} groupe${pending > 1 ? "s" : ""} sans classe par mots-clés · page ${page} · campagne ${campaign}.`;

  // The page's facts, one quiet strip at the top of the canvas, clear of the plan's centre. Named, as a pane of F6, and
  // kept while another page is read: the plan's free area, which « Ajuster » fits, does not change with the page. It
  // warns while it shows an unverified scale or a cut geometry: « Plan seul » keeps it then.
  const facts = document ? (
    <WorkspaceStrip label="Lecture vectorielle" className="flex-wrap text-xs"
      warns={scale?.status === "unverified" || Boolean(reading?.segments.capped)}>
      {reading ? (
        <>
          {scale ? (
            <Badge variant={scale.status === "unverified" ? "warning" : "neutral"}>
              <StateSign kind={scale.status === "unverified" ? "proposed" : "validated"} />
              Échelle {scale.denominator ? `1/${formatDenominator(scale.denominator)} ` : ""}{scale.status === "verified" && !scale.consistent_cotes ? "vérifiée par le dessin" : SCALE_LABELS[scale.status]}
            </Badge>
          ) : null}
          {reading.detection != null ? <span className="typo-data px-2">Détection {Math.round(reading.detection * 100)} %</span> : null}
          <span aria-live="polite" className="typo-data px-2 text-muted-foreground">{shownGroups.length} / {groups.length} éléments affichés</span>
          {reading.segments.capped ? (
            <span className="px-2 text-warning">Géométrie coupée : {formatInteger(reading.segments.shown)} / {formatInteger(reading.segments.total)} segments</span>
          ) : null}
          <ul aria-label="Longueurs mesurées" className="m-0 flex list-none flex-wrap items-center gap-x-4 p-0 px-2">
            {networks.map(([network, metres]) => <li key={network} className="typo-data text-foreground">{network} {lengthText(metres)}</li>)}
            {networks.length === 0 ? <li className="text-muted-foreground">Aucun réseau mesuré</li> : null}
          </ul>
        </>
      ) : (
        <span className="typo-data px-2 text-muted-foreground">{readingError ? "indisponible" : "en cours…"}</span>
      )}
    </WorkspaceStrip>
  ) : null;

  const layers = (
    <WorkspacePanel
      title="Calques et couleurs"
      bodyClassName={workspaceContent.body}
      footer={(
        <div className="flex w-full min-w-0 flex-col gap-2">
          {launchError ? <Alert variant="danger" className="px-4 py-2 text-xs">{launchError}</Alert> : null}
          {launchNotice ? <Alert variant="info" className="px-4 py-2 text-xs">{launchNotice}</Alert> : null}
          <Button className="w-full" leftIcon={<Sparkles />} loading={launching} disabled={Boolean(blocked)} onClick={() => void launch()}>
            Classer avec Decisions
          </Button>
          {/* Whole at every width: a reason that blocks the classement is read, never guessed from an ellipsis. */}
          <p className="m-0 text-xs break-words text-muted-foreground">{launchLine}</p>
        </div>
      )}
    >
      <LabStep index={1} title="Document" fact={document ? `${document.pages} page${document.pages > 1 ? "s" : ""}` : undefined}>
        <div className="grid grid-cols-[minmax(0,1fr)_4.5rem] gap-2">
          <LabField label="Document" htmlFor={`${fieldId}-document`}>
            <NativeSelect id={`${fieldId}-document`} size="sm" className="text-xs" value={documentId} onChange={(event) => chooseDocument(event.target.value)}>
              {state.documents.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
            </NativeSelect>
          </LabField>
          <LabField label="Page" htmlFor={`${fieldId}-page`}>
            <NativeSelect id={`${fieldId}-page`} size="sm" className="typo-data" value={String(page)} onChange={(event) => choosePage(Number(event.target.value))}>
              {Array.from({ length: Math.min(document?.pages ?? 1, 500) }, (_, index) => <option key={index} value={index + 1}>{index + 1}</option>)}
            </NativeSelect>
          </LabField>
        </div>
        <LabField label="Campagne" htmlFor={`${fieldId}-campaign`}>
          <Input id={`${fieldId}-campaign`} size="sm" className="typo-data" value={campaign} spellCheck={false} aria-invalid={campaignInvalid || undefined}
            aria-describedby={campaignInvalid ? `${fieldId}-campaign-error` : undefined}
            onChange={(event) => { setCampaign(event.target.value); setCampaignEdited(true); }} />
          {campaignInvalid ? <p id={`${fieldId}-campaign-error`} className="m-0 text-xs text-danger">{LAB_CAMPAIGN_ERROR}</p> : null}
        </LabField>
        <LabSideHints hints={reading?.side_hints} />
        {(reading?.mode !== "raster" || reading.flow?.vector_overlay) && <LabFlowPoints reading={reading?.flow} />}
      </LabStep>
      <LabStep index={2} title="Groupes affichés" fact={reading ? `${shownGroups.length} / ${groups.length}` : undefined}>
        <div role="toolbar" aria-label="Sélection des groupes" className="-mx-2 flex flex-wrap gap-1">
          <Button size="xs" variant="ghost" leftIcon={<EyeOff />} disabled={!reading} onClick={() => setHidden(new Set(groups.map((group) => group.id)))}>Tout masquer</Button>
          <Button size="xs" variant="ghost" leftIcon={<Eye />} disabled={!reading} onClick={() => setHidden(new Set())}>Tout afficher</Button>
          <Button size="xs" variant="ghost" leftIcon={<Sparkles />} disabled={!reading} title="N’afficher que les groupes classés par Decisions"
            onClick={() => showOnly((group) => group.source === "decisions")}>Choix du modèle</Button>
          <Button size="xs" variant="ghost" leftIcon={<Tags />} disabled={!reading} title="N’afficher que les groupes que les mots-clés classent"
            onClick={() => showOnly((group) => group.keyword.class !== null)}>Mots-clés</Button>
          <Button size="xs" variant="ghost" leftIcon={<ClipboardCopy />} disabled={!reading} title="Copier le JSON truth/groups des groupes cochés"
            onClick={() => void copySelection()}>Copier la sélection</Button>
        </div>
        {copy ? (
          <div role="status" className="flex flex-col gap-1 text-xs">
            <p className={cn("m-0", copy.status === "copied" ? "text-success" : "text-warning")}>
              {copy.status === "copied" ? `Sélection copiée : ${copy.count} groupe${copy.count > 1 ? "s" : ""} (truth/groups).`
                : "Copie refusée par le navigateur : le JSON est ci-dessous."}
            </p>
            {copy.status === "refused" ? (
              <textarea readOnly aria-label="JSON de la sélection" value={copy.json} rows={4}
                className="w-full rounded-control border border-border bg-surface-subtle p-1 font-mono text-micro" />
            ) : null}
          </div>
        ) : null}
        {loading ? <p className="m-0 flex items-center gap-2 text-xs text-muted-foreground"><Spinner aria-label="Lecture vectorielle" />Lecture vectorielle…</p> : null}
        {readingError ? (
          <>
            <Alert variant="danger" className="px-4 py-2 text-xs">{readingError}</Alert>
            <Button size="sm" variant="outline" onClick={() => setAttempt(n => n + 1)}>Réessayer la lecture</Button>
          </>
        ) : null}
        {reading && groups.length === 0 ? <p className="m-0 text-xs text-muted-foreground">Aucun tracé sur cette page.</p> : null}
        <ul ref={list} aria-label="Groupes de tracés" className="-mx-2 m-0 flex list-none flex-col p-0">
          {groups.map((group) => {
            const checked = !hidden.has(group.id);
            const changed = group.keyword.class !== group.class;
            return (
              <li key={group.id} className="border-t border-border-subtle pb-2 first:border-t-0" title="Alt-clic sur la case : n’afficher que ce groupe">
                <div className={workspaceContent.row}>
                  <span className="flex min-w-0 items-center gap-2">
                    {/* One handler: Alt is read from the change's click, as the review viewer does. */}
                    <input type="checkbox" checked={checked} aria-label={`Afficher ${group.name}`} onKeyDown={moveFocus}
                      className="shrink-0 rounded-tag focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      onChange={(event) => toggle(group.id, (event.nativeEvent as MouseEvent).altKey === true)} />
                    <span aria-hidden="true" className={workspaceContent.tick} style={{ "--tick-color": colorOf.get(group.id) } as React.CSSProperties} />
                    <span className="min-w-0 truncate font-medium text-foreground" title={group.name}>{group.name}</span>
                  </span>
                  <span className="typo-data text-right text-muted-foreground">{lengthText(group.length_m)}</span>
                </div>
                <div className="flex min-w-0 items-baseline gap-2 pr-2 pl-12 text-xs">
                  <span className={cn("min-w-0 flex-1", group.class === null ? "text-warning" : "text-foreground-secondary")}>
                    <span className="font-semibold">{classText(group)}</span>
                    {group.source ? <span className="text-muted-foreground"> · {SOURCE_LABELS[group.source]}</span> : null}
                    {changed ? <span className="text-muted-foreground"> · mots-clés : {group.keyword.class ?? "—"}</span> : null}
                    {!group.visible ? <span className="block text-muted-foreground">Calque masqué par le document : non lu</span> : null}
                    {group.near_white ? <span className="block text-muted-foreground">Quasi blanc : jamais mesuré</span> : null}
                  </span>
                  <span className="typo-data shrink-0 text-right text-muted-foreground">
                    {formatInteger(group.segments)} segment{group.segments > 1 ? "s" : ""}{group.geometry_capped ? " (coupé)" : ""}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </LabStep>
    </WorkspacePanel>
  );

  return (
    <Workspace
      canvasLabel="Plan et groupes de tracés"
      // No document chosen, the canvas is only a sentence: no « Plan seul » over it.
      planOnly={url !== null}
      canvas={<LabPdfCanvas url={url} page={page} view={pdfView} overlay={overlay} />}
      top={<LabScreens />}
      topEnd={<LabStateStrip />}
      notice={(
        <>
          <LabShellNote />
          {facts}
          {scale?.status === "unverified" ? (
            <WorkspaceNote tone="warning">{scaleWarning(scale)}</WorkspaceNote>
          ) : null}
          {run?.stop ? <WorkspaceNote tone="warning">{run.stop.message}</WorkspaceNote> : null}
        </>
      )}
      start={layers}
      end={(
        <>
          <WorkspacePanel title="Classement Decisions" bodyClassName={workspaceContent.flush} control={results.control("results")}>
            {run ? (
              <OneLine as="p" className="typo-data m-0 border-b border-border-subtle px-4 py-2 text-muted-foreground">
                {`${new Date(run.created_at).toLocaleString("fr-FR")} · ${promptVersionLabel(run.prompt.version)}`}
              </OneLine>
            ) : null}
            {reading?.run ? (
              <p className="m-0 border-b border-border-subtle px-4 py-2 text-xs text-muted-foreground">
                {reading.run.applied} / {reading.run.answers} réponse{reading.run.answers > 1 ? "s" : ""} appliquée{reading.run.applied > 1 ? "s" : ""} à la lecture (réseau Decisions mesuré à 80 % et plus).
              </p>
            ) : null}
            {config ? (
              <div className="flex min-w-0"><LabResultColumn config={config} /></div>
            ) : (
              <p className="m-0 p-4 text-xs text-muted-foreground">
                « Classer avec Decisions » demande une classe pour chaque groupe que les mots-clés laissent : latence, jetons, probabilités et JSON brut ici.
              </p>
            )}
          </WorkspacePanel>
          <LabHistoryPanel count={documentHistory.length}>
            <table className="register-table" data-register="atelier">
              <thead>
                <tr><th>Essai</th><th>Classement</th><th><span className="sr-only">Action</span></th></tr>
              </thead>
              <tbody>
                {documentHistory.map((entry) => {
                  const summary = entry.configs[0];
                  const selected = runId === entry.id;
                  return (
                    <tr key={entry.id} aria-current={selected ? "true" : undefined} data-selected={selected ? "" : undefined}>
                      {/* Two lines a cell, so the history reads in the column's width. */}
                      <td className="py-2 align-top whitespace-normal">
                        <span className="typo-data block text-foreground">{entry.campaign}</span>
                        <span className="typo-data block text-muted-foreground">{new Date(entry.created_at).toLocaleString("fr-FR")} · page {entry.crop?.page ?? 1}</span>
                      </td>
                      <td className="py-2 align-top whitespace-normal">
                        {summary ? <ConfigStatusBadge status={summary.status} /> : null}
                        <span className="typo-data block pt-1 text-muted-foreground">
                          {summary?.elements ?? 0} groupe{(summary?.elements ?? 0) > 1 ? "s" : ""} · {summary?.usage ? `${formatInteger(summary.usage.total)} jetons` : "—"}
                          {" · "}{formatLatency(summary?.latency_ms ?? null)}
                        </span>
                      </td>
                      <td data-figure="" className="align-top py-2"><Button size="xs" variant="ghost" onClick={() => void showRun(entry.id)}>Afficher</Button></td>
                    </tr>
                  );
                })}
                {documentHistory.length === 0 ? <tr><td colSpan={3} className="text-muted-foreground">Aucun classement de ce document.</td></tr> : null}
              </tbody>
            </table>
          </LabHistoryPanel>
        </>
      )}
      endResize={{ label: "Largeur du classement", value: resultsWidth, min: RESULTS_MIN, onChange: setResultsWidth }}
      bottom={<LabPdfToolbar view={pdfView} url={url} page={page} onPageChange={choosePage} />}
    />
  );
}
