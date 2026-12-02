import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { zipSync, strToU8 } from "fflate";

const { WORD_READER_PROGRAM } = createRequire(import.meta.url)("../src/lib/affaires/intake-word-program.ts");

// Only the packages actually traced by Next are available to each probe.
const root = process.cwd();
const dist = process.env.PERFORMANCE_BUILD_DIR?.trim() || (process.env.E2E_ARMY === "1" ? ".build/tester-army/next" : ".next");
const routes = ["api/affaires/[projectId]/intake/files/route.js.nft.json", "dashboard/affaires/[projectId]/page.js.nft.json"];
const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), "mergeone-word-runtime-")));
const sample = zipSync({
  "[Content_Types].xml": strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
  "word/document.xml": strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ARMY Word runtime fictif</w:t></w:r></w:p></w:body></w:document>'),
}, { level: 0 });
try {
  for (const [index, route] of routes.entries()) {
    const trace = path.join(root, dist, "server/app", route);
    const files = JSON.parse(await readFile(trace, "utf8")).files;
    const isolated = path.join(temporary, String(index));
    await mkdir(isolated, { recursive: true });
    for (const file of files) {
      const source = path.resolve(path.dirname(trace), file);
      const relative = path.relative(root, source);
      if (!/^node_modules\/(word-extractor|saxes|xmlchars|yauzl|fd-slicer|pend|buffer-crc32)\//.test(relative.split(path.sep).join("/"))) continue;
      const destination = path.join(isolated, relative);
      await mkdir(path.dirname(destination), { recursive: true });
      await copyFile(source, destination);
    }
    // A temp directory inside a checkout can resolve a missing dependency from its parent.
    const isolatedRequire = createRequire(path.join(isolated, "probe.cjs"));
    assert(isolatedRequire.resolve("word-extractor").startsWith(path.join(isolated, "node_modules") + path.sep),
      `Word runtime absent from ${route}`);
    const result = spawnSync(process.execPath, ["--max-old-space-size=128", "-e", WORD_READER_PROGRAM], {
      cwd: isolated, env: { PATH: process.env.PATH ?? "" }, input: sample, encoding: "utf8", timeout: 15_000, maxBuffer: 10000,
    });
    assert.equal(result.status, 0, `Word runtime absent from ${route}`);
    assert.deepEqual(JSON.parse(result.stdout), { text: "ARMY Word runtime fictif", truncated: false }, route);
  }
  console.log(`Traced Word runtime passed for ${routes.length} intake routes.`);
} finally { await rm(temporary, { recursive: true, force: true }); }
