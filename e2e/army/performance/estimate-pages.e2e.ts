import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "e2e";

import { armyTest, ownEstimate, readEstimate } from "../critical/fixtures";
import { assertOwnedLocalBackend, waitForDraftLease } from "../local/engine-v3-editor-support";
import { editorDraftFixture } from "./editor-draft-fixture";
import { measure } from "./measure";

// Comparative follow-up of the three estimate pages whose JS weight config/performance-budgets.json caps: what opening
// them costs in time, main-thread work, memory and network, on the same complete fictional OPTIMA draft every time.
// A workstation's timings move with its load, so nothing here is a threshold: run it before and after a change and
// read the two series with `npm run e2e:army:performance:estimates:compare` (median and 95th percentile).
//
// One first visit of each page, then REPEAT_VISITS visits, the three pages in turn so that a drift of the machine
// falls on all of them alike. The harness's read-only guard routes every request, which turns the browser cache off:
// each visit downloads its whole page again, on a server that is warm after the first visit.
//
// On an owned loopback stack and its production build (assertOwnedLocalBackend), about three minutes:
//   npm run e2e:army:performance -- --grep "estimate pages follow-up" --target chromium-desktop
// The report is .e2e/army/performance/artifacts/metrics/estimate-pages-<viewport width>.json. The next run clears that
// folder: copy the report before measuring the other side.
const REPEAT_VISITS = 20;
const PAGES = [
  { page: "detail", suffix: "", content: '[data-testid="estimate-v3-draft-summary"] tbody tr' },
  { page: "edit", suffix: "/edit", content: '[data-testid="estimate-line-title-input"], [data-testid^="estimate-mobile-line-"]' },
  { page: "print", suffix: "/print", content: '.estimate-document [aria-label="Lignes du devis"] tbody tr' },
] as const;

type Recorder = { contentMs: number | null; pendingFetches: number; longTasks: Array<{ startMs: number; durationMs: number }> };
type Fixture = {
  corpus: string; runPrefix: string; projectId: string; versionId: string; expectedItems: number;
  expectedTotals: number[]; workbook: { sha256: string };
};

armyTest(
  "estimate pages follow-up: detail, editor and print opened twenty-one times on the complete OPTIMA draft",
  { session: "army", tags: ["performance", "estimate-pages-performance"], platforms: ["web"], timeout: 1_500_000 },
  async ({ app, browser, screen, army }) => {
    assertOwnedLocalBackend();
    const fixture = await editorDraftFixture({ app, browser, screen }, army) as Fixture;
    army.runPrefix = fixture.runPrefix;
    ownEstimate(army, fixture);
    await app.open("/dashboard/affaires");
    const before = await readEstimate(browser, fixture.versionId);
    expect(before.items).toHaveLength(fixture.expectedItems);
    const totalsOf = (state: typeof before) => [state.version.total_ht_cents, state.version.total_tax_cents, state.version.total_ttc_cents];
    expect(totalsOf(before)).toEqual(fixture.expectedTotals);

    // Installed before each document starts: the moment the first estimate line enters the document, and every long
    // task from the navigation on. An observer added after the load would miss both on a server-rendered page.
    const base = `/dashboard/estimates/${fixture.versionId}`;
    await browser.addInitScript((pages) => {
      if (window.top !== window) return;
      const page = pages.find(({ pathname }) => location.pathname === pathname);
      if (!page) return;
      const recorder: Recorder = { contentMs: null, pendingFetches: 0, longTasks: [] };
      (window as typeof window & { __armyEstimatePages?: Recorder }).__armyEstimatePages = recorder;
      performance.setResourceTimingBufferSize(2_000);
      // Resource Timing lists a request only once it has ended: the fetches still in flight are counted here, so a
      // slow read is never left out of a visit. A response's body still being read ends as a new timeline entry.
      const nativeFetch = window.fetch;
      window.fetch = (...request) => {
        recorder.pendingFetches += 1;
        return nativeFetch(...request).finally(() => { recorder.pendingFetches -= 1; });
      };
      if (PerformanceObserver.supportedEntryTypes.includes("longtask")) {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) recorder.longTasks.push({ startMs: entry.startTime, durationMs: entry.duration });
        }).observe({ type: "longtask", buffered: true });
      }
      const observer = new MutationObserver(() => seen());
      const seen = () => {
        if (recorder.contentMs !== null || !document.querySelector(page.content)) return;
        recorder.contentMs = performance.now();
        observer.disconnect();
      };
      observer.observe(document, { subtree: true, childList: true });
      seen();
    }, PAGES.map(({ suffix, content }) => ({ pathname: base + suffix, content })));

    const visits = [];
    const browsers: Array<{ viewport: { width: number; height: number }; userAgent: string }> = [];
    for (let visit = 0; visit <= REPEAT_VISITS; visit += 1) {
      for (const { page, suffix } of PAGES) {
        await app.open(base + suffix);
        await expect(browser).toHaveURL(base + suffix);
        await expect.poll(() => browser.evaluate(() =>
          (window as typeof window & { __armyEstimatePages?: Recorder }).__armyEstimatePages?.contentMs ?? null), { timeout: 60_000 }).not.toBeNull();
        // The editor is open once its draft lock is held and its lines can be typed in.
        if (page === "edit") await waitForDraftLease({ app, browser, screen });
        await expect.poll(async () => (await measure(browser)).lcpMs, { timeout: 15_000 }).toBeTruthy();
        // Settled: no fetch is in flight, and no request has ended and no long task has been reported for a second
        // (fifteen at most). Both pages the server renders still load deferred fragments and hydrate after their load.
        await browser.evaluate(async () => {
          const recorder = (window as typeof window & { __armyEstimatePages?: Recorder }).__armyEstimatePages!;
          const deadline = performance.now() + 15_000;
          let seen = "";
          let quietSince = performance.now();
          while (performance.now() < deadline) {
            const state = `${performance.getEntriesByType("resource").length}/${recorder.longTasks.length}`;
            if (state !== seen || recorder.pendingFetches > 0) {
              seen = state;
              quietSince = performance.now();
            } else if (performance.now() - quietSince >= 1_000) break;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return null;
        });
        const loading = await measure(browser);
        const opened = await browser.evaluate(() => {
          const recorder = (window as typeof window & { __armyEstimatePages?: Recorder }).__armyEstimatePages!;
          const navigation = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
          const resources = performance.getEntriesByType("resource") as PerformanceResourceTiming[];
          const durations = recorder.longTasks.map((task) => task.durationMs);
          return {
            contentMs: recorder.contentMs!,
            loadMs: navigation.loadEventEnd,
            cpu: {
              longTaskCount: durations.length,
              longTaskMs: durations.reduce((total, duration) => total + duration, 0),
              totalBlockingMs: durations.reduce((total, duration) => total + Math.max(0, duration - 50), 0),
              longestTaskMs: Math.max(0, ...durations),
            },
            memory: { domNodes: document.getElementsByTagName("*").length },
            network: {
              requestCount: resources.length + 1,
              transferBytes: navigation.transferSize + resources.reduce((total, entry) => total + entry.transferSize, 0),
              decodedBytes: navigation.decodedBodySize + resources.reduce((total, entry) => total + entry.decodedBodySize, 0),
              apiRequestCount: resources.filter((entry) => new URL(entry.name).pathname.startsWith("/api/")).length,
            },
          };
        });
        expect(loading.fcpMs).not.toBeNull();
        browsers.push({ viewport: loading.viewport, userAgent: loading.userAgent });
        visits.push({
          page, visit,
          opening: { ttfbMs: loading.ttfbMs, fcpMs: loading.fcpMs, lcpMs: loading.lcpMs, contentMs: opened.contentMs, loadMs: opened.loadMs },
          cpu: opened.cpu, memory: opened.memory, network: opened.network,
        });
      }
    }

    // Twenty-one openings of each page, the editor's draft lock included, leave the estimate as it was.
    await app.open("/dashboard/affaires");
    const after = await readEstimate(browser, fixture.versionId);
    expect(after.items).toHaveLength(fixture.expectedItems);
    expect(totalsOf(after)).toEqual(fixture.expectedTotals);

    const { viewport, userAgent } = browsers[0];
    for (const sample of browsers) expect(sample).toEqual({ viewport, userAgent });
    const directory = path.resolve(".e2e/army/performance/artifacts/metrics");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, `estimate-pages-${viewport.width}.json`), JSON.stringify({
      schemaVersion: "miaouffrage-estimate-pages-1",
      recordedAt: new Date().toISOString(),
      fixture: { corpus: fixture.corpus, workbookSha256: fixture.workbook.sha256, items: fixture.expectedItems },
      environment: "owned loopback production build and local Supabase; native desktop CPU and network; browser cache off (every request is routed by the read-only guard)",
      viewport, userAgent,
      interpretation: "lab series for a before/after comparison on one machine, never a threshold; contentMs is the first estimate line entering the document, not a paint; " +
        "long tasks are main-thread tasks over 50 ms since the navigation; domNodes stands for memory, because this harness " +
        "cannot read the JS heap (performance.memory is a bucket refreshed every twenty minutes without a launch flag); " +
        "transferBytes and requestCount come from Resource Timing once the page has been quiet for a second",
      visits,
    }, null, 2) + "\n");
  }
);
