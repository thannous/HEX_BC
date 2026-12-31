"use client";

import {
  type Ref,
  useImperativeHandle,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import useSWR from "swr";
import { createPortal } from "react-dom";
import { z } from "zod";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { svgPointsOf } from "@/components/takeoff/plan-overlay-geometry";
import { useHandMeasuresScope } from "../hand-measures/handMeasuresContext";
import { TakeoffBrowserToolsEnabledContext } from "../takeoff-tool-view";
import { withToolOutputs, pipeOutputs } from "@/lib/takeoff/review-tool-results";
import { pipeProposalTool, pipeActionTool, readPipeTool, type PipeAction, type PipeReading, type PipeFeedback } from "@/lib/assistant/pipe-proposal-contract";
import { pipeSourceKey, pipeSourceRef } from "@/lib/takeoff/plan-traces/pipe-source";
import { samePipePoints, tracePickNet } from "@/lib/takeoff/plan-traces/trace-pick";
import { readTracePickEntry } from "@/lib/takeoff/plan-traces/trace-pick-retain";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";
import { entryAgrees, formatHandQuantity, handMeasureOf } from "@/lib/takeoff/plan-traces/hand-measures";
import { pipesBetween, type PipeTap } from "@/lib/takeoff/plan-traces/pipe-between";
import { keepPipeReserve, readPipeReserves } from "@/lib/takeoff/plan-traces/pipe-reserves";
import { useSharedBands } from "../shared-bands/sharedBandsContext";
import { PipePricingDraft } from "./PipePricingDraft";
import { readPipeProposals, type PipeLookup, type PipeResults } from "./readPipeProposals";
import type { PipeProposal } from "@/lib/takeoff/plan-traces/pipe-proposal";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

function cardSpace(frame: ItemDetailPageFrame) {
  return frame.free.width >= 680 ? { left: 358, bottom: 0 } : { left: 0, bottom: Math.floor(frame.free.height * 0.44) };
}
function showRoutes(frame: ItemDetailPageFrame, routes: PipeProposal[]) {
  const points = routes.flatMap(r => r.points);
  if (!points.length) return;
  const box = points.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), x1: Math.max(b.x1, p.x),
    y0: Math.min(b.y0, p.y), y1: Math.max(b.y1, p.y) }), { x0: 1, x1: 0, y0: 1, y1: 0 });
  frame.bring(box, { reserve: cardSpace(frame) });
}
const noRoute = "Aucun tronçon relié sans ambiguïté à un repère DN imprimé. Vous pouvez tracer à la main.";

export function PipeProposalLayer({ frame, openRef, projectId, planKey, reserveKey }: {
  frame: ItemDetailPageFrame; openRef?: Ref<() => void>; projectId?: string; planKey?: string; reserveKey?: string;
}) {
  const hand = useHandMeasuresScope();
  const register = useDashboardAssistant()?.registerPipePage;
  const webmcp = useContext(TakeoffBrowserToolsEnabledContext);
  const [sheet] = useState(() => crypto.randomUUID());
  const current = useRef({ frame, hand });
  useLayoutEffect(() => {
    current.current = { frame, hand };
  }, [frame, hand]);
  const live = useRef(false);
  const pending = useRef<AbortController | null>(null);
  const [search, setSearch] = useState<PipeLookup | null>(null);
  const [selection, setSelection] = useState(() => crypto.randomUUID());
  const [scoped, setScoped] = useState<PipeProposal[] | null>(null);
  const [pointing, setPointing] = useState<"A" | "B" | null>(null);
  const [a, setA] = useState<PipeTap | null>(null);
  const [chosenBranch, setChosenBranch] = useState(false);
  const [pricing, setPricing] = useState<{ bar?: number } | null>(null);
  const [showEntry, setShowEntry] = useState(false);
  const [scaling, setScaling] = useState(false);
  const [reserves, setReserves] = useState(() => reserveKey ? readPipeReserves(reserveKey) : []);
  const bands = useSharedBands();
  const [result, setResult] = useState<PipeResults | null>(null);
  const [index, setIndex] = useState(0);
  const [asking, setAsking] = useState(false);
  const [diameter, setDiameter] = useState("");
  const [notice, setNotice] = useState("");
  useImperativeHandle(
    openRef,
    () => () => {
      setAsking(true);
      setPointing(null);
      setNotice("");
    },
    [],
  );
  const [folded, setFolded] = useState(false);
  const active = Boolean(frame.drawnStrokes && frame.printedLabels && hand);
  const close = useCallback(() => {
    pending.current?.abort();
    pending.current = null;
    setAsking(false);
    setScaling(false);
    setPointing(null);
    setPricing(null);
    setSearch(null);
    setResult(null);
    setScoped(null);
    setA(null);
    setSelection(crypto.randomUUID());
    setNotice("");
  }, []);
  const start = useCallback((request: PipeLookup, external?: AbortSignal) => {
    const { frame: shown, hand: scope } = current.current;
    if (!live.current || !scope || !shown.painted || !shown.drawnStrokes || !shown.printedLabels || external?.aborted) return null;
    pending.current?.abort();
    const controller = new AbortController();
    const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
    pending.current = controller;
    if (request.entre_reperes) shown.leaveSelection?.();
    scope.pick.preparePipe();
    setAsking(false);
    setSearch(request);
    setScaling(false);
    const selectionId = crypto.randomUUID();
    setSelection(selectionId);
    setResult(null);
    setScoped(null);
    setPricing(null);
    setShowEntry(false);
    setChosenBranch(false);
    setA(null);
    setPointing(null);
    setNotice("");
    setIndex(0);
    setFolded(false);
    return readPipeProposals(shown, request, signal).catch(() => ({
      routes: [], failed: true, message: "La lecture du PDF a échoué. Relancez la recherche.",
    })).then((found) => {
      if (signal.aborted || !live.current) return { erreur: "La recherche a été interrompue." };
      setResult(found);
      if (found.routes[0]) {
        if (request.entre_reperes) {
          if (!current.current.frame.leaveSelection) setPointing("A");
        } else showRoutes(current.current.frame, [found.routes[0]]);
      }
      const first = found.routes[0];
      const length = first && current.current.hand?.pick.pipeValue(first.points);
      return { recherche_demandee: true, troncons: found.routes.length,
        ...(first && !request.entre_reperes ? { selection: selectionId, page: shown.page, dn_demande: request.dn ?? null,
          dn_lu: first.dn, reseau: first.network, reperes: first.proof.length,
          longueur_en_plan_m: length?.measure === "length" && !("refused" in length) ? Number(length.metres.toFixed(2)) : null } : {}),
        ...(!first ? { message: found.message ?? noRoute } : {}) };
    });
  }, []);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      pending.current?.abort();
    };
  }, []);
  const routes = scoped ?? result?.routes;
  const route = search ? routes?.[index] : undefined;
  const pipeValue = hand?.pick.pipeValue;
  const value = useMemo(() => (route && pipeValue ? pipeValue(route.points) : null), [pipeValue, route]);
  const measured = value?.measure === "length" && !("refused" in value) ? value : null;
  const pageTraces = hand?.pageView?.traces;
  const matches = useMemo(() => (route
    ? pageTraces?.filter(t => t.kind === "length" && t.origin === "drawing" && samePipePoints(t.points, route.points)) : []), [pageTraces, route]);
  const existing = matches?.find(t => t.itemId === hand?.itemId) ?? (matches?.length === 1 ? matches[0] : null);
  const itemId = existing?.itemId;
  const { data: facts } = useSWR(itemId && projectId && planKey && hand?.canEdit ? ["item-table", "pipe-entry", projectId, itemId, planKey] : null,
    () => readTracePickEntry(projectId!, itemId!, planKey!, true));
  const entry = facts?.entry ?? (itemId && itemId === hand?.itemId ? hand?.retain?.entry : null);
  const handOn = Boolean(hand);
  const handView = hand?.view ?? null;
  const zonesOf = bands?.zonesOf ?? null;
  const net = useMemo(() => (itemId && handOn ? tracePickNet(handView, itemId, "length", zonesOf) : null), [handOn, handView, itemId, zonesOf]);
  const sourceKey = useMemo(() => pipeSourceKey(hand?.view ?? null, itemId), [hand?.view, itemId]);
  const { data: sourceRef } = useSWR(sourceKey ? ["pipe-source", sourceKey] : null, () => pipeSourceRef(sourceKey!));
  const retained = Boolean(entry && handMeasureOf(entry.unit) === "length" && net !== null && entryAgrees(entry, net, entry.unit) && sourceRef
    && facts?.entry?.category === "documented_calculation" && facts.entry.note?.endsWith(sourceRef));
  const state = retained ? "quantite_retenue" : existing ? "applique" : "propose";
  const mustChoose = Boolean(scoped && scoped.length > 1 && !chosenBranch);
  const metres = measured ? Number(measured.metres.toFixed(2)) : null;
  const reading = useMemo<PipeReading | null>(() => {
    if (!route || asking || pointing || !route.proof.length) return null;
    const labels = route.constraintLabels.map(s => parsePipeLabel(s));
    return { sheet, selection, page: frame.page, dn_demande: search?.dn ?? null, dn_lu: route.dn, reseau: route.network,
      materiau: labels.find(l => l.material)?.material ?? null, calorifuge_indique: labels.some(l => l.insulated),
      longueur_en_plan_m: metres, reperes: route.proof.length, choix_requis: mustChoose, etat: state };
  }, [route, asking, pointing, sheet, selection, frame.page, search?.dn, metres, mustChoose, state]);

  const feedback = useMemo<PipeFeedback | null>(() => {
    if (reading || !search || asking) return reading;
    return { sheet, page: frame.page, etat: pointing ? "pointage" : !result ? "recherche" : result.failed ? "lecture_interrompue" : "sans_proposition" };
  }, [reading, search, asking, sheet, frame.page, pointing, result]);
  useEffect(() => {
    if (scaling && measured && route) {
      setScaling(false);
      showRoutes(current.current.frame, [route]);
    }
  }, [scaling, measured, route]);
  const resetSelection = () => { setSelection(crypto.randomUUID()); setShowEntry(false); setPricing(null); setNotice(""); };
  const delimit = () => { frame.leaveSelection?.(); resetSelection(); setPointing("A"); setA(null); setFolded(false); };
  const { listenTaps, leaveSelection } = frame;
  useEffect(() => {
    if (leaveSelection && pointing) { setPointing(null); setA(null); }
  }, [leaveSelection, pointing]);
  useEffect(() => {
    if (!pointing || !result || leaveSelection) return;
    return listenTaps({ priority: true, idle: () => !current.current.hand?.tool && !current.current.hand?.busy,
      tap: (tap) => {
        if (tap.point.x < 0 || tap.point.x > 1 || tap.point.y < 0 || tap.point.y > 1) return;
        if (pointing === "A") { setA(tap); setPointing("B"); return; }
        if (!a) return;
        const found = pipesBetween(result.routes, a, tap, current.current.frame.size);
        if (!found.length) { setPointing("A"); setA(null); setNotice("Aucun chemin justifié entre ces points. Rapprochez les repères sur la conduite."); return; }
        resetSelection(); setPointing(null); setScoped(found); setChosenBranch(false); setIndex(0); showRoutes(current.current.frame, found);
      } });
  }, [pointing, a, result, listenTaps, leaveSelection]);

  const unavailable = hand?.pick.unavailable || (!hand?.canEdit ? "La page doit être modifiable pour appliquer le tracé."
    : hand.tool || hand.pick.picked || hand.busy ? "Terminez le geste en cours pour utiliser ce tracé."
    : mustChoose ? "Choisissez la branche qui relie A à B." : null);
  const stage = (action: "apply" | "retain") => {
    if (!route || !hand || unavailable) return false;
    const staged = hand.pick.stagePipe(route.points, { action, dn: route.dn, network: route.network,
      labels: [...new Set(route.proof.map(e => e.text))], constraintLabels: route.constraintLabels });
    if (!staged) setNotice("Vérifiez le poste et le geste en cours avant de reprendre ce tracé.");
    return staged;
  };
  const examine = (command: PipeAction) => {
    if (!reading || !route || command.selection !== selection || !live.current || hand?.pick.picked) return false;
    if (command.action === "repere") {
      const proof = route.proof[(command.repere ?? 0)-1];
      if (!proof) return false;
      setFolded(true); frame.bring(proof.box, { outline: true, reserve: cardSpace(frame) }); return true;
    }
    setFolded(false);
    switch (command.action) {
      case "troncon": showRoutes(frame, [route]); return true;
      case "delimitation": delimit(); return true;
      case "application": if (existing) { showRoutes(frame, [route]); return true; } return stage("apply");
      case "retention": if (retained) { setShowEntry(true); return true; } return stage("retain");
      case "chiffrage":
        if (!existing || !measured || mustChoose) { setNotice("Appliquez le tracé vérifié et étalonnez la feuille avant de préparer le chiffrage."); return false; }
        setPricing({ bar: command.barre_m }); return true;
    }
  };
  const actions = useRef({ examine, feedback });
  useLayoutEffect(() => { actions.current = { examine, feedback }; });
  useEffect(() => {
    if (!active || !register) return;
    const pathname = window.location.pathname;
    return register({ pathname, sheet, reading: feedback, run: work => work.sheet === sheet && pathname === window.location.pathname
      && (work.kind === "pipe_trace_proposal" ? Boolean(start(work.search)) : actions.current.examine(work.command)) });
  }, [active, register, sheet, start, feedback]);
  const tools = useMemo<WebMcpTool[]>(() => withToolOutputs([
    { name: pipeProposalTool.name, description: pipeProposalTool.description, inputSchema: z.toJSONSchema(pipeProposalTool.input), annotations: { desktopProposalHint: true, untrustedContentHint: true },
      execute: async (args, { signal }) => {
        const input = pipeProposalTool.input.safeParse(args);
        return (input.success && await start(input.data, signal)) || { erreur: "Vérifiez le DN et la page affichée." };
      } },
    { name: readPipeTool.name, description: readPipeTool.description, inputSchema: z.toJSONSchema(readPipeTool.input), annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: async (args, { signal }) => {
        if (!live.current || signal.aborted || !readPipeTool.input.safeParse(args).success) return { erreur: "La page a changé." };
        return actions.current.feedback ?? { message: "Aucun tronçon sélectionné." };
      } },
    { name: pipeActionTool.name, description: pipeActionTool.description, inputSchema: z.toJSONSchema(pipeActionTool.input), annotations: { desktopProposalHint: true, untrustedContentHint: true },
      execute: async (args, { signal }) => {
        const input = pipeActionTool.input.safeParse(args);
        return live.current && !signal.aborted && input.success && actions.current.examine(input.data)
          ? { ouvert: true } : { erreur: "Vérifiez la sélection et les actions disponibles sur le plan." };
      } },
  ], pipeOutputs), [start]);
  useWebMcpTools(active && webmcp, tools);

  if (!hand || !frame.overlay) return null;
  if (asking) {
    const saved = hand.traces.find(
      (t) => t.id === hand.selectedId && t.origin === "drawing" && t.shape.kind === "length",
    );
    return createPortal(
      <form
        data-plan-tap-ignore
        className="pointer-events-auto absolute z-20 grid gap-2 rounded-card border bg-background p-4 text-sm shadow-lg"
        style={{ left: frame.free.x + 8, top: frame.free.y + 8 }}
        onSubmit={(event) => {
          event.preventDefault();
          if (!start({ dn: Number(diameter) })) setNotice("Attendez que la page du PDF soit dessinée.");
        }}
      >
        <label>
          Diamètre nominal recherché (DN)
          <Input
            required
            type="number"
            min="1"
            max="5000"
            step="1"
            className="block rounded border p-1"
            value={diameter}
            onChange={(event) => setDiameter(event.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <Button type="submit" size="sm">
            Chercher le tracé
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={close}>
            Fermer
          </Button>
        </div>
        {saved?.shape.kind === "length" && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => start({ saved: saved.shape.kind === "length" ? saved.shape.points : [] })}
          >
            Revoir les preuves du tracé sélectionné
          </Button>
        )}
        {reserves.map((r, i) => <Button key={i} size="sm" type="button" variant="outline"
          onClick={() => start({ dn: r.dn, network: r.network, saved: r.points })}>
          Revoir l&apos;écart {i+1} - DN{r.dn} demandé, DN{r.printed} lu
        </Button>)}
        {notice && <p role="status">{notice}</p>}
      </form>,
      frame.overlay,
    );
  }
  if (!search || hand.pick.picked) return null;
  const { width, height } = frame.size;
  const space = cardSpace(frame);
  const review = (action: PipeAction["action"], repere?: number) => examine({ action, selection, repere });
  const isReserved = route && reserves.some(r => r.dn === search.dn && r.network === route.network && samePipePoints(r.points, route.points));
  const requireScale = !measured && !hand.scaleFrozen && hand.canEdit && hand.scaleOffer?.kind === "none" && hand.scaleOffer.canPose;
  const calibrating = hand.tool === "scale" || Boolean(hand.scaleDraft.from && hand.scaleDraft.to);
  // The hand-measure controls occupy the same space while the scale is being set.
  if (calibrating) return <p role="status" className="sr-only">Pointez les deux extrémités d&apos;une cote d&apos;au moins 1 cm sur la feuille, puis saisissez sa longueur réelle.</p>;
  return (
    <>
      {route && frame.painted && (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0"
          width={width * frame.scale}
          height={height * frame.scale}
          viewBox={`0 0 ${width} ${height}`}
        >
          {(mustChoose ? routes! : [route]).map((r, i) => {
            const vertices = svgPointsOf(r.points, width, height);
            return <g key={i} data-pipe-choice={i+1}>
              <polyline fill="none" stroke="white" strokeWidth="6" vectorEffect="non-scaling-stroke" points={vertices} />
              <polyline fill="none" stroke={i === index || !mustChoose ? "var(--primary)" : "var(--trace-measure-orange)"}
                strokeWidth="3" strokeDasharray="8 3" vectorEffect="non-scaling-stroke" points={vertices} />
            </g>;
          })}
          {(scoped && route && !pointing ? [route.points[0], route.points[route.points.length-1]] : a && pointing === "B" ? [a.point] : []).map((p, i) =>
            <g key={i} transform={`translate(${p.x*width} ${p.y*height}) scale(${1/frame.scale})`}>
              <circle r="9" fill="var(--primary)" stroke="white" strokeWidth="1.5" />
              <text textAnchor="middle" dy="4" fontSize="11" fill="white">{i ? "B" : "A"}</text>
            </g>)}
        </svg>
      )}
      {createPortal(
        <section
          role="region"
          aria-label="Tracé de conduite proposé"
          data-plan-tap-ignore
          className="pointer-events-auto absolute z-20 overflow-auto rounded-card border bg-background p-4 text-sm text-foreground shadow-lg"
          style={{
            left: frame.free.x + 8,
            ...(space.bottom && !pointing ? { bottom: frame.frame.height - frame.free.y - frame.free.height + 8 } : { top: frame.free.y + 8 }),
            width: space.bottom ? Math.max(1, frame.free.width - 16) : 342,
            maxHeight: Math.max(64, (space.bottom || frame.free.height) - 16),
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <strong>{search.saved ? "Preuves du tracé enregistré" : `Tracé proposé - DN${search.dn} demandé`}</strong>
            <Button size="xs" variant="ghost" onClick={close}>
              Fermer
            </Button>
          </div>
          {folded && (
            <Button size="xs" variant="outline" onClick={() => review("troncon")}>
              Revenir au tronçon
            </Button>
          )}
          {pointing && <div role="status" className="grid gap-1">
            <p>{pointing === "A" ? "Pointez le départ A sur la conduite." : "Pointez l'arrivée B sur la conduite."}</p>
            {notice && <p>{notice}</p>}
            <Button size="xs" variant="outline" onClick={() => { setPointing(null); setA(null); setNotice(""); }}>Annuler le pointage</Button>
          </div>}
          {!folded && !pointing && (
            <>
              <p role="status">
                {!result ? "Recherche des renvois sur la page…" : !route ? result.message || noRoute : null}
              </p>
              {route && (
                <>
                  {routes!.length > 1 && (
                    <label className="mt-2 block">
                      {scoped ? "Branche entre A et B" : "Tronçon à vérifier"}
                      <NativeSelect
                        className="block w-full rounded border p-1"
                        value={mustChoose ? "" : index}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          resetSelection(); setChosenBranch(true); setIndex(next);
                          showRoutes(frame, [routes![next]]);
                        }}
                      >
                        {mustChoose && <option value="" disabled>Choisir une branche</option>}
                        {routes!.map((r, i) => (
                          <option key={i} value={i}>
                            {i + 1} - {r.network} DN{r.dn} - {r.proof[0].text}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                  <p className="mt-2 font-medium">
                    {route.network} DN{route.dn} -{" "}
                    {measured ? formatPlanTraceValue(measured) + " en plan" : "Longueur à étalonner"}
                  </p>
                  {search.dn && route.dn !== search.dn && (
                    <p className="mt-1 text-warning">
                      Le PDF indique DN{route.dn}. Ce tronçon diffère du DN{search.dn} demandé.
                    </p>
                  )}
                  <ul className="my-2 space-y-1">
                    {route.proof.map((e, i) => (
                      <li key={i}>
                        <Button
                          variant="ghost"
                          size="sm"
                          type="button"
                          className="h-auto max-w-full justify-start whitespace-normal break-words py-1 text-left text-primary underline"
                          onClick={() => review("repere", i+1)}
                        >
                          Repère {i + 1} - {e.text}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={delimit} disabled={Boolean(hand.tool || hand.busy)}>Délimiter entre A et B</Button>
                    {!existing && <Button size="sm" variant="outline" disabled={Boolean(unavailable)} onClick={() => stage("apply")}>Appliquer au plan</Button>}
                    {retained ? <Button size="sm" onClick={() => setShowEntry(true)}>Voir la quantité retenue</Button>
                      : <Button size="sm" disabled={Boolean(unavailable) || !measured} onClick={() => stage("retain")}>
                        {existing && measured ? `Retenir ce tracé - ${formatPlanTraceValue(measured)}` : "Retenir au métré"}
                      </Button>}
                    {requireScale && <Button size="sm" variant="outline" onClick={() => { setScaling(true); hand.setTool("scale"); frame.bring({ x0: 0, y0: 0, x1: 1, y1: 1 }); }}>Étalonner ici</Button>}
                    {requireScale && hand.cartoucheScales.map(scale => <Button key={scale.denominator} size="sm" variant="outline" onClick={() => hand.applyCartoucheScale(scale)}>
                      Utiliser {scale.ratio} du cartouche
                    </Button>)}
                    {search.dn && search.dn !== route.dn && reserveKey && !mustChoose && <Button size="sm" variant="outline" disabled={Boolean(isReserved)}
                      onClick={() => {
                        try { setReserves(keepPipeReserve(reserveKey, { dn: search.dn!, network: route.network, printed: route.dn, points: route.points })); }
                        catch { setNotice("Le navigateur n'a pas pu garder cet écart. La proposition reste ouverte."); }
                      }}>{isReserved ? "Écart gardé sur cet appareil" : "Garder l'écart à vérifier"}</Button>}
                    {existing && measured && !mustChoose && <Button size="sm" variant="outline" onClick={() => review("chiffrage")}>Préparer le chiffrage</Button>}
                  </div>
                  {showEntry && entry && <p role="status" className="mt-2">Quantité retenue sur le poste {hand.view?.postes[itemId!] ?? ""} - {formatHandQuantity(entry.quantity, entry.unit)}. {facts?.entry?.note}</p>}
                  {requireScale && <p className="mt-1 text-xs">Choisissez une cote imprimée d&apos;au moins 1 cm sur la feuille.</p>}
                  {(notice || unavailable || !measured) && <p role="status" className="mt-2">{notice || unavailable ||
                    (value && "refused" in value ? value.refused : "Vérifiez l'échelle de la page pour retenir une longueur.")}</p>}
                  {pricing && existing && reading && measured && <PipePricingDraft metres={measured.metres} key={selection + "/" + (pricing.bar ?? "")} reading={reading} bar={pricing.bar} />}
                </>
              )}
            </>
          )}
        </section>,
        frame.overlay,
      )}
    </>
  );
}
