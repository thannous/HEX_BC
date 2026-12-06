"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FileText, RefreshCw } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTakeoffLab } from "@/components/takeoff/lab/TakeoffLabShell";
import { LabShellNote, LabTopRow } from "@/components/takeoff/lab/LabTop";
import { errorMessage, formatInteger, formatLatency, formatPercent, labApi } from "@/components/takeoff/lab/lab-api";
import { promptVersionLabel, type LabBenchReportSummary, type LabStats, type LabStatsGroup } from "@/lib/takeoff/lab/contracts";
import { interestZone, paretoFrontier, type ChartPoint } from "@/lib/takeoff/lab/geometry";
import { cn } from "@/lib/utils";

type Axis = "tokens" | "latency";

function groupName(group: LabStatsGroup) {
  return `${group.label} · ${promptVersionLabel(group.prompt_version)}`;
}

/** A « posée » card of the synthèse register: paper, hairline, radius 16, no shadow; its title Geist 18 / 600. */
function StatsCard({ title, description, actions, flush = false, children }: Readonly<{
  title: string;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  /** The body runs to the card's edges: a register table lines itself up with the card's margin. */
  flush?: boolean;
  children: React.ReactNode;
}>) {
  const headingId = useId();
  return (
    <Card role="region" aria-labelledby={headingId} className="flex min-w-0 flex-col shadow-none">
      <CardHeader className="items-center">
        <div className="min-w-0">
          <CardTitle id={headingId} className="text-lg">{title}</CardTitle>
          {description ? <CardDescription>{description}</CardDescription> : null}
        </div>
        {actions ? <CardAction>{actions}</CardAction> : null}
      </CardHeader>
      <div className={cn("min-w-0 flex-1", flush ? "overflow-x-auto py-2" : "p-card")}>{children}</div>
    </Card>
  );
}

/** Ranked bars in ink on a muted track: share judged good, with n beside each figure. */
function RateBars({ groups }: { groups: LabStatsGroup[] }) {
  return (
    <ul aria-label="Part jugée bonne par configuration" className="m-0 flex list-none flex-col p-0">
      {groups.map((group) => (
        <li key={group.id} className="grid min-h-11 grid-cols-[minmax(0,14rem)_1fr_8rem] items-center gap-4 border-t border-border-subtle text-sm first:border-t-0">
          <span className="min-w-0">
            <span className="typo-data block truncate text-foreground" title={groupName(group)}>{group.label}</span>
            <span className="block truncate text-xs text-muted-foreground">{group.task.label} · {promptVersionLabel(group.prompt_version)}</span>
          </span>
          <span className="h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {group.rate !== null ? <span className="block h-full rounded-full bg-brand-ink" style={{ width: `${Math.max(group.rate * 100, 0.5)}%` }} /> : null}
          </span>
          <span className="typo-data text-right text-foreground">
            {group.rate === null ? "—" : formatPercent(group.rate)} <span className="text-muted-foreground">· n = {group.judged}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const CHART = { width: 720, height: 340, left: 56, right: 24, top: 16, bottom: 44 };
const CHART_MAX_HEIGHT = 360;

/** 1-2-5 ticks of each decade inside [10^lo, 10^hi]; the extreme values when fewer than two fall inside. */
function logTicks(lo: number, hi: number, values: readonly number[]) {
  const ticks: number[] = [];
  for (let decade = Math.floor(lo); decade <= Math.ceil(hi); decade += 1) {
    for (const step of [1, 2, 5]) {
      const value = step * 10 ** decade;
      if (Math.log10(value) >= lo && Math.log10(value) <= hi) ticks.push(value);
    }
  }
  return ticks.length >= 2 ? ticks : [...new Set([Math.min(...values), Math.max(...values)])];
}

function ParetoChart({ groups, axis }: { groups: LabStatsGroup[]; axis: Axis }) {
  const points = groups.flatMap((group): Array<ChartPoint & { group: LabStatsGroup }> => {
    const x = axis === "tokens" ? group.mean_tokens : group.mean_latency_ms;
    return group.rate !== null && x !== null ? [{ id: group.id, x: Math.max(x, 1), y: group.rate, group }] : [];
  });
  if (points.length === 0) {
    return <p className="m-0 py-12 text-center text-sm text-muted-foreground">Aucune configuration jugée : rendez des verdicts pour placer les points.</p>;
  }
  const frontier = paretoFrontier(points);
  const onFrontier = new Set(frontier.map((point) => point.id));
  const zone = interestZone(points);
  const xs = points.map((point) => point.x);
  const lo = Math.log10(Math.min(...xs) / 2);
  const hi = Math.log10(Math.max(...xs) * 2);
  const plotWidth = CHART.width - CHART.left - CHART.right;
  const plotHeight = CHART.height - CHART.top - CHART.bottom;
  const sx = (value: number) => CHART.left + ((Math.log10(value) - lo) / (hi - lo)) * plotWidth;
  const sy = (value: number) => CHART.top + (1 - value) * plotHeight;
  const ticks = logTicks(lo, hi, xs);
  const unit = axis === "tokens" ? "jetons" : "latence";
  const tickLabel = (value: number) => axis === "tokens" ? formatInteger(value) : formatLatency(value);
  return (
    <div className="flex flex-col gap-4">
      <ul className="typo-meta m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-2 p-0" aria-label="Légende">
        <li className="flex items-center gap-2"><span className="size-3 rounded-tag bg-brand-blue/10 ring-1 ring-brand-blue/30" aria-hidden="true" />Zone d’intérêt : moins de {unit} et mieux jugée que la médiane</li>
        <li className="flex items-center gap-2"><svg width="22" height="6" aria-hidden="true"><line x1="0" y1="3" x2="22" y2="3" className="stroke-brand-blue" strokeWidth="1.5" strokeDasharray="2 3" /></svg>Frontière de Pareto</li>
        <li className="flex items-center gap-2"><span className="size-2.5 rounded-full bg-brand-ink" aria-hidden="true" />Sur la frontière</li>
        <li className="flex items-center gap-2"><span className="size-2.5 rounded-full border-2 border-border-strong bg-surface" aria-hidden="true" />Dominée</li>
      </ul>
      {/* Width-bound: the dots (HTML) and the SVG keep one coordinate system at any card size. */}
      <div className="relative mx-auto w-full" style={{ aspectRatio: `${CHART.width} / ${CHART.height}`, maxWidth: (CHART_MAX_HEIGHT * CHART.width) / CHART.height }}>
        <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} className="absolute inset-0 h-full w-full" role="img"
          aria-label={`Validation humaine selon les ${unit} : ${points.length} configurations, ${frontier.length} sur la frontière de Pareto`}>
          {zone ? (
            <rect x={CHART.left} y={sy(1)} width={Math.max(0, sx(zone.maxX) - CHART.left)} height={Math.max(0, sy(zone.minY) - sy(1))} className="fill-brand-blue/10" />
          ) : null}
          {[0, 0.2, 0.4, 0.6, 0.8, 1].map((value) => (
            <g key={value}>
              <line x1={CHART.left} x2={CHART.width - CHART.right} y1={sy(value)} y2={sy(value)} className="stroke-border-subtle" strokeWidth="1" />
              <text x={CHART.left - 8} y={sy(value)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-micro">{formatPercent(value)}</text>
            </g>
          ))}
          {ticks.map((value) => (
            <g key={value}>
              <line x1={sx(value)} x2={sx(value)} y1={CHART.top} y2={CHART.height - CHART.bottom} className="stroke-border-subtle" strokeWidth="1" />
              <text x={sx(value)} y={CHART.height - CHART.bottom + 16} textAnchor="middle" className="fill-muted-foreground font-mono text-micro">{tickLabel(value)}</text>
            </g>
          ))}
          <text x={CHART.left + plotWidth / 2} y={CHART.height - 6} textAnchor="middle" className="fill-muted-foreground text-micro">
            {axis === "tokens" ? "Jetons moyens par réponse (échelle log)" : "Latence moyenne par réponse (échelle log)"}
          </text>
          {frontier.length > 1 ? (
            <polyline points={frontier.map((point) => `${sx(point.x)},${sy(point.y)}`).join(" ")} fill="none" className="stroke-brand-blue" strokeWidth="1.5" strokeDasharray="2 3" />
          ) : null}
          {points.map((point) => (
            <text key={`${point.id}-label`} x={sx(point.x) + 9} y={sy(point.y) - 8} className="fill-foreground font-mono text-micro">{point.group.label}</text>
          ))}
        </svg>
        {points.map((point) => (
          <Tooltip key={point.id}>
            <TooltipTrigger render={<button type="button" />} aria-label={`${groupName(point.group)} : ${formatPercent(point.y)} jugé bon, n = ${point.group.judged}`}
              className="absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full focus-visible:outline-2 focus-visible:outline-ring"
              style={{ left: `${(sx(point.x) / CHART.width) * 100}%`, top: `${(sy(point.y) / CHART.height) * 100}%` }}>
              <span className={cn("absolute inset-1 rounded-full", onFrontier.has(point.id) ? "bg-brand-ink ring-2 ring-surface" : "border-2 border-border-strong bg-surface")} />
            </TooltipTrigger>
            <TooltipContent className="flex-col items-start">
              <span className="font-mono">{groupName(point.group)}</span>
              <span>{formatPercent(point.y)} jugé bon · n = {point.group.judged} ({point.group.good} bons, {point.group.bad} pas bons)</span>
              <span>{point.group.mean_tokens !== null ? `${formatInteger(point.group.mean_tokens)} jetons` : "jetons —"} · {formatLatency(point.group.mean_latency_ms === null ? null : Math.round(point.group.mean_latency_ms))}</span>
              <span>{onFrontier.has(point.id) ? "Sur la frontière de Pareto" : "Dominée par une autre configuration"}</span>
            </TooltipContent>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}

function BenchReports() {
  const [reports, setReports] = useState<LabBenchReportSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [markdown, setMarkdown] = useState<string | null>(null);
  useEffect(() => {
    void labApi.benchReports().then(setReports).catch((cause) => setError(errorMessage(cause)));
  }, []);
  useEffect(() => {
    if (!open) return;
    // Only the selected report fills the sheet: an answer (or failure) for a report opened before it is dropped.
    let selected = true;
    setMarkdown(null);
    labApi.benchReport(open).then(
      (text) => { if (selected) setMarkdown(text); },
      (cause) => { if (selected) setMarkdown(errorMessage(cause)); },
    );
    return () => { selected = false; };
  }, [open]);
  return (
    <StatsCard title="Rapports du banc (takeoff:bench, lecture seule)" flush>
      {error ? <p className="m-0 px-card py-2 text-xs text-danger">{error}</p> : null}
      {reports && reports.length === 0 ? <p className="m-0 px-card py-2 text-sm text-muted-foreground">Aucun rapport takeoff-bench-* à côté de la sortie du labo.</p> : null}
      {reports && reports.length > 0 ? (
        <table className="register-table" data-register="synthese">
          <caption className="sr-only">Rapports du banc</caption>
          <thead>
            <tr><th>Rapport</th><th>Commit</th><th>Couples (clés dans la tolérance)</th><th><span className="sr-only">Action</span></th></tr>
          </thead>
          <tbody>
            {reports.map((report) => (
              <tr key={report.name}>
                <td className="typo-data">{report.name}</td>
                <td className="typo-data text-muted-foreground">{report.commit ? report.commit.slice(0, 8) : "—"}</td>
                <td className="text-muted-foreground whitespace-normal">{report.couples.map((couple) =>
                  `${couple.model} · ${couple.reasoning_effort ?? "auto"} (${couple.keys_ok.map((ok, pass) => `${ok} / ${couple.keys_scored[pass] ?? "—"}`)
                    .join(" · ")} clés dans la tolérance)`).join(", ")}</td>
                <td data-figure=""><Button size="xs" variant="ghost" leftIcon={<FileText />} onClick={() => setOpen(report.name)}>Lire</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <Sheet open={open !== null} onOpenChange={(value) => { if (!value) setOpen(null); }}>
        <SheetContent side="right" className="data-[side=right]:w-[min(720px,90vw)] data-[side=right]:sm:max-w-none">
          <SheetHeader>
            <SheetTitle>{open}</SheetTitle>
            <SheetDescription>report.md du banc, en lecture seule.</SheetDescription>
          </SheetHeader>
          <pre className="min-h-0 flex-1 overflow-auto px-4 pb-4 font-mono text-micro leading-relaxed whitespace-pre-wrap break-words">{markdown ?? "Chargement…"}</pre>
        </SheetContent>
      </Sheet>
    </StatsCard>
  );
}

export function LabStatsScreen() {
  const fieldId = useId();
  const { state } = useTakeoffLab();
  const [campaign, setCampaign] = useState(state.latest_campaign ?? "");
  const [task, setTask] = useState("");
  const [axis, setAxis] = useState<Axis>("tokens");
  const [stats, setStats] = useState<LabStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Only the latest request may update the screen: a response for a previous
  // selection (or an earlier refresh) that arrives last is dropped.
  const latestRequest = useRef(0);
  const load = useCallback(async () => {
    if (!state.configured) return;
    const request = ++latestRequest.current;
    try {
      const next = await labApi.stats({ campaign: campaign || null, task: task || null });
      if (request !== latestRequest.current) return;
      setStats(next);
      setError(null);
    } catch (cause) {
      if (request !== latestRequest.current) return;
      setError(errorMessage(cause));
    }
  }, [campaign, task, state.configured]);
  useEffect(() => { void load(); }, [load]);
  const groups = useMemo(() => stats?.groups ?? [], [stats]);

  const filters = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <label htmlFor={`${fieldId}-campaign`} className="shrink-0 text-xs text-muted-foreground">Campagne</label>
        <NativeSelect id={`${fieldId}-campaign`} size="sm" className="typo-data w-48" value={campaign} onChange={(event) => setCampaign(event.target.value)}>
          <option value="">Toutes les campagnes</option>
          {state.campaigns.map((name) => <option key={name} value={name}>{name}</option>)}
        </NativeSelect>
      </span>
      <span className="flex min-w-0 items-center gap-2">
        <label htmlFor={`${fieldId}-task`} className="shrink-0 text-xs text-muted-foreground">Tâche</label>
        <NativeSelect id={`${fieldId}-task`} size="sm" className="w-44 text-xs" value={task} onChange={(event) => setTask(event.target.value)}>
          <option value="">Toutes les tâches</option>
          {state.tasks.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </NativeSelect>
      </span>
      <Button size="sm" variant="ghost" leftIcon={<RefreshCw />} onClick={() => void load()}>Actualiser</Button>
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--workspace-ground)">
      <LabTopRow />
      <div className="flex shrink-0 justify-center px-2 empty:hidden"><LabShellNote /></div>
      {/* Positioned: what the cards hide for assistive technologies stays inside the scrolling area. */}
      <div className="@container relative min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <div className="flex min-w-0 flex-col gap-2">
          {error ? <Alert variant="danger">{error}</Alert> : null}
          <div className="grid min-w-0 gap-2 @min-[80rem]:grid-cols-2">
            <StatsCard title="% jugé bon par configuration et version du prompt" actions={filters}
              description={(
                <>
                  <span className="typo-data text-foreground">{stats ? `${stats.runs} essai${stats.runs > 1 ? "s" : ""} · ${stats.verdicts} verdict${stats.verdicts > 1 ? "s" : ""}` : null}</span>
                  {stats ? " — " : null}bons / (bons + pas bons) ; n = éléments évalués. Les éléments passés ne comptent pas.
                </>
              )}>
              {groups.length > 0 ? <RateBars groups={groups} /> : <p className="m-0 text-sm text-muted-foreground">Aucun essai dans cette sélection.</p>}
            </StatsCard>
            <StatsCard title={`Validation humaine selon les ${axis === "tokens" ? "jetons" : "latences"}`}
              description="Un point par configuration ; en haut à gauche : moins coûteuse et mieux jugée."
              actions={(
                <fieldset className="m-0 flex items-center gap-4 border-0 p-0 text-xs">
                  <legend className="sr-only">Axe horizontal</legend>
                  {(["tokens", "latency"] as const).map((value) => (
                    <label key={value} className="flex h-9 items-center gap-2">
                      <input type="radio" name="lab-axis" value={value} checked={axis === value} onChange={() => setAxis(value)} />
                      {value === "tokens" ? "Jetons" : "Latence"}
                    </label>
                  ))}
                </fieldset>
              )}>
              <ParetoChart groups={groups} axis={axis} />
            </StatsCard>
          </div>
          <StatsCard title="Tableau des configurations" flush>
            <table className="register-table" data-register="synthese">
              <caption className="sr-only">Tableau des configurations</caption>
              <thead>
                <tr>
                  <th>Configuration</th><th>Tâche</th><th>Version du prompt</th><th data-figure="">% jugé bon</th><th data-figure="">n</th>
                  <th data-figure="">Bons</th><th data-figure="">Pas bons</th><th data-figure="">Réponses</th><th data-figure="">Jetons moyens</th><th data-figure="">Latence moyenne</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <tr key={group.id}>
                    <td className="typo-data">{group.label}</td><td>{group.task.label}</td>
                    <td className="typo-data">{promptVersionLabel(group.prompt_version)}</td>
                    <td data-figure="">{group.rate === null ? "—" : formatPercent(group.rate)}</td>
                    <td data-figure="">{group.judged}</td><td data-figure="">{group.good}</td>
                    <td data-figure="">{group.bad}</td><td data-figure="">{group.responses}</td>
                    <td data-figure="">{group.mean_tokens === null ? "—" : formatInteger(group.mean_tokens)}</td>
                    <td data-figure="">{formatLatency(group.mean_latency_ms === null ? null : Math.round(group.mean_latency_ms))}</td>
                  </tr>
                ))}
                {groups.length === 0 ? <tr><td colSpan={10} className="text-muted-foreground">Aucune configuration à comparer.</td></tr> : null}
              </tbody>
            </table>
          </StatsCard>
          <BenchReports />
        </div>
      </div>
    </div>
  );
}
