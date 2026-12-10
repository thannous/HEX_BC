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
import { createPortal } from "react-dom";
import { z } from "zod";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { useHandMeasuresScope } from "../hand-measures/handMeasuresContext";
import { TakeoffBrowserToolsEnabledContext } from "../takeoff-tool-view";
import { pipeProposalTool } from "@/lib/assistant/pipe-proposal-contract";
import type { PipeProposal, PipeSearch } from "@/lib/takeoff/plan-traces/pipe-proposal";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

function showRoute(frame: ItemDetailPageFrame, route: PipeProposal) {
  const x = route.points.map((p) => p.x),
    y = route.points.map((p) => p.y);
  frame.bring({ x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y) });
}

type SearchResult = { routes: PipeProposal[]; message?: string };
const noRoute = "Aucun tronçon relié sans ambiguïté à un repère DN imprimé. Vous pouvez tracer à la main.";

type Lookup = Partial<PipeSearch> & { saved?: PlanTracePoint[] };
export function PipeProposalLayer({ frame, openRef }: { frame: ItemDetailPageFrame; openRef?: Ref<() => void> }) {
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
  const [search, setSearch] = useState<Lookup | null>(null);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [index, setIndex] = useState(0);
  const [asking, setAsking] = useState(false);
  const [diameter, setDiameter] = useState("");
  const [notice, setNotice] = useState("");
  useImperativeHandle(
    openRef,
    () => () => {
      setAsking(true);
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
    setSearch(null);
    setResult(null);
    setNotice("");
  }, []);
  const start = useCallback((request: Lookup) => {
    const { frame: shown, hand: scope } = current.current;
    if (!live.current || !scope || !shown.painted || !shown.drawnStrokes || !shown.printedLabels) return false;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    scope.pick.preparePipe();
    setAsking(false);
    setSearch(request);
    setResult(null);
    setNotice("");
    setIndex(0);
    setFolded(false);
    const finish = (routes: PipeProposal[], message?: string) => {
      if (controller.signal.aborted || !live.current) return;
      const saved = request.saved;
      if (saved) {
        const same = (points: PlanTracePoint[]) =>
          points.length === saved.length &&
          points.every((p, i) => Math.abs(p.x - saved[i].x) < 1e-6 && Math.abs(p.y - saved[i].y) < 1e-6);
        routes = routes.filter((r) => same(r.points) || same([...r.points].reverse()));
        if (routes.length !== 1) {
          routes = [];
          message ??= "Aucun repère ne confirme exactement le tracé enregistré sur cette copie.";
        }
      }
      setResult({ routes, message });
      if (routes[0]) showRoute(current.current.frame, routes[0]);
    };
    void Promise.all([shown.drawnStrokes(controller.signal), shown.printedLabels()])
      .then(([ink, text]) => {
        if (controller.signal.aborted) return;
        if (ink.status !== "read") return finish([], ink.refusal);
        if (text.status !== "read")
          return finish(
            [],
            text.reason === "hidden_layer"
              ? "Un calque du PDF est masqué. Affichez les calques pour vérifier les repères."
              : "Aucun repère textuel lisible sur cette page.",
          );
        const worker = new Worker(new URL("../../../workers/pipe-proposal.worker.ts", import.meta.url), {
          type: "module",
        });
        const stop = () => worker.terminate();
        controller.signal.addEventListener("abort", stop, { once: true });
        worker.onmessage = ({ data }: MessageEvent<PipeProposal[]>) => {
          stop();
          finish(data);
        };
        worker.onerror = () => {
          stop();
          finish([], "La recherche a échoué. Relancez-la sur cette page.");
        };
        worker.postMessage({
          strokes: ink.strokes,
          labels: text.labels,
          search: { dn: request.dn, network: request.network },
        });
      })
      .catch(() => finish([], "La lecture du PDF a échoué. Relancez la recherche."));
    return true;
  }, []);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      pending.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!active || !register) return;
    const pathname = window.location.pathname;
    return register({
      pathname,
      sheet,
      run: (work) => work.sheet === sheet && pathname === window.location.pathname && start(work.search),
    });
  }, [active, register, sheet, start]);
  const tools = useMemo<WebMcpTool[]>(
    () => [
      {
        name: pipeProposalTool.name,
        description: pipeProposalTool.description,
        inputSchema: z.toJSONSchema(pipeProposalTool.input),
        annotations: { desktopProposalHint: true, untrustedContentHint: true },
        execute: async (input, { signal }) => {
          const parsed = pipeProposalTool.input.safeParse(input);
          return !signal.aborted && parsed.success && start(parsed.data)
            ? { recherche_demandee: true }
            : { erreur: "Vérifiez le DN et la page affichée." };
        },
      },
    ],
    [start],
  );
  useWebMcpTools(active && webmcp, tools);

  if (!hand || !frame.overlay) return null;
  if (asking) {
    const saved = hand.traces.find(
      (t) => t.id === hand.selectedId && t.origin === "drawing" && t.shape.kind === "length",
    );
    return createPortal(
      <form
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
        {notice && <p role="status">{notice}</p>}
      </form>,
      frame.overlay,
    );
  }
  if (!search) return null;
  const route = result?.routes[index];
  const value = route ? hand.pick.pipeValue(route.points) : null;
  const measured = value && !("refused" in value);
  const unavailable =
    hand.pick.unavailable ||
    (!hand.canEdit
      ? "La page doit être modifiable pour appliquer le tracé."
      : hand.tool || hand.pick.picked || hand.busy
        ? "Terminez le geste en cours pour utiliser ce tracé."
        : null);
  const stage = (action: "apply" | "retain") => {
    if (!route) return;
    if (
      hand.pick.stagePipe(route.points, {
        action,
        dn: route.dn,
        network: route.network,
        labels: [...new Set(route.proof.map((e) => e.text))],
        constraintLabels: route.constraintLabels,
      })
    )
      close();
    else setNotice("Le tracé ne peut pas être appliqué maintenant. Vérifiez le poste et le geste en cours.");
  };
  const { width, height } = frame.size;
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
          <polyline
            fill="none"
            stroke="white"
            strokeWidth="6"
            vectorEffect="non-scaling-stroke"
            points={route.points.map((p) => `${p.x * width},${p.y * height}`).join(" ")}
          />
          <polyline
            fill="none"
            stroke="var(--primary)"
            strokeWidth="3"
            strokeDasharray="8 3"
            vectorEffect="non-scaling-stroke"
            points={route.points.map((p) => `${p.x * width},${p.y * height}`).join(" ")}
          />
        </svg>
      )}
      {createPortal(
        <section
          role="region"
          aria-label="Tracé de conduite proposé"
          className="pointer-events-auto absolute z-20 overflow-auto rounded-card border bg-background p-4 text-sm text-foreground shadow-lg"
          style={{
            left: frame.free.x + 8,
            top: frame.free.y + 8,
            width: Math.min(350, frame.free.width - 16),
            maxHeight: Math.max(100, frame.free.height - 16),
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <strong>{search.saved ? "Preuves du tracé enregistré" : `Tracé proposé · DN${search.dn} demandé`}</strong>
            <Button size="xs" variant="ghost" onClick={close}>
              Fermer
            </Button>
          </div>
          {folded && (
            <Button size="xs" variant="outline" onClick={() => setFolded(false)}>
              Revoir la proposition
            </Button>
          )}
          {!folded && (
            <>
              <p role="status">
                {!result ? "Recherche des renvois sur la page…" : !route ? result.message || noRoute : null}
              </p>
              {route && (
                <>
                  {result!.routes.length > 1 && (
                    <label className="mt-2 block">
                      Tronçon à vérifier
                      <NativeSelect
                        className="block w-full rounded border p-1"
                        value={index}
                        onChange={(event) => {
                          const next = Number(event.target.value);
                          setIndex(next);
                          showRoute(frame, result!.routes[next]);
                        }}
                      >
                        {result!.routes.map((r, i) => (
                          <option key={i} value={i}>
                            {i + 1} · {r.network} DN{r.dn} · {r.proof[0].text}
                          </option>
                        ))}
                      </NativeSelect>
                    </label>
                  )}
                  <p className="mt-2 font-medium">
                    {route.network} DN{route.dn} ·{" "}
                    {measured ? formatPlanTraceValue(value) + " en plan" : "Longueur à étalonner"}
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
                          className="text-left text-primary underline"
                          onClick={() => {
                            setFolded(true);
                            frame.bring(e.box, { outline: true });
                          }}
                        >
                          Repère {i + 1} · {e.text}
                        </Button>
                      </li>
                    ))}
                  </ul>
                  {!search.saved && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" disabled={Boolean(unavailable)} onClick={() => stage("apply")}>
                        Appliquer au plan
                      </Button>
                      <Button size="sm" disabled={Boolean(unavailable) || !measured} onClick={() => stage("retain")}>
                        Retenir au métré
                      </Button>
                    </div>
                  )}
                  {!search.saved && (notice || unavailable || !measured) && (
                    <p role="status" className="mt-2">
                      {notice ||
                        unavailable ||
                        (value && "refused" in value
                          ? value.refused
                          : "Vérifiez l’échelle de la page pour retenir une longueur.")}
                    </p>
                  )}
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
