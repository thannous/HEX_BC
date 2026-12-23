import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

// Real deployment regression: a full node_modules checkout hides missing traced
// dependencies. Reconstruct only the PDF route's traced packages, outside the
// checkout, and render a real PDF there. No auth, database or providers are used.
const root = process.cwd();
const distDir = process.env.PERFORMANCE_BUILD_DIR?.trim() || (process.env.E2E_ARMY === "1" ? ".build/tester-army/next" : ".next");
const trace = path.resolve(root, process.argv[2] ?? path.join(distDir, "server/app/api/estimates/[versionId]/pdf/route.js.nft.json"));
const reportPath = process.argv[3] ? path.resolve(process.argv[3]) : null;
const rawTrace = await readFile(trace);
const manifest = JSON.parse(rawTrace);
const temporary = await mkdtemp(path.join(os.tmpdir(), "mergeone-pdf-runtime-"));
const started = performance.now();
const report = { trace: path.relative(root, trace), traceSha256: createHash("sha256").update(rawTrace).digest("hex"),
  copiedFiles: 0, result: "failed", elapsedMs: 0 };

// Inspect paths only. A computed host file name must not expand into a
// wildcard over local state, every repository JSON file or all of public/.
async function readTrace(candidate) {
  const sources = new Set();
  const files = JSON.parse(await readFile(candidate, "utf8")).files;
  for (const file of files) {
    const source = path.resolve(path.dirname(candidate), file);
    const name = path.relative(root, source).split(path.sep).join("/");
    assert(!/^(?:\.(?:private|e2e)|outputs)(?:\/|$)|^\.env|^e2e\/\.auth/.test(name),
      `${path.relative(root, candidate)} must not include local credentials or test artifacts`);
    assert(name !== "package-lock.json" && !name.startsWith("public/locales/"),
      `${path.relative(root, candidate)} unexpectedly bundles ${name}`);
    sources.add(source);
  }
  return sources;
}

try {
  if (!process.argv[2]) {
    const { OCR_MODEL_ASSETS, OCR_MODEL_DIRECTORY } = createRequire(import.meta.url)("../src/lib/imports/pdf-zone-reader-ocr-models.ts");
    for (const name of ["next-server", "next-minimal-server"]) {
      await readTrace(path.resolve(root, distDir, name + ".js.nft.json"));
    }
    const appDirectory = path.resolve(root, distDir, "server/app");
    const locator = path.join(appDirectory, "api/affaires/[projectId]/takeoff/count-marks/locate/route.js.nft.json");
    const locatorFiles = await readTrace(locator);
    for (const [name] of Object.values(OCR_MODEL_ASSETS)) {
      assert(locatorFiles.has(path.join(root, "public", OCR_MODEL_DIRECTORY, name)), `Locator omits OCR model ${name}`);
    }
    for (const name of [
      "src/lib/takeoff/count-mark-label-ocr-child.mjs",
      "node_modules/onnxruntime-web/dist/ort.node.min.mjs",
      "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
      "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
      "node_modules/ppu-ocv/index.canvas-web.js",
      "node_modules/ppu-paddle-ocr/web/index.js",
    ]) {
      assert(locatorFiles.has(path.join(root, name)), `Locator omits ${path.basename(name)}`);
    }
    const fontsDirectory = path.resolve(root, "node_modules/pdfkit/js/standard-fonts");
    const requiredFonts = (await readdir(fontsDirectory, { recursive: true })).filter(file => file.endsWith(".cjs"));
    // The intake and plan readers run outside the bundle. Inspect each compiled
    // chunk once so a new caller outside the current route families fails here.
    const chunks = new Map();
    const server = path.resolve(root, distDir, "server") + path.sep;
    const modules = path.resolve(root, "node_modules");
    const pdfjs = path.join(modules, "pdfjs-dist");
    const worker = path.join(pdfjs, "legacy/build/pdf.worker.mjs");
    const word = path.join(modules, "word-extractor/package.json");
    // The vector extraction's process: its files and PDFium.
    const vectors = path.resolve(root, "src/lib/takeoff/vectors");
    const extraction = [path.join(vectors, "glyph-index-shows.mjs"),
      ...(await readdir(path.join(vectors, "extraction-child"))).filter(file => file.endsWith(".mjs")).map(file => path.join(vectors, "extraction-child", file)),
      ...["package.json", "LICENSE.md", "THIRD_PARTY_NOTICES.md", "dist/index.esm.js", "dist/pdfium.wasm"].map(file => path.join(modules, "@hyzyla/pdfium", file))];
    const assets = [];
    for (const folder of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
      const dir = path.join(pdfjs, folder);
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isFile()) assets.push(path.join(dir, entry.name));
      }
    }
    const nativeFolder = path.join(modules, "@napi-rs");
    const canvas = (await readdir(nativeFolder, { recursive: true }))
      .filter(file => /^canvas(-[^/]+)?\//.test(file.split(path.sep).join("/")) && file.endsWith(".node"))
      .map(file => path.join(nativeFolder, file));
    assert(canvas.length > 0, "Missing native canvas for the PDF reader.");
    let checkedReaders = 0;
    let checkedVectors = 0;
    let checkedTraces = 0;
    for (const file of await readdir(appDirectory, { recursive: true })) {
      if (!file.endsWith(".nft.json")) continue;
      const candidate = path.join(appDirectory, file);
      const sources = candidate === locator ? locatorFiles : await readTrace(candidate);
      const route = file.split(path.sep).join("/");
      const publicAssets = route.startsWith("assets/pdfjs/");
      let readsPdf = false;
      let readsWord = false;
      let readsVectors = false;
      for (const source of [candidate.slice(0, -".nft.json".length), ...sources]) {
        if (!source.startsWith(server) || !source.endsWith(".js")) continue;
        if (!chunks.has(source)) {
          const code = await readFile(source, "utf8");
          // The health route embeds package.json to read its version. Dependency
          // keys followed by a semver do not load a reader.
          chunks.set(source, {
            pdf: /pdfjs-dist(?!["']\s*:\s*["'][~^]?\d)|@napi-rs\/canvas/.test(code),
            word: /word-extractor(?!["']\s*:\s*["'][~^]?\d)/.test(code),
            vectors: /extraction-child\/main\.mjs/.test(code),
          });
        }
        const { pdf, word, vectors: vectorReader } = chunks.get(source);
        readsPdf ||= pdf;
        readsWord ||= word;
        readsVectors ||= vectorReader;
      }
      if (readsPdf || publicAssets) {
        for (const asset of assets) assert(sources.has(asset), `${file} omits ${path.basename(asset)}`);
      }
      if (readsPdf && !publicAssets) {
        assert(sources.has(worker) && sources.has(path.join(pdfjs, "legacy/build/pdf.mjs")), `${file} omits PDF.js`);
        for (const binding of canvas) assert(sources.has(binding), `${file} omits ${path.basename(binding)}`);
        checkedReaders++;
      }
      if (readsVectors) {
        for (const needed of extraction) assert(sources.has(needed), `${file} omits ${path.basename(needed)}`);
        checkedVectors++;
      }
      if (readsWord) assert(sources.has(word), `${file} omits the Word reader`);
      if (route === "api/estimates/[versionId]/route.js.nft.json" || route === "api/health/route.js.nft.json" || publicAssets) {
        assert(!sources.has(worker) && !sources.has(word) && !canvas.some(binding => sources.has(binding)),
          `${file} needlessly bundles document readers`);
      }
      if (![...sources].some(file => file.includes(`${path.sep}node_modules${path.sep}pdfkit${path.sep}`))) continue;
      for (const font of requiredFonts) assert(sources.has(path.join(fontsDirectory, font)), `${file} omits PDFKit font ${font}`);
      checkedTraces++;
    }
    assert(checkedTraces > 0, "The application must trace its PDF renderer.");
    assert(checkedReaders > 0, "The application must trace its document readers.");
    assert(checkedVectors > 0, "The application must trace its vector extraction.");
    report.checkedReaders = checkedReaders;
    report.checkedTraces = checkedTraces;
  }
  for (const file of manifest.files) {
    const source = path.resolve(path.dirname(trace), file);
    const relative = path.relative(root, source);
    if (!relative.startsWith(`node_modules${path.sep}`)) continue;
    const destination = path.join(temporary, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(source, destination);
    report.copiedFiles++;
  }
  assert(report.copiedFiles > 0, "The PDF route must trace its runtime packages.");
  const probe = path.join(temporary, "probe.mjs");
  await writeFile(probe, `
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import React from "react";
import { Document, Page, Text, renderToBuffer } from "@react-pdf/renderer";
const fonts = ["Helvetica", "Helvetica-Bold", "Helvetica-Oblique", "Helvetica-BoldOblique",
  "Courier", "Courier-Bold", "Courier-Oblique", "Courier-BoldOblique",
  "Times-Roman", "Times-Bold", "Times-Italic", "Times-BoldItalic"];
const document = React.createElement(Document, null, React.createElement(Page, { size: "A4" },
  ...fonts.map(font => React.createElement(Text, { key: font, style: { fontFamily: font, fontSize: 12 } },
    "ARMY PDF runtime " + font + " 260,00 EUR"))));
const buffer = await renderToBuffer(document);
assert.equal(buffer.subarray(0, 5).toString(), "%PDF-");
assert(buffer.byteLength > 1000, "A real nonempty PDF must be rendered.");
assert(buffer.subarray(-30).toString().includes("%%EOF"), "The PDF must be complete.");
console.log(JSON.stringify({ fonts: fonts.length, pdfBytes: buffer.byteLength,
  pdfSha256: createHash("sha256").update(buffer).digest("hex") }));
`);
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probe], {
      cwd: temporary, env: { PATH: process.env.PATH ?? "", TMPDIR: os.tmpdir() },
      stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", data => { stdout += data; });
    child.stderr.on("data", data => { stderr += data; });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(stdout) : reject(new Error(stderr || `PDF runtime exited ${code}.`)));
  });
  Object.assign(report, JSON.parse(output.trim().split("\n").at(-1)), { result: "passed" });
  console.log(`Traced PDF runtime passed: ${report.fonts} fonts, ${report.pdfBytes} PDF bytes.`);
} catch (error) {
  report.error = error instanceof Error ? error.message : String(error);
  console.error(report.error);
  process.exitCode = 1;
} finally {
  report.elapsedMs = performance.now() - started;
  if (reportPath) await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: "wx" });
  await rm(temporary, { recursive: true, force: true });
}
