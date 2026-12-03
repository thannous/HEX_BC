import { reportJsWeight } from "../src/test/js-weight";
import { readPerformanceBudgetConfig, runPerformanceBudgetCheck } from "../src/test/performance-budgets";

const buildDirectory = process.env.PERFORMANCE_BUILD_DIR?.trim() || ".next";

// Informative and never failing: the delta against main is printed before the ceilings, which alone can fail.
reportJsWeight({
  buildDirectory,
  budgets: readPerformanceBudgetConfig().budgets,
  environment: process.env,
  log: console.log,
});

const result = runPerformanceBudgetCheck({ buildDirectory });

result.measurements.forEach((measurement) => {
  console.log(
    `Performance budget passed for ${measurement.name}: ` +
      `${measurement.chunkCount} chunks, ` +
      `${measurement.gzipBytes}/${measurement.maxGzipBytes} gzip bytes.`
  );
});
