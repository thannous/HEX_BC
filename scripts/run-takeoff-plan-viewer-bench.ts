import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";

import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";

import { HEAVY_PLANS, heavyPlanPdf, type HeavyPlanName } from "../src/lib/takeoff/bench/heavy-plans/plan";

// `npm run takeoff:plan-viewer-bench -- [--plans a,b,c] [--reps 3] [--out <file.json>]`: draws the heavy fictional plans
// (src/lib/takeoff/bench/heavy-plans/plan.ts, generated in memory, never written to the repository) in headless Chromium
// as the detail of a poste does, the viewer's former way, its own, and its own with the bounds of the page's operations
// recorded on the fitted page (scripts/takeoff-plan-viewer-bench/page.ts), and
// prints the medians: time, worst gap between two frames, longest task, and on macOS the memory of the page's processes.
// A last pass answers whether pdf.js's `canvasMaxAreaInBytes` would spare memory on a scanned plan without visible loss.
// See docs/testing/takeoff-plan-viewer-bench.md.

const REPOSITORY = path.resolve(import.meta.dirname, "..");
const PDFJS = path.join(REPOSITORY, "node_modules/pdfjs-dist");
const run = promisify(execFile);
const USAGE = "Usage: npm run takeoff:plan-viewer-bench -- [--plans a,b,c] [--reps <n>] [--out <file.json>]";

function parseArgs(args: readonly string[]) {
  let plans: HeavyPlanName[] = ["a", "b", "c"];
  let reps = 3;
  let out: string | null = null;
  for (let index = 0; index < args.length; index += 1) {
    const [name, inline] = args[index]!.split("=", 2) as [string, string | undefined];
    const value = inline ?? args[index += 1];
    if (!value) throw new Error(`${name} needs a value.\n${USAGE}`);
    if (name === "--plans") plans = value.split(",").map((plan) => {
      if (!(plan in HEAVY_PLANS)) throw new Error(`Unknown plan ${plan}.\n${USAGE}`);
      return plan as HeavyPlanName;
    });
    else if (name === "--reps" && /^[1-9]\d?$/.test(value)) reps = Number(value);
    else if (name === "--out") out = path.resolve(value);
    else throw new Error(`Unknown argument ${args[index]}.\n${USAGE}`);
  }
  return { plans, reps, out };
}

const PAGE = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Banc du lecteur de plan</title>
<script type="importmap">{"imports":{"pdfjs-dist":"/pdfjs/build/pdf.min.mjs"}}</script>
<style>body{margin:0;background:#fff}#frame{position:relative;width:1100px;height:800px;overflow:hidden;contain:strict}
#sheet{position:absolute;left:0;top:0}#sheet canvas{position:absolute;left:0;top:0}</style></head>
<body><div id="frame"><div id="sheet"></div></div><script type="module" src="/bench.js"></script></body></html>`;

const TYPES: Record<string, string> = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm",
  ".pdf": "application/pdf", ".html": "text/html" };

async function serve(files: Map<string, Buffer | string>) {
  const server = http.createServer(async (request, response) => {
    const route = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    let body = files.get(route);
    const assets = route.startsWith("/pdfjs/") ? route.slice("/pdfjs/".length) : route.startsWith("/assets/pdfjs/") ? route.slice("/assets/pdfjs/".length) : null;
    if (body === undefined && assets !== null && !path.normalize(assets).startsWith("..")) {
      body = await readFile(path.join(PDFJS, path.normalize(assets))).catch(() => undefined);
    }
    if (body === undefined) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": TYPES[path.extname(route)] ?? (route === "/" ? "text/html" : "application/octet-stream"),
      "Cache-Control": "no-store" });
    response.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}

/** The physical footprint of the browser's renderer and GPU processes, in MiB (macOS `footprint`); null elsewhere. */
async function footprint(browser: Browser) {
  if (process.platform !== "darwin") return null;
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo") as { processInfo: Array<{ type: string; id: number }> };
  let total = 0;
  for (const { id } of processInfo.filter(({ type }) => type === "renderer" || type === "GPU")) {
    const { stdout } = await run("footprint", ["--noCategories", "-f", "bytes", String(id)]).catch(() => ({ stdout: "" }));
    total += Number(/Footprint:\s*(\d+)\s*B/.exec(stdout)?.[1] ?? 0);
  }
  return Math.round(total / 1024 / 1024);
}

type Row = Record<string, unknown> & { ms?: number; worstGapMs?: number };

async function session(origin: string, work: (page: Page, browser: Browser) => Promise<Record<string, Row | number | null>>) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    page.on("crash", () => console.error("La page a planté."));
    await page.goto(origin);
    await page.waitForFunction(() => window.planViewerBench?.ready);
    return await work(page, browser);
  } finally {
    await browser.close();
  }
}

const median = (values: number[]) => {
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)]!;
};

async function main() {
  const { plans, reps, out } = parseArgs(process.argv.slice(2));
  const bundle = await build({ entryPoints: [path.join(REPOSITORY, "scripts/takeoff-plan-viewer-bench/page.ts")], bundle: true,
    format: "esm", platform: "browser", write: false, external: ["pdfjs-dist"], alias: { "@": path.join(REPOSITORY, "src") },
    logLevel: "error" });
  const files = new Map<string, Buffer | string>([["/", PAGE], ["/bench.js", Buffer.from(bundle.outputFiles[0]!.contents)]]);
  for (const name of plans) {
    const started = Date.now();
    const { bytes } = heavyPlanPdf(HEAVY_PLANS[name]);
    files.set(`/pdfs/${name}.pdf`, bytes);
    console.error(`Plan ${name} (${HEAVY_PLANS[name].label}) : ${(bytes.length / 1e6).toFixed(1)} Mo en ${Date.now() - started} ms.`);
  }
  const server = await serve(files);
  const results: Record<string, Array<Record<string, unknown>>> = {};
  try {
    for (const name of plans) {
      for (let rep = 0; rep < reps; rep += 1) {
        const before = await session(server.origin, async (page, browser) => {
          const call = <T>(script: string) => page.evaluate(script) as Promise<T>;
          await call(`planViewerBench.open("${name}.pdf")`);
          const firstPaint = await call<Row>(`planViewerBench.firstPaint("before")`);
          const zoom4 = await call<Row>(`planViewerBench.zoom(4, "copy")`);
          const tile4 = await call<Row>(`planViewerBench.tile("before")`);
          const pan4 = await call<Row>(`planViewerBench.tile("before", { x: -40, y: 0 })`);
          await call(`planViewerBench.zoom(16, "copy")`);
          const tile16 = await call<Row>(`planViewerBench.tile("before")`);
          const preview = await call<Row>("planViewerBench.preview(4)");
          return { firstPaint, zoom4, tile4, pan4, tile16, preview, footprintMiB: await footprint(browser) };
        });
        const after = await session(server.origin, async (page, browser) => {
          const call = <T>(script: string) => page.evaluate(script) as Promise<T>;
          await call(`planViewerBench.open("${name}.pdf")`);
          const firstPaint = await call<Row>(`planViewerBench.firstPaint("now")`);
          const zoom4 = await call<Row>(`planViewerBench.zoom(4, "swap")`);
          const tile4 = await call<Row>(`planViewerBench.tile("now")`);
          const pan4 = await call<Row>(`planViewerBench.tile("now", { x: -40, y: 0 })`);
          await call(`planViewerBench.zoom(16, "swap")`);
          const tile16 = await call<Row>(`planViewerBench.tile("now")`);
          // A page turned to is drawn ahead once, fitted, whatever the zoom of the page shown.
          const preview = await call<Row>("planViewerBench.preview(1)");
          return { firstPaint, zoom4, tile4, pan4, tile16, preview, footprintMiB: await footprint(browser) };
        });
        // Its own way, the bounds recorded on the fitted page: the tile at 4 × is drawn before the sharp page, which then
        // records nothing.
        const afterFit = await session(server.origin, async (page, browser) => {
          const call = <T>(script: string) => page.evaluate(script) as Promise<T>;
          await call(`planViewerBench.open("${name}.pdf")`);
          const firstPaint = await call<Row>(`planViewerBench.firstPaint("recorded")`);
          const tile4 = await call<Row>(`planViewerBench.tile("now", { x: 0, y: 0 }, 4)`);
          const zoom4 = await call<Row>(`planViewerBench.zoom(4, "swap")`);
          const pan4 = await call<Row>(`planViewerBench.tile("now", { x: -40, y: 0 })`);
          await call(`planViewerBench.zoom(16, "swap")`);
          const tile16 = await call<Row>(`planViewerBench.tile("now")`);
          const preview = await call<Row>("planViewerBench.preview(1)");
          return { firstPaint, zoom4, tile4, pan4, tile16, preview, footprintMiB: await footprint(browser) };
        });
        (results[name] ??= []).push({ before, after, afterFit });
        console.error(`Plan ${name}, passe ${rep + 1}/${reps} faite.`);
      }
      // Apart from the timed passes, whose memory it would swell: the filtered tile against every operation run.
      results[`${name}-pixels`] = [await session(server.origin, async (page) => {
        const call = <T>(script: string) => page.evaluate(script) as Promise<T>;
        await call(`planViewerBench.open("${name}.pdf")`);
        await call(`planViewerBench.firstPaint("recorded")`);
        const compared: Record<string, Row> = {};
        for (const zoom of [4, 16]) {
          await call(`planViewerBench.zoom(${zoom}, "swap")`);
          const drawn = await call<Row>(`planViewerBench.tile("now")`);
          const filtered = await call<Record<string, unknown>>("planViewerBench.tilePixels()");
          await call(`planViewerBench.tile("unfiltered")`);
          const unfiltered = await call<Record<string, unknown>>("planViewerBench.tilePixels()");
          compared[`zoom${zoom}`] = { filtered: drawn.filtered, size: filtered.size, sha256: filtered.sha256,
            same: filtered.sha256 === unfiltered.sha256 && filtered.size === unfiltered.size, unfilteredSha256: unfiltered.sha256 };
        }
        return compared;
      })];
    }
    if (plans.includes("c")) {
      // pdf.js decodes a scan to its full size; `canvasMaxAreaInBytes` halves each side of an image past that area.
      for (const limit of [0, 64 * 1024 * 1024]) {
        for (let rep = 0; rep < reps; rep += 1) {
          (results[`c-canvasMaxAreaInBytes-${limit}`] ??= []).push(await session(server.origin, async (page, browser) => {
            const call = <T>(script: string) => page.evaluate(script) as Promise<T>;
            await call(`planViewerBench.open("c.pdf", ${limit || "undefined"})`);
            await call(`planViewerBench.firstPaint("now")`);
            await call(`planViewerBench.zoom(4, "swap")`);
            const tile4 = await call<Row>(`planViewerBench.tile("now")`);
            return { tile4, pixels: await call<Row>("planViewerBench.tilePixels()"), footprintMiB: await footprint(browser) };
          }));
        }
      }
    }
  } finally {
    server.close();
  }
  if (out) await writeFile(out, JSON.stringify(results, null, 1));
  printTable(results, plans);
}

function printTable(results: Record<string, Array<Record<string, unknown>>>, plans: HeavyPlanName[]) {
  const ways = Object.keys(results[plans[0]!]![0]!);
  const WAY_LABELS: Record<string, string> = { before: "avant", after: "après", afterFit: "après, bornes à l'ajusté" };
  const cell = (name: HeavyPlanName, way: string, key: string) => {
    const rows = results[name]!.map((entry) => (entry[way] as Record<string, Row | number | null>)[key]);
    if (typeof rows[0] === "number" || rows[0] === null) return rows[0] === null ? "—" : `${median(rows as number[])} Mio`;
    const measured = rows as Row[];
    if (measured.every((row) => row.drawn === false)) return "rien à dessiner";
    const peak = key === "zoom4" ? ` · pic ${median(measured.map((row) => Number(row.peakMiB ?? 0)))} Mio` : "";
    return `${median(measured.map((row) => row.ms ?? 0))} ms · ${median(measured.map((row) => row.worstGapMs ?? 0))} ms${peak}`;
  };
  const scenarios: Array<[string, string]> = [["firstPaint", "Premier affichage, ajusté"], ["zoom4", "Page nette à 4 ×"],
    ["tile4", "Tuile nette à 4 ×"], ["pan4", "Tuile après un déplacement de 40 px"], ["tile16", "Tuile nette à 16 ×"],
    ["preview", "Aperçu d'une page voisine (avant : au zoom 4 ×, après : ajusté)"],
    ["footprintMiB", "Mémoire des processus en fin de passe (rendu + GPU)"]];
  console.log(`| Scénario (durée · pire écart entre deux images) | ${plans.flatMap((name) => ways.map((way) => `${name} ${WAY_LABELS[way]}`)).join(" | ")} |`);
  console.log(`|---|${plans.flatMap(() => ways.map(() => "---")).join("|")}|`);
  for (const [key, label] of scenarios) {
    console.log(`| ${label} | ${plans.flatMap((name) => ways.map((way) => cell(name, way, key))).join(" | ")} |`);
  }
  console.log("");
  for (const name of plans) {
    const compared = results[`${name}-pixels`]![0]! as Record<string, { filtered: boolean; same: boolean; size: string }>;
    console.log(`Plan ${name}, bornes relevées sur la page ajustée : ${Object.entries(compared).map(([zoom, row]) =>
      `à ${zoom.slice("zoom".length)} ×, tuile ${row.filtered ? `filtrée ${row.same ? "identique" : "DIFFÉRENTE"}` : "NON FILTRÉE"} (${row.size})`).join(", ")}.`);
  }
  for (const [key, entries] of Object.entries(results).filter(([key]) => key.startsWith("c-canvasMaxAreaInBytes"))) {
    const { tile4, pixels } = entries[0] as { tile4: Row; pixels: Row };
    console.log(`${key} : tuile 4 × ${median(entries.map((entry) => (entry.tile4 as Row).ms ?? 0))} ms, ${JSON.stringify(pixels)}, `
      + `mémoire ${median(entries.map((entry) => Number(entry.footprintMiB)))} Mio (${tile4.canvas}).`);
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
