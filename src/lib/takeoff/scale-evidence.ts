import type { ReadingView } from "./drawing-view";
import { isTakeoffAreaUnit, isTakeoffLengthUnit } from "./units";

/** Retain small detail scales (1:2), excluding fitting sizes such as « 1/2 pouce ». */
const CITED_RATIO = /(?<![\d.,])1\s*[/:]\s*(\d+(?:[.,]\d+)?)(?!\d)/gu;
const drawingRatios = (evidence: string) =>
  [...evidence.replace(/\b1\s*\/\s*[2348]\s*(?:["″]|pouces?\b|inch(?:es)?\b)/giu, "").matchAll(CITED_RATIO)];

export function unverifiedLayoutMeasure(view: ReadingView | undefined, unit: string, evidence: string) {
  return view === "combined" && (isTakeoffLengthUnit(unit) || isTakeoffAreaUnit(unit)) && drawingRatios(evidence).length > 0;
}

export function citesOnlyRatio(evidence: string, scale: string) {
  const ratios = drawingRatios(evidence);
  return ratios.length > 0 && ratios.every(match => Number(match[1].replace(",", ".")) === Number(scale.slice(2)));
}
export const citedRatios = (evidence: string) => [...evidence.matchAll(CITED_RATIO)]
  .map((match) => Number(match[1].replace(",", "."))).filter((denominator) => denominator >= 5);
