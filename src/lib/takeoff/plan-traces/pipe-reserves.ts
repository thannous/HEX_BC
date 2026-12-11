import { z } from "zod";
import { NETWORK_CODES } from "../trade-keys";
import { PLAN_TRACE_LIMITS, planTracePointSchema } from "./contracts";
import { samePipePoints } from "./trace-pick";

const reserve = z.object({
  dn: z.int().positive(),
  network: z.enum(NETWORK_CODES),
  printed: z.number().finite().positive(),
  points: z.array(planTracePointSchema).min(2).max(PLAN_TRACE_LIMITS.points),
});
export type PipeReserve = z.infer<typeof reserve>;

export function readPipeReserves(key: string): PipeReserve[] {
  try {
    const saved = z
      .array(reserve)
      .safeParse(JSON.parse(localStorage.getItem(key) ?? "[]"));
    return saved.success ? saved.data : [];
  } catch {
    return [];
  }
}

export function keepPipeReserve(key: string, value: PipeReserve) {
  reserve.parse(value);
  const saved = readPipeReserves(key);
  if (
    !saved.some(
      (r) =>
        r.dn === value.dn &&
        r.network === value.network &&
        samePipePoints(r.points, value.points),
    )
  )
    saved.push(value);
  localStorage.setItem(key, JSON.stringify(saved));
  return saved;
}
