import type { DoorTableFileResult } from "./door-schedule-import";
import type { DoorTableWorkerRequest } from "../../workers/door-table-file.worker";

const TIMEOUT_MS = 20_000;

export function readDoorTableInWorker(request: DoorTableWorkerRequest, signal: AbortSignal): Promise<DoorTableFileResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("../../workers/door-table-file.worker.ts", import.meta.url), { type: "module" });
    function finish(result: DoorTableFileResult) {
      worker.terminate();
      clearTimeout(timeout);
      signal.removeEventListener("abort", cancel);
      resolve(result);
    }
    const cancel = () => finish({ refusal: "Lecture annulée." });
    const fail = () => finish({ refusal: "Le fichier n’a pas pu être lu. Réessayez ou collez le tableau à la main." });
    const timeout = setTimeout(() => finish({
      refusal: "La lecture a dépassé 20 secondes. Scindez le classeur ou enregistrez la feuille utile en CSV.",
    }), TIMEOUT_MS);
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener("abort", cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<DoorTableFileResult>) => finish(data);
    worker.onerror = fail;
    worker.onmessageerror = fail;
    try {
      worker.postMessage(request);
    } catch {
      fail();
    }
  });
}
