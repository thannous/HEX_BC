import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { countLegendSymbols, legendSymbolExamplesSchema } from "@/lib/takeoff/bench/count-pins/legend";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { isRasterExtraction } from "@/lib/takeoff/vectors/pipeline";

const { values } = parseArgs({ options: { pdf: { type: "string" }, examples: { type: "string" } } });

async function main() {
  if (!values.pdf || !values.examples) throw new Error("Usage: npm run takeoff:count-symbols -- --pdf <plan.pdf> --examples <legend.json>");
  const [pdf, raw] = await Promise.all([readFile(values.pdf), readFile(values.examples, "utf8")]);
  const examples = legendSymbolExamplesSchema.parse(JSON.parse(raw));
  const page = await extractVectorPage(pdf, examples.page, { includeFilledSymbols: true });
  if (isRasterExtraction(page)) {
    console.log(JSON.stringify({ support: "raster", page: page.page, abstained: true }, null, 2));
    return;
  }
  console.log(JSON.stringify({ support: "vector", ...countLegendSymbols(page, examples) }, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
