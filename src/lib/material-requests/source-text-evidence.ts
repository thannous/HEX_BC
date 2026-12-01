import { z } from "zod";

import { hasMaterialRequestTextAlternatives } from "./source-text";

export const MATERIAL_REQUEST_TEXT_AI_MAX_LINES = 16;

const limits = { product_type: 200, dimension: 80, material: 120, material_precision: 120, reference: 120 } as const;

export const materialRequestTextAnswerSchema = z.object({
  lines: z.array(z.object({
    index: z.number().int().min(0).max(MATERIAL_REQUEST_TEXT_AI_MAX_LINES - 1),
    product_type: z.string().max(limits.product_type).nullable(),
    dimension: z.string().max(limits.dimension).nullable(),
    material: z.string().max(limits.material).nullable(),
    material_precision: z.string().max(limits.material_precision).nullable(),
    reference: z.string().max(limits.reference).nullable(),
  }).strict()).max(MATERIAL_REQUEST_TEXT_AI_MAX_LINES),
}).strict();

type TextAnswer = z.infer<typeof materialRequestTextAnswerSchema>;
type Field = keyof typeof limits;

function normalized(value: string) {
  return value.trim().replace(/\s+/g, " ").toLocaleLowerCase("fr");
}

/** Refuse substrings of other words or numbers as evidence. */
function hasExactSpan(source: string, value: string) {
  const clean = normalized(source);
  const fragment = normalized(value);
  let from = clean.indexOf(fragment);
  while (fragment && from !== -1) {
    if (!/[\p{L}\d]$/u.test(clean.slice(0, from))
      && !/^[\p{L}\d]/u.test(clean.slice(from + fragment.length))) return true;
    from = clean.indexOf(fragment, from + 1);
  }
  return false;
}

/** Nothing from a different row, and no quantities or units from model output. */
export function readMaterialRequestTextEvidence(sources: readonly string[], answer: TextAnswer): Partial<Record<Field, string>>[] {
  return sources.map((source, index) => {
    const matches = answer.lines.filter((entry) => entry.index === index);
    if (matches.length !== 1 || hasMaterialRequestTextAlternatives(source)
      || /(?:^|\s)éventuellement(?:\s|$)/iu.test(source)) return {};
    return Object.fromEntries((Object.keys(limits) as Field[]).flatMap((key) => {
      const value = matches[0][key]?.trim();
      if (!value || !hasExactSpan(source, value)) return [];
      if (key === "dimension" && !/^(?:DN\s*\d|Ø\s*\d|M\d|\d+\s*\/\s*\d)/iu.test(value)) return [];
      if (key === "product_type" && !/\p{L}/u.test(value)) return [];
      return [[key, value]];
    }));
  });
}
