import { STROKE_UNITS } from "@/lib/takeoff/vectors/review-questions-contracts";

/**
 * A question's strokes over the sheet: everything else is paled, but for a band along them (`clear`) where the plan's own ink
 * stays whole, so that the labels that name them are read; a halo, then a thin line in the pen's own colour, laid as ink is
 * (multiplied). Drawn in the strokes' own units and stretched to the sheet, so a zoom never writes the path again.
 */
export function QuestionStrokesLayer({ at, colour, width, clear, label, size }: Readonly<{
  at: readonly number[]; colour: string; width: number; clear: number; label: string; size: { width: number; height: number };
}>) {
  let path = "";
  for (let index = 0; index + 3 < at.length; index += 4) path += `M${at[index]} ${at[index + 1]}L${at[index + 2]} ${at[index + 3]}`;
  const line = { d: path, fill: "none", strokeLinecap: "round", strokeLinejoin: "round", vectorEffect: "non-scaling-stroke" } as const;
  const sheet = { width: size.width, height: size.height, viewBox: `0 0 ${STROKE_UNITS} ${STROKE_UNITS}`, preserveAspectRatio: "none" } as const;
  return <>
    {/* Screened, a grey pales what is under it and black leaves it as it is. */}
    <svg {...sheet} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 mix-blend-screen">
      <rect width={STROKE_UNITS} height={STROKE_UNITS} fill="gray" />
      <path {...line} stroke="black" strokeWidth={clear} />
    </svg>
    <svg {...sheet} role="img" aria-label={label} data-question-strokes="" className="pointer-events-none absolute left-0 top-0 overflow-visible mix-blend-multiply">
      <path {...line} stroke="var(--brand-accent)" strokeOpacity={0.16} strokeWidth={width + 8} />
      <path {...line} stroke={colour} strokeOpacity={0.7} strokeWidth={width} />
    </svg>
  </>;
}
