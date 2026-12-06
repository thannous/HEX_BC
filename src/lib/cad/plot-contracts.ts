/** `maxSheetMm` is the longest side a PDF page can have (14 400 points). */
export const CAD_PLOT_LIMITS = { maxTexts: 40_000, maxBytes: 50 * 1024 * 1024, maxSheetMm: 5080 };

export type CadPlotErrorReason = "truncated" | "unknown_unit" | "invalid_denominator" | "empty" | "does_not_fit" | "too_large" | "unsupported_layout" | "layout_limit";

export class CadPlotError extends Error {
  constructor(readonly reason: CadPlotErrorReason) {
    super(`CAD plot refused: ${reason}`);
    this.name = "CadPlotError";
  }
}

export type CadPlotOptions = {
  /** One native paper tab per PDF page, in the file's tab order. */
  layouts?: string[];
  /** Layers plotted, by layer index; the layers the file shows when left out. */
  shown?: readonly boolean[];
  /** Unit picked by the user; the unit of the file when left out. */
  metresPerUnit?: number | null;
  /** Scale asked for, 50 for 1/50. */
  denominator?: number;
  title?: string;
  /** Date written in the file; none when left out, so that a drawing always gives the same file. */
  date?: Date;
  limits?: Partial<typeof CAD_PLOT_LIMITS>;
};

export type CadPlot = {
  bytes: Uint8Array;
  denominator: number | null;
  /** Where the scale comes from: asked for, announced by a text of the drawing, or the first that fits A0. */
  scaleSource: "requested" | "drawing" | "fit" | "layout";
  layoutPages?: { name: string; sheet: [number, number]; scales: number[] }[];
  /** Scales the texts of the drawing announce and the plot does not follow: the métré will ask which one holds. */
  otherScales: number[];
  sheet_mm: [number, number];
  /** Names of the layers plotted, each a layer of the PDF. */
  layers: string[];
  paths: number;
  texts: number;
  omitted: { hatches: number; texts: number };
};
