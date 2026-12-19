import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({ checkAttestedTakeoffPlan: vi.fn(), readAttestedTakeoffPlan: vi.fn() }));
// The real extraction, page frames and renderer, which a case holds or makes fail.
vi.mock("@/lib/takeoff/vectors/extraction", async (original) => {
  const actual = await original<typeof import("@/lib/takeoff/vectors/extraction")>();
  return { ...actual, extractVectorPageForZones: vi.fn(actual.extractVectorPageForZones) };
});
vi.mock("@/lib/takeoff/count-mark-geometry-server", async (original) => {
  const actual = await original<typeof import("@/lib/takeoff/count-mark-geometry-server")>();
  return { ...actual, countMarkPageFrames: vi.fn(actual.countMarkPageFrames) };
});
vi.mock("@/lib/pdf/page-render-server", async (original) => {
  const actual = await original<typeof import("@/lib/pdf/page-render-server")>();
  return { ...actual, renderPdfPages: vi.fn(actual.renderPdfPages) };
});

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { notFound } from "@/lib/http/api-error";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { countMarkPageFrames } from "@/lib/takeoff/count-mark-geometry-server";
import { fictionalSheets } from "@/lib/takeoff/bench/count-pins/fiction";
import { extractVectorPageForZones, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { denseFictionalSheet } from "@/lib/takeoff/identical-symbols-dense.test-utils";
import { IDENTICAL_SYMBOLS_LIMITS, identicalSymbolsResponseSchema } from "@/lib/takeoff/identical-symbols-contracts";
import { identicalSymbolPages } from "@/lib/takeoff/identical-symbols-pages";
import { forgetIdenticalSymbolPages } from "@/lib/takeoff/identical-symbols-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { IDENTICAL_ABORT_GRACE_MS, setSymbolThreadFactory } from "@/lib/takeoff/symbol-thread-server";
import { computeSymbolsInProcess } from "@/lib/takeoff/symbol-thread.test-utils";

import { POST } from "./route";

// « Symboles identiques » through its route, over a database double and the count bench's fictional sheets: read access
// is enough, the plan is found from the reading the client names within the member's tenant and the affaire, another
// tenant's or affaire's plan is not found, and nothing is written. Fictional identifiers.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT = "11111111-1111-4111-8111-111111111112";
const TENANT = "77777777-7777-4777-8777-777777777777";
const OTHER_TENANT = "77777777-7777-4777-8777-777777777778";
const JOB = "f0000000-0000-4000-8000-000000000001";
const OTHER_JOB = "f0000000-0000-4000-8000-000000000002";
const FILE = "c0000000-0000-4000-8000-000000000001";
const DIGEST = "a".repeat(64);
const attestedAs = (contentHash: string) => ({ ok: true as const, filePath: "secret/path.pdf", contentHash, generation: null });
/** A promise held until the case lets it go. */
function hold() {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  return { held, release };
}
const turns = async (count = 5) => { for (let index = 0; index < count; index++) await new Promise((resolve) => setImmediate(resolve)); };

type Sheet = Awaited<ReturnType<typeof fictionalSheets>>[number];
let sheets: Sheet[];
let jobs: Array<{ id: string; tenant_id: string; project_id: string }>;
const writes: string[] = [];

function database() {
  const from = (table: string) => {
    const filters: Record<string, unknown> = {};
    const builder: Record<string, unknown> = {
      select: () => builder,
      eq: (column: string, value: unknown) => { filters[column] = value; return builder; },
      maybeSingle: () => {
        expect(table).toBe("takeoff_jobs");
        const row = jobs.find((job) => Object.entries(filters).every(([column, value]) => job[column as keyof typeof job] === value));
        return Promise.resolve({ data: row ? { id: row.id } : null, error: null });
      },
    };
    for (const method of ["insert", "update", "upsert", "delete"]) builder[method] = () => { writes.push(`${table}.${method}`); return builder; };
    return builder;
  };
  return { from, rpc: (name: string) => { writes.push(`rpc ${name}`); return Promise.resolve({ data: null, error: null }); },
    storage: { from: () => { writes.push("storage"); return {}; } } };
}

function post(project: string, body: unknown, signal?: AbortSignal) {
  return POST(new Request(`http://localhost/api/affaires/${project}/takeoff/count-marks/identical-symbols`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
  }), { params: Promise.resolve({ projectId: project }) });
}

const pump = () => sheets[0].truth.find((pin) => pin.organ === "pompe")!;
const tapOnPump = (extra: Record<string, unknown> = {}) => ({ jobId: JOB, planFileId: FILE, page: 1,
  at: { x: pump().x / sheets[0].size.width, y: pump().y / sheets[0].size.height, tolerance: 0.0125 }, ...extra });

beforeAll(async () => {
  // The symbol thread's work in this process, where the doubles below hold or fail its page reads.
  computeSymbolsInProcess();
  sheets = await fictionalSheets();
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  forgetIdenticalSymbolPages();
  writes.length = 0;
  jobs = [{ id: JOB, tenant_id: TENANT, project_id: PROJECT }];
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: database(), tenantId: TENANT, userId: "u" } as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({} as never);
  vi.mocked(checkAttestedTakeoffPlan).mockResolvedValue({ ok: true, filePath: "secret/path.pdf", contentHash: DIGEST, generation: null });
  vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => sheets[0].bytes.slice().buffer as ArrayBuffer);
});

describe("POST identical-symbols", () => {
  it("answers the tapped pump and its copies to a reader of the affaire, writing nothing", async () => {
    const response = await post(PROJECT, tapOnPump());
    expect(response.status).toBe(200);
    const { data } = await response.json();
    const answer = identicalSymbolsResponseSchema.parse(data);
    expect(answer.status).toBe("vector");
    expect(answer.occurrences.filter(({ legend }) => !legend)).toHaveLength(sheets[0].truth.filter((pin) => pin.organ === "pompe").length);
    expect(requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
    expect(checkAttestedTakeoffPlan).toHaveBeenCalledWith(expect.anything(), TENANT, JOB, FILE);
    expect(writes).toEqual([]);
  }, 20_000);

  it("reads the plan's bytes once for two taps on the same page, and checks the member's rights at each", async () => {
    expect((await post(PROJECT, tapOnPump())).status).toBe(200);
    expect((await post(PROJECT, tapOnPump({ at: { x: 0.4, y: 0.95, tolerance: 0.01 } }))).status).toBe(200);
    expect(readAttestedTakeoffPlan).toHaveBeenCalledTimes(1);
    expect(requireAffaireAccess).toHaveBeenCalledTimes(2);
    expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(2);
  }, 20_000);

  it("does not find a reading of another affaire or another tenant, nor a copy that reading did not attest", async () => {
    jobs = [{ id: JOB, tenant_id: TENANT, project_id: OTHER_PROJECT }];
    expect((await post(PROJECT, tapOnPump())).status).toBe(404);
    jobs = [{ id: JOB, tenant_id: OTHER_TENANT, project_id: PROJECT }];
    expect((await post(PROJECT, tapOnPump())).status).toBe(404);
    jobs = [{ id: JOB, tenant_id: TENANT, project_id: PROJECT }];
    vi.mocked(checkAttestedTakeoffPlan).mockResolvedValue({ ok: false, reason: "not_attested" });
    expect((await post(PROJECT, tapOnPump())).status).toBe(404);
    expect(readAttestedTakeoffPlan).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("refuses a member without access to the affaire before reading any plan", async () => {
    vi.mocked(requireAffaireAccess).mockRejectedValue(notFound("Affaire introuvable."));
    expect((await post(PROJECT, tapOnPump())).status).toBe(404);
    expect(checkAttestedTakeoffPlan).not.toHaveBeenCalled();
  });

  it("refuses a request with both a point and a box, or a client-given file path", async () => {
    expect((await post(PROJECT, tapOnPump({ box: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } }))).status).toBe(422);
    expect((await post(PROJECT, tapOnPump({ filePath: "secret/other.pdf" }))).status).toBe(422);
    expect(checkAttestedTakeoffPlan).not.toHaveBeenCalled();
  });

  it("asks to frame the symbol on a scan, then finds it from the box with the raster matcher", async () => {
    const scan = sheets.find((sheet) => sheet.support === "raster")!;
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => scan.bytes.slice().buffer as ArrayBuffer);
    const [first] = scan.truth;
    const at = { x: first.x / scan.size.width, y: first.y / scan.size.height };
    const tapped = identicalSymbolsResponseSchema.parse((await (await post(PROJECT, { jobId: JOB, planFileId: FILE, page: 1,
      at: { ...at, tolerance: 0.0125 } })).json()).data);
    expect(tapped).toMatchObject({ status: "raster", example: null, occurrences: [] });
    const half = 9 / scan.size.width;
    const framed = identicalSymbolsResponseSchema.parse((await (await post(PROJECT, { jobId: JOB, planFileId: FILE, page: 1,
      box: { x0: at.x - half, y0: at.y - half, x1: at.x + half, y1: at.y + half } })).json()).data);
    expect(framed.status).toBe("raster");
    expect(framed.occurrences.length).toBeGreaterThanOrEqual(scan.truth.length);
    expect(writes).toEqual([]);
  }, 30_000);

  const answerOf = async (response: Response) => identicalSymbolsResponseSchema.parse((await response.json()).data);

  it("rechecks access before reusing a complete answer on a zoned sheet", async () => {
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    // Exercise the real compact reader on the same small, known pump layout.
    vi.mocked(extractVectorPageForZones).mockImplementationOnce((bytes, page, options) =>
      actual.extractVectorPageForZones(bytes, page, options, { paths: 0, points: 0 }));
    const first = await answerOf(await post(PROJECT, tapOnPump()));
    expect(first.status).toBe("vector");
    expect(first.occurrences.filter(({ legend }) => !legend)).toHaveLength(sheets[0].truth.filter((pin) => pin.organ === "pompe").length);
    expect((await answerOf(await post(PROJECT, tapOnPump()))).occurrences).toEqual(first.occurrences);
    vi.mocked(requireAffaireAccess).mockRejectedValueOnce(notFound("Affaire introuvable."));
    expect((await post(PROJECT, tapOnPump())).status).toBe(404);
    expect(extractVectorPageForZones).toHaveBeenCalledTimes(1);
    expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(2);
    expect(requireAffaireAccess).toHaveBeenCalledTimes(3);
    expect(writes).toEqual([]);
  }, 20_000);

  it("reads a page again after a read that may pass (out of time, its child killed), within the same tap", async () => {
    vi.mocked(extractVectorPageForZones).mockRejectedValueOnce(new VectorExtractionError("timeout", "fictif"));
    expect((await answerOf(await post(PROJECT, tapOnPump()))).status).toBe("vector");
    expect(extractVectorPageForZones).toHaveBeenCalledTimes(2);
    forgetIdenticalSymbolPages();
    vi.mocked(extractVectorPageForZones).mockRejectedValueOnce(new VectorExtractionError("failed", "fictif"));
    expect((await answerOf(await post(PROJECT, tapOnPump()))).status).toBe("vector");
  }, 20_000);

  it("remembers for a while a page that cannot be read, without extracting it again", async () => {
    vi.mocked(extractVectorPageForZones).mockRejectedValueOnce(new VectorExtractionError("too_large", "fictif"));
    expect((await answerOf(await post(PROJECT, tapOnPump()))).status).toBe("unreadable");
    expect((await answerOf(await post(PROJECT, tapOnPump()))).status).toBe("unreadable");
    expect(extractVectorPageForZones).toHaveBeenCalledTimes(1);
  }, 20_000);

  it("stops a computation whose request was aborted, and answers a newer tap", async () => {
    const aborted = new AbortController();
    aborted.abort();
    const response = await POST(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/count-marks/identical-symbols`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(tapOnPump()), signal: aborted.signal,
    }), { params: Promise.resolve({ projectId: PROJECT }) });
    expect((await answerOf(response)).occurrences).toEqual([]);
    expect((await answerOf(await post(PROJECT, tapOnPump()))).status).toBe("vector");
  }, 20_000);

  it("lets a newer tap in the same tab replace the older one, which stops waiting at once", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => { await held; return sheets[0].bytes.slice().buffer as ArrayBuffer; });
    const tab = "0b0b0b0b-0000-4000-8000-000000000001";
    const older = post(PROJECT, tapOnPump({ tab }));
    await vi.waitFor(() => expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(1));
    const newer = post(PROJECT, tapOnPump({ tab }));
    expect((await answerOf(await older)).occurrences).toEqual([]);
    release();
    expect((await answerOf(await newer)).status).toBe("vector");
  }, 20_000);

  it("answers « busy » at once beyond the requests the process computes together", async () => {
    // Six members each tap the same page while its first read is held: the seventh is told to try again.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => { await held; return sheets[0].bytes.slice().buffer as ArrayBuffer; });
    const members = Array.from({ length: 7 }, (_, index) => `u${index}`);
    const answers: Promise<Response>[] = [];
    for (const [index, userId] of members.entries()) {
      vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValueOnce({ supabase: database(), tenantId: TENANT, userId } as never);
      answers.push(post(PROJECT, tapOnPump()));
      // Each member's rights checked before the next one taps.
      await vi.waitFor(() => expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(index + 1));
    }
    const last = await answerOf(await answers.pop()!);
    expect(last.status).toBe("busy");
    release();
    expect((await Promise.all(answers.map(async (response) => (await answerOf(await response)).status)))).toEqual(Array(6).fill("vector"));
  }, 30_000);

  // Review (2026-12-09): a thread held by a step it cannot interrupt kept every tap's place until it answered.
  it("frees the places of taps a held thread cannot answer by their deadline, then stops that thread past its grace", async () => {
    const stopped: boolean[] = [];
    let calls = 0;
    // Threads held for good: they never answer.
    setSymbolThreadFactory(() => {
      const index = stopped.push(false) - 1;
      return { postMessage: (message) => { if ((message as { kind: string }).kind === "call") calls++; }, on: () => undefined,
        onExit: () => undefined, terminate: () => { stopped[index] = true; } };
    });
    const reached = async (count: number) => {
      for (let turn = 0; calls < count && turn < 500; turn++) await new Promise((resolve) => setImmediate(resolve));
      expect(calls).toBe(count);
    };
    const statusOf = async (response: Promise<Response>) => (await answerOf(await response)).status;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const held = Array.from({ length: 6 }, () => post(PROJECT, tapOnPump()));
      await reached(6);
      expect(await statusOf(post(PROJECT, tapOnPump()))).toBe("busy");
      // At their deadline the six answer, and leave their places; the thread is still held.
      await vi.advanceTimersByTimeAsync(IDENTICAL_SYMBOLS_LIMITS.elapsedMs + 250);
      expect(await Promise.all(held.map(statusOf))).toEqual(Array(6).fill("limited"));
      expect(stopped).toEqual([false]);
      // A tap has a place again; the held thread is stopped past its grace, and the tap told to try again.
      const next = post(PROJECT, tapOnPump());
      await reached(7);
      await vi.advanceTimersByTimeAsync(IDENTICAL_ABORT_GRACE_MS);
      expect(stopped).toEqual([true]);
      expect(await statusOf(next)).toBe("busy");
      // The next tap starts another thread.
      const fresh = post(PROJECT, tapOnPump());
      await reached(8);
      expect(stopped).toEqual([true, false]);
      forgetIdenticalSymbolPages();
      expect(await statusOf(fresh)).toBe("busy");
    } finally {
      vi.useRealTimers();
      computeSymbolsInProcess();
    }
  });

  it("keeps the newer tap of a tab when the older one's rights are checked last", async () => {
    const check = hold(), read = hold();
    vi.mocked(checkAttestedTakeoffPlan).mockImplementationOnce(async () => { await check.held; return attestedAs(DIGEST); });
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => { await read.held; return sheets[0].bytes.slice().buffer as ArrayBuffer; });
    const tab = "0b0b0b0b-0000-4000-8000-000000000002";
    const older = post(PROJECT, tapOnPump({ tab }));
    await vi.waitFor(() => expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(1));
    const newer = post(PROJECT, tapOnPump({ tab }));
    // The newer tap is past its rights and reading the page when the older one's check ends.
    await vi.waitFor(() => expect(readAttestedTakeoffPlan).toHaveBeenCalledTimes(1));
    check.release();
    expect(await answerOf(await older)).toMatchObject({ status: "limited", occurrences: [] });
    read.release();
    expect((await answerOf(await newer)).status).toBe("vector");
  }, 20_000);

  it("skips the page reads nobody waits for any more: three sheets tapped quickly read the first, already under way, and the last", async () => {
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    const extraction = hold();
    vi.mocked(extractVectorPageForZones).mockImplementationOnce(async (...args) => { await extraction.held; return actual.extractVectorPageForZones(...args); });
    for (const digest of ["a", "b", "c"]) vi.mocked(checkAttestedTakeoffPlan).mockResolvedValueOnce(attestedAs(digest.repeat(64)));
    const [first, second] = [new AbortController(), new AbortController()];
    const taps = [post(PROJECT, tapOnPump(), first.signal), post(PROJECT, tapOnPump(), second.signal), post(PROJECT, tapOnPump())];
    // Each sheet's frame read, so that each waits for its drawing.
    await vi.waitFor(() => expect(vi.mocked(countMarkPageFrames).mock.settledResults).toHaveLength(3));
    await turns();
    first.abort();
    second.abort();
    expect((await answerOf(await taps[0])).occurrences).toEqual([]);
    expect((await answerOf(await taps[1])).occurrences).toEqual([]);
    extraction.release();
    expect((await answerOf(await taps[2])).status).toBe("vector");
    expect(extractVectorPageForZones).toHaveBeenCalledTimes(2);
  }, 30_000);

  it("answers « busy » beyond the page reads queued one after the other", async () => {
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    const extraction = hold();
    vi.mocked(extractVectorPageForZones).mockImplementationOnce(async (...args) => { await extraction.held; return actual.extractVectorPageForZones(...args); });
    const digests = ["a", "b", "c", "d"];
    for (const digest of digests) vi.mocked(checkAttestedTakeoffPlan).mockResolvedValueOnce(attestedAs(digest.repeat(64)));
    const taps: Promise<Response>[] = [];
    for (const index of digests.keys()) {
      taps.push(post(PROJECT, tapOnPump()));
      await vi.waitFor(() => expect(vi.mocked(countMarkPageFrames).mock.settledResults).toHaveLength(index + 1));
      await turns();
    }
    expect((await answerOf(await taps.pop()!)).status).toBe("busy");
    extraction.release();
    expect(await Promise.all(taps.map(async (tap) => (await answerOf(await tap)).status))).toEqual(["vector", "vector", "vector"]);
  }, 30_000);

  it("remembers a scan whose picture cannot be made, without rendering it again", async () => {
    const scan = sheets.find((sheet) => sheet.support === "raster")!;
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => scan.bytes.slice().buffer as ArrayBuffer);
    const pictures = () => vi.mocked(renderPdfPages).mock.calls.filter(([, options]) => options.image).length;
    vi.mocked(renderPdfPages).mockImplementationOnce(async () => ({ status: "complete", timedOut: false, pageCount: 1,
      pages: [{ page: 1, text: "", textTruncated: false, image: null, imageIssue: null, droppedImages: 1, renderMs: 1, failed: false }] }) as never);
    const box = { x0: 0.4, y0: 0.4, x1: 0.42, y1: 0.42 };
    expect((await answerOf(await post(PROJECT, { jobId: JOB, planFileId: FILE, page: 1, box }))).status).toBe("unreadable");
    expect((await answerOf(await post(PROJECT, { jobId: JOB, planFileId: FILE, page: 1, box }))).status).toBe("unreadable");
    expect(pictures()).toBe(1);
  }, 30_000);

  // A corner of the drawn sheet that holds no drawing: framed, it is matched on the page's pixels, rendered finer the
  // smaller the frame (drawnRenderEdge).
  const blankCorner = (side: number) => ({ jobId: JOB, planFileId: FILE, page: 1, box: { x0: 0.01, y0: 0.01, x1: 0.01 + side, y1: 0.01 + side } });
  const pictureEdges = () => vi.mocked(renderPdfPages).mock.calls.flatMap(([, options]) => options.image ? [options.image.maxEdgePx] : []);
  const failedPicture = { status: "complete", timedOut: false, pageCount: 1,
    pages: [{ page: 1, text: "", textTruncated: false, image: null, imageIssue: "too_large", droppedImages: 0, renderMs: 1, failed: false }] };

  it.each([false, true])("keeps the usual picture after a failed fine render (timeout: %s)", async (timedOut) => {
    vi.mocked(renderPdfPages).mockImplementationOnce(async () => ({ ...failedPicture, timedOut }) as never);
    expect((await answerOf(await post(PROJECT, blankCorner(0.005)))).status).toBe("no_symbol");
    expect(pictureEdges()).toEqual([4800, 1600]);
    expect((await answerOf(await post(PROJECT, blankCorner(0.005)))).status).toBe("no_symbol");
    expect(pictureEdges()).toHaveLength(2);
  }, 30_000);

  it("spends one page budget when both raster sizes time out", async () => {
    let now = performance.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const expireRender: typeof renderPdfPages = async (_bytes, options) => {
      now += options.limits!.timeoutMs!;
      return { status: "partial", timedOut: true, pageCount: 1, pages: [], missingPages: [1], canvasAvailable: true, durationMs: 0 };
    };
    try {
      vi.mocked(renderPdfPages).mockImplementationOnce(expireRender).mockImplementationOnce(expireRender);
      const result = await identicalSymbolPages().find("deadline", blankCorner(0.005), 1, now + 15_000,
        new AbortController().signal, async () => sheets[0].bytes);
      expect(result.status).toBe("limited");
      expect(pictureEdges()).toEqual([4800, 1600]);
    } finally {
      clock.mockRestore();
    }
  }, 30_000);

  it("skips the usual render after the last raster waiter cancels", async () => {
    const drawing = hold(), pending = hold();
    const controller = new AbortController();
    vi.mocked(renderPdfPages).mockImplementationOnce(async () => {
      drawing.release();
      await pending.held;
      return { ...failedPicture, timedOut: true } as never;
    });
    const tap = post(PROJECT, blankCorner(0.005), controller.signal);
    await drawing.held;
    controller.abort();
    expect((await answerOf(await tap)).status).toBe("limited");
    pending.release();
    await turns();
    expect(pictureEdges()).toEqual([4800]);
  }, 30_000);

  it("reads a finer picture once for two taps that find the page's picture of another size", async () => {
    const render = hold();
    const actual = await vi.importActual<typeof import("@/lib/pdf/page-render-server")>("@/lib/pdf/page-render-server");
    vi.mocked(renderPdfPages).mockImplementationOnce(async (...args) => { await render.held; return actual.renderPdfPages(...args); });
    const usual = post(PROJECT, blankCorner(0.04));
    await vi.waitFor(() => expect(pictureEdges()).toEqual([1600]));
    // Two taps framing a small symbol arrive while the usual picture is made: both find it, of another size.
    const finer = [post(PROJECT, blankCorner(0.005)), post(PROJECT, blankCorner(0.005))];
    await turns(40);
    render.release();
    expect(await Promise.all([usual, ...finer].map(async (tap) => (await answerOf(await tap)).status)))
      .toEqual(["no_symbol", "no_symbol", "no_symbol"]);
    expect(pictureEdges()).toEqual([1600, 4800]);
  }, 30_000);

  it("reads the page's bytes again with the waiting member's own reading, not the latest arrival's", async () => {
    jobs.push({ id: OTHER_JOB, tenant_id: TENANT, project_id: PROJECT });
    const read = hold();
    vi.mocked(readAttestedTakeoffPlan).mockImplementationOnce(async () => { await read.held; throw new Error("lecture interrompue"); });
    const mine = post(PROJECT, tapOnPump());
    await vi.waitFor(() => expect(readAttestedTakeoffPlan).toHaveBeenCalledTimes(1));
    // Another member's reading of the same attested copy arrives meanwhile.
    vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValueOnce({ supabase: database(), tenantId: TENANT, userId: "u2" } as never);
    const theirs = post(PROJECT, tapOnPump({ jobId: OTHER_JOB }));
    await vi.waitFor(() => expect(checkAttestedTakeoffPlan).toHaveBeenCalledTimes(2));
    await turns();
    read.release();
    expect((await answerOf(await mine)).status).toBe("vector");
    expect((await answerOf(await theirs)).status).toBe("vector");
    expect(vi.mocked(readAttestedTakeoffPlan).mock.calls[1][0]).toBe(JOB);
  }, 20_000);

  it("finds the copies on a dense sheet whose strokes exceed the search across sheets' caps and matcher budget", async () => {
    // 130,000 two-point strokes: past that search's 90,000 subpaths, and enough anchors to spend its 250,000 attempts.
    const sheet = await denseFictionalSheet(130_000);
    vi.mocked(readAttestedTakeoffPlan).mockImplementation(async () => sheet.bytes.slice().buffer as ArrayBuffer);
    const [valve] = sheet.valves;
    const answer = identicalSymbolsResponseSchema.parse((await (await post(PROJECT, { jobId: JOB, planFileId: FILE, page: 1,
      at: { x: (valve.x + 8) / sheet.size.width, y: valve.y / sheet.size.height, tolerance: 12 / 3000 } })).json()).data);
    expect(answer.status).toBe("vector");
    expect(answer.occurrences).toHaveLength(sheet.valves.length);
  }, 60_000);
});
