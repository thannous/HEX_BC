import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { isTakeoffAreaUnit, isTakeoffCountUnit, isTakeoffLengthUnit, toUnitToken } from "./units";

/** Reading printed values alone remains available. A mixed order controls only the dimensions requested. */
export function checksWrittenQuantities(objective: unknown, expectedUnit?: string | null) {
  if (!Array.isArray(objective) || !objective.includes("extract_quantities")) return false;
  const unit = normalizeMeasurementUnit(expectedUnit).unitCode ?? expectedUnit;
  if (!unit) return objective.some(value => ["count", "measure_length", "measure_area"].includes(value));
  if (isTakeoffCountUnit(unit)) return objective.includes("count");
  if (isTakeoffLengthUnit(unit)) return objective.includes("measure_length");
  return isTakeoffAreaUnit(unit) && objective.includes("measure_area");
}

export function writtenMethod(method: string | null) {
  return method === "annotation" || method === "table_reading";
}

/** Aliases only. A set, a batch and a piece are three different units. */
export function checkUnit(raw: string) {
  const code = normalizeMeasurementUnit(raw).unitCode;
  if (code) return code;
  const token = toUnitToken(raw);
  return isTakeoffCountUnit(raw) && token !== "lot" ? "u" : token || null;
}
