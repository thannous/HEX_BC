import type {
  PipeProposal,
  PipeSearch,
} from "@/lib/takeoff/plan-traces/pipe-proposal";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { savedPipeRoutes } from "@/lib/takeoff/plan-traces/pipe-between";
import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

export type PipeLookup = Partial<PipeSearch> & {
  saved?: PlanTracePoint[];
  entre_reperes?: boolean;
};
export type PipeResults = {
  routes: PipeProposal[];
  message?: string;
  failed?: boolean;
};

export async function readPipeProposals(
  frame: Pick<ItemDetailPageFrame, "drawnStrokes" | "printedLabels" | "size">,
  request: PipeLookup,
  signal: AbortSignal,
): Promise<PipeResults> {
  const [ink, text] = await Promise.all([
    frame.drawnStrokes!(signal),
    frame.printedLabels!(),
  ]);
  signal.throwIfAborted();
  if (ink.status !== "read") return { routes: [], message: ink.refusal };
  if (text.status !== "read")
    return {
      routes: [],
      message:
        text.reason === "hidden_layer"
          ? "Un calque du PDF est masqué. Affichez les calques pour vérifier les repères."
          : "Aucun repère textuel lisible sur cette page.",
    };
  let routes = await new Promise<PipeProposal[]>((resolve, reject) => {
    const worker = new Worker(
      new URL("../../../workers/pipe-proposal.worker.ts", import.meta.url),
      { type: "module" },
    );
    const close = () => {
      worker.terminate();
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      close();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<PipeProposal[]>) => {
      close();
      resolve(data);
    };
    worker.onerror = () => {
      close();
      reject(new Error("Lecture des conduites interrompue."));
    };
    worker.postMessage({
      strokes: ink.strokes,
      labels: text.labels,
      search: { dn: request.dn, network: request.network },
    });
  });
  signal.throwIfAborted();
  if (request.saved) {
    routes = savedPipeRoutes(routes, request.saved, frame.size);
    if (routes.length !== 1)
      return {
        routes: [],
        message:
          "Aucun repère ne confirme exactement le tracé enregistré sur cette copie.",
      };
  }
  return { routes };
}
