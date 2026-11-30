import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { countLegendSymbols, legendSymbolExamplesSchema } from "@/lib/takeoff/bench/count-pins/legend";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";

const { values } = parseArgs({ options: { pdf: { type: "string" }, examples: { type: "string" } } });

async function main() {
  if (!values.pdf || !values.examples) throw new Error("Usage: npm run takeoff:count-symbols -- --pdf <plan.pdf> --examples <legend.json>");
  const [pdf, raw] = await Promise.all([readFile(values.pdf), readFile(values.examples, "utf8")]);
  const examples = legendSymbolExamplesSchema.parse(JSON.parse(raw));
  const page = await extractVectorPage(pdf, examples.page, { includeFilledSymbols: true });
  const result = countLegendSymbols(page, examples);
  console.log(JSON.stringify({ support: page.counts.imageCoverage > 0.8 && page.counts.strokePaths === 0 && !page.paths.length ? "raster" : "vector", ...result }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
