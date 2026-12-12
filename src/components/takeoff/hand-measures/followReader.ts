import { readFollow, type FollowAnswer, type FollowQuery, type FollowRequest, type FollowResponse } from "@/lib/takeoff/plan-traces/drawn-follow";
import type { DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";

// Below this size a simple pick costs less than setting up a second page index.
// A multi-junction path can be expensive at any size.
export const offloadPreview = (index: DrawnSelectionIndex) => typeof Worker !== "undefined" && index.strokes.count >= 4000;

type Job = { id: number; query: FollowQuery; done: (answer: FollowAnswer) => void };

function same(a: FollowQuery, b: FollowQuery) {
  return a.type === b.type && a.tolerance === b.tolerance && a.point.x === b.point.x && a.point.y === b.point.y
    && (a.type !== "path" || (b.type === "path" && a.from.x === b.from.x && a.from.y === b.from.y));
}

/** The preview and path use the same immutable page, independent of the scale used to value a trace.
 * Keep one query in flight and only the latest intent behind it. Never transfer the hand tools' own buffers. */
export function createFollowReader(index: DrawnSelectionIndex) {
  let worker: Worker | null = null;
  let local = typeof Worker === "undefined";
  let running: Job | null = null;
  let wanted: Job | null = null;
  let serial = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let path: { query: FollowQuery; answer: FollowAnswer } | null = null;

  function stop() {
    clearTimeout(timer);
    worker?.terminate();
    worker = null;
    running = null;
  }

  function fallback() {
    stop();
    local = true;
    const job = wanted;
    wanted = null;
    if (job) job.done(readFollow(index, job.query));
  }

  function receive({ data }: MessageEvent<FollowResponse>) {
    if (!running || running.id !== data.id || running.query.type !== data.type) return;
    clearTimeout(timer);
    const previous = running;
    running = null;
    if (!wanted) return;
    if (!same(wanted.query, previous.query)) return send(wanted);
    const job = wanted;
    wanted = null;
    if (data.type === "path" && data.result.status === "found") path = { query: job.query, answer: data };
    job.done(data);
  }

  function connect() {
    if (worker) return worker;
    const created = new Worker(new URL("../../../workers/drawn-follow.worker.ts", import.meta.url),
      { type: "module", name: "mergeone-suivi" });
    worker = created;
    created.onmessage = receive;
    created.onerror = created.onmessageerror = () => { if (worker === created) fallback(); };
    created.postMessage({ type: "page", strokes: index.strokes, ...(index.labels && { labels: index.labels }) } satisfies FollowRequest);
    return created;
  }

  function send(job: Job) {
    try {
      const connected = connect();
      running = job;
      timer = setTimeout(fallback, 15_000);
      connected.postMessage({ ...job.query, id: job.id } satisfies FollowRequest);
    } catch {
      fallback();
    }
  }

  return {
    // On dense sheets, prepare the index when the user activates the tool, before the first move.
    prepare() {
      if (local || !offloadPreview(index)) return;
      try { connect(); } catch { fallback(); }
    },
    request(query: FollowQuery, done: Job["done"]) {
      wanted = null;
      if (path && same(path.query, query)) {
        done(path.answer);
      } else if (local || (query.type === "preview" && !offloadPreview(index))) {
        // A small page needs no second index for hovering.
        done(readFollow(index, query));
      } else {
        const job = { id: ++serial, query, done };
        wanted = job;
        if (!running) send(job);
        return () => { if (wanted === job) wanted = null; };
      }
    },
    cancel() { wanted = null; },
    dispose() {
      wanted = null;
      path = null;
      stop();
    },
  };
}
