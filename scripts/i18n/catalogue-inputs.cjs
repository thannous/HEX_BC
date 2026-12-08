// The single list of what feeds the interface catalogue. catalogue.cjs reads it to collect the
// French messages; scripts/ci-vitest-plan.mjs reads it, without node_modules, to run CATALOGUE_TEST
// on a pull request that touches any of these paths.
const SOURCE_DIRECTORIES = ["src/app", "src/components", "src/lib/navigation"];
const SOURCE_FILES = ["src/lib/affaires/sections.ts", "src/lib/assistant/page-tool-activity.ts", "src/lib/estimate-quality.ts", "src/lib/estimates/imposed-pu-copy.ts",
  "src/lib/takeoff/item-template-messages.ts", "src/lib/takeoff/launch-reason-copy.ts",
  // The hand measures' fixed sentences and refusals, translated where the screen shows them.
  "src/lib/takeoff/plan-traces/api-contracts.ts", "src/lib/takeoff/plan-traces/drawn-selection-rules.ts",
  "src/lib/takeoff/plan-traces/drawn-strokes.ts", "src/lib/takeoff/plan-traces/geometry.ts", "src/lib/takeoff/plan-traces/hand-measures.ts",
  "src/lib/takeoff/plan-traces/scale.ts", "src/lib/takeoff/plan-traces/values.ts"];
const LABEL_FILES = ["src/lib/takeoff/trade-quantity-labels.json"];
const CATALOGUE_DIRECTORY = "public/locales/ui";
const CATALOGUE_TEST = "src/components/i18n/ui-copy.test.ts";
const LOCALES = ["de", "en", "es", "hi", "it", "ja", "ko", "ms", "nl", "pl", "pt-BR", "ru", "ta", "vi", "zh-Hans"];

/** A TypeScript source the collection reads, as a path relative to one of SOURCE_DIRECTORIES. */
const isScannedSource = (entry) => /\.tsx?$/u.test(entry) && !/\.test\.|__tests__|fixtures/u.test(entry);

/** Whether a changed repository path (POSIX, relative to the root) can change the catalogue or its check. */
function isCatalogueInput(file) {
  if ([...SOURCE_FILES, ...LABEL_FILES, CATALOGUE_TEST].includes(file)) return true;
  if (file.startsWith("scripts/i18n/") || file.startsWith(CATALOGUE_DIRECTORY + "/")) return true;
  return SOURCE_DIRECTORIES.some((directory) => file.startsWith(directory + "/") && isScannedSource(file));
}

module.exports = {
  SOURCE_DIRECTORIES,
  SOURCE_FILES,
  LABEL_FILES,
  CATALOGUE_DIRECTORY,
  CATALOGUE_TEST,
  LOCALES,
  isScannedSource,
  isCatalogueInput,
};
