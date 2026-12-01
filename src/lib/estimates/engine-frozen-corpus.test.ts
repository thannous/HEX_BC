import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  computeFrozenCorpusOutput,
  describeFrozenCorpusCoverage,
  extractFrozenCorpusCaseLines,
  fingerprintFrozenCorpusLines,
  FROZEN_CORPUS_CASES_PER_ENGINE,
  FROZEN_CORPUS_COLUMNS,
  FROZEN_CORPUS_FORMAT,
  FROZEN_CORPUS_PATH,
  serializeFrozenCorpusCase,
  type FrozenCorpusCoverage,
  type FrozenCorpusFile,
} from "../../../scripts/engine-v3/frozen-corpus";

// Couverture contractuelle minimale, par moteur. Elle décrit ce que le corpus doit continuer à
// exercer ; une fixture qui ne la tient plus n'est plus une preuve de I1.
const MINIMUM_COVERAGE_PER_ENGINE: FrozenCorpusCoverage = {
  "amount:capped": 2,
  "coefficient:global": 50,
  "discount:cascade": 50,
  "discount:fixed": 50,
  "discount:fixedCapped": 5,
  "discount:none": 50,
  "discount:percent": 50,
  "discount:simpleStep": 50,
  "labor:split": 50,
  "labor:splitPayloadIgnored": 10,
  "margin:tierAboveFirst": 10,
  "margin:tieredDefault": 15,
  "margin:tieredTenant": 30,
  "quantity:decimal": 150,
  "rounding:adjusted": 50,
  "rounding:down": 50,
  "rounding:nearest": 50,
  "rounding:up": 50,
  "structure:empty": 1,
  "structure:nested": 30,
  "structure:rootLines": 30,
  "vat:multiRate": 50,
  "vat:reverseCharge": 30,
};

const fixtureText = readFileSync(path.resolve(process.cwd(), FROZEN_CORPUS_PATH), "utf8");
const corpus = JSON.parse(fixtureText) as FrozenCorpusFile;
const storedLines = extractFrozenCorpusCaseLines(fixtureText);

describe("corpus figé du moteur 1", () => {
  it("recalcule les 300 devis au centime près, à l'octet près", () => {
    expect(corpus.format).toBe(FROZEN_CORPUS_FORMAT);
    expect(corpus.columns).toEqual(FROZEN_CORPUS_COLUMNS);
    expect(storedLines).toHaveLength(corpus.cases.length);

    const mismatches: Array<{ id: string; stored: unknown; recomputed: unknown }> = [];
    const recomputedLines = corpus.cases.map((storedCase, index) => {
      const line = serializeFrozenCorpusCase({
        id: storedCase.id,
        engine: storedCase.engine,
        input: storedCase.input,
        output: computeFrozenCorpusOutput(storedCase.engine, storedCase.input),
      });
      if (line !== storedLines[index]) {
        mismatches.push({
          id: storedCase.id,
          stored: JSON.parse(storedLines[index]).output,
          recomputed: JSON.parse(line).output,
        });
      }
      return line;
    });

    // Le premier écart est déplié pour que le diff de Vitest montre le champ fautif.
    expect(mismatches[0]?.recomputed).toEqual(mismatches[0]?.stored);
    expect(mismatches.map((mismatch) => mismatch.id)).toEqual([]);
    expect(fingerprintFrozenCorpusLines(recomputedLines)).toBe(corpus.fingerprint);
  });

  it("garde 300 devis par moteur et la couverture contractuelle", () => {
    const engines = corpus.cases.map((storedCase) => storedCase.engine);
    expect(engines.filter((engine) => engine === 1)).toHaveLength(
      FROZEN_CORPUS_CASES_PER_ENGINE
    );
    expect(new Set(corpus.cases.map((storedCase) => storedCase.id)).size).toBe(
      corpus.cases.length
    );

    const coverage = describeFrozenCorpusCoverage(corpus.cases);
    expect(coverage).toEqual(corpus.coverage);
    const belowMinimum = (["v1"] as const).flatMap((engine) =>
      Object.entries(MINIMUM_COVERAGE_PER_ENGINE)
        .filter(([feature, minimum]) => (coverage[engine][feature] ?? 0) < minimum)
        .map(([feature, minimum]) =>
          `${engine} ${feature}: ${coverage[engine][feature] ?? 0} < ${minimum}`
        )
    );
    expect(belowMinimum).toEqual([]);
  });
});
