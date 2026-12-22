import { type Point, pointInRing, pointsToMetres, type Segment, segmentLength } from "@/lib/takeoff/vectors/geometry";

// The score of a reading against a reference, tube by tube (takeoff:bench:tubes). Pure: no file, no reader.
// Both sides are cut into samples of about SAMPLE_STEP_PT along their axes, each worth its share of metres; closer under
// a small tolerance, so that two samples of one tube cut two ways stay within it. A sample is matched with the samples
// of the other side within the tolerance and within ANGLE_TOLERANCE of its direction:
// - a real metre is right when one of them has its network and its diameter. Otherwise the nearest of its network
//   says why (no diameter, wrong diameter); without one it was read on another network or none, or not read at all;
// - a read metre is right when it finds its network and diameter in the reference, far when it finds no tube. A stroke
//   the reading leaves to a member (no network, or an extent to review) is no quantity: its metres stand apart, and a
//   real tube under it was read on no network.
// A line is a network × diameter of one sheet, as an estimate prices it: its total read against its real total,
// wherever its tubes lie. Networks the reference does not tell apart (`sameNetworks`) are one network throughout.

const SAMPLE_STEP_PT = 2;
const ANGLE_TOLERANCE = (12 * Math.PI) / 180;
/** Shorter lines are left out of the share of lines: a rounding moves them past any tolerance. */
const MIN_LINE_M = 1;

export type Tube = { network: string | null; dn: number | null; segment: Segment; /** Left to a member, not counted. */ review?: boolean };

/** What a sheet is worth. Every field adds up from one sheet to the next. In metres, but for the lines. */
export type TubeSummary = {
  real: number;
  read: number;
  /** Metres left to a member, not in `read`. */
  review: number;
  /** Real metres read as a tube, then on the right network. */
  found: number;
  right_network: number;
  /** Real metres, each in one of these five. */
  right: number;
  no_dn: number;
  wrong_dn: number;
  /** Read there on another network, or on none. */
  wrong_network: number;
  unread: number;
  /** Read metres of the right network and diameter, and those without a real tube nearby. */
  read_right: number;
  read_far: number;
  /** Lines of at least MIN_LINE_M in the reference, and those whose total is read within 5 % and 10 %. */
  lines: number;
  lines_5: number;
  lines_10: number;
};

export type TubeLine = { network: string; dn: number | null; real_m: number; read_m: number };
export type TubeScore = { summary: TubeSummary; lines: TubeLine[] };

type Sample = Point & { angle: number; metres: number; network: string | null; dn: number | null; review: boolean };
type Verdict = "right" | "no_dn" | "wrong_dn" | "wrong_network" | "unread";

function networkNames(sameNetworks: ReadonlyArray<readonly string[]>) {
  const names = new Map(sameNetworks.flatMap((codes) => codes.map((code) => [code, codes.join("/")] as const)));
  return (network: string | null) => (network === null ? null : names.get(network) ?? network);
}

function sampleTubes(tubes: readonly Tube[], denominator: number, step: number, name: (network: string | null) => string | null) {
  const samples: Sample[] = [];
  for (const { network, dn, segment, review = false } of tubes) {
    const length = segmentLength(segment);
    if (length === 0) continue;
    const count = Math.max(1, Math.round(length / step));
    const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0;
    const common = { angle: Math.atan2(dy, dx), metres: pointsToMetres(length / count, denominator), network: review ? null : name(network), dn, review: review || network === null };
    for (let index = 0; index < count; index += 1) {
      const share = (index + 0.5) / count;
      samples.push({ x: segment.x0 + share * dx, y: segment.y0 + share * dy, ...common });
    }
  }
  return samples;
}

/** Angle between two undirected lines. */
function angleBetween(left: number, right: number) {
  const turn = Math.abs(left - right) % Math.PI;
  return Math.min(turn, Math.PI - turn);
}

/** What the samples of one side say of a sample of the other. */
function judge(others: readonly Sample[], tolerance: number) {
  const cellOf = (value: number) => Math.floor(value / tolerance);
  const cells = new Map<string, Sample[]>();
  for (const sample of others) {
    const key = `${cellOf(sample.x)},${cellOf(sample.y)}`;
    const cell = cells.get(key);
    if (cell) cell.push(sample);
    else cells.set(key, [sample]);
  }
  return (sample: Sample): Verdict => {
    let verdict: Verdict = "unread";
    let nearest = Infinity;
    for (let column = cellOf(sample.x) - 1; column <= cellOf(sample.x) + 1; column += 1) {
      for (let row = cellOf(sample.y) - 1; row <= cellOf(sample.y) + 1; row += 1) {
        for (const other of cells.get(`${column},${row}`) ?? []) {
          const gap = Math.hypot(other.x - sample.x, other.y - sample.y);
          if (gap > tolerance || angleBetween(other.angle, sample.angle) > ANGLE_TOLERANCE) continue;
          if (sample.network === null || other.network !== sample.network) {
            if (verdict === "unread") verdict = "wrong_network";
          } else if (other.dn === sample.dn) {
            return "right";
          } else if (gap < nearest) {
            nearest = gap;
            verdict = other.dn === null ? "no_dn" : "wrong_dn";
          }
        }
      }
    }
    return verdict;
  };
}

export function scoreTubes(input: {
  truth: readonly Tube[];
  read: readonly Tube[];
  denominator: number;
  tolerance: number;
  sameNetworks: ReadonlyArray<readonly string[]>;
  /** The surveyed polygon: metres are counted inside it only, but may be matched with a tube just across its edge. */
  zone?: ReadonlyArray<readonly [number, number]>;
}): TubeScore {
  const name = networkNames(input.sameNetworks);
  const step = Math.min(SAMPLE_STEP_PT, input.tolerance / 2);
  const truth = sampleTubes(input.truth, input.denominator, step, name);
  const read = sampleTubes(input.read, input.denominator, step, name);
  const ring = input.zone?.flat();
  const counted = (sample: Sample) => !ring || pointInRing(sample, ring, 0, ring.length / 2);

  const real = { right: 0, no_dn: 0, wrong_dn: 0, wrong_network: 0, unread: 0 } satisfies Record<Verdict, number>;
  const readAs = { ...real };
  const byLine = new Map<string, TubeLine>();
  const addToLine = (sample: Sample, side: "real_m" | "read_m") => {
    if (sample.network === null) return;
    const key = `${sample.network} ${sample.dn}`;
    const line = byLine.get(key) ?? { network: sample.network, dn: sample.dn, real_m: 0, read_m: 0 };
    line[side] += sample.metres;
    byLine.set(key, line);
  };
  const inReading = judge(read, input.tolerance), inTruth = judge(truth, input.tolerance);
  let review = 0;
  for (const sample of truth.filter(counted)) {
    real[inReading(sample)] += sample.metres;
    addToLine(sample, "real_m");
  }
  for (const sample of read.filter(counted)) {
    if (sample.review) {
      review += sample.metres;
      continue;
    }
    readAs[inTruth(sample)] += sample.metres;
    addToLine(sample, "read_m");
  }

  const lines = [...byLine.values()].sort((left, right) => right.real_m - left.real_m || right.read_m - left.read_m);
  const judged = lines.filter((line) => line.real_m >= MIN_LINE_M);
  const within = (share: number) => judged.filter((line) => Math.abs(line.read_m - line.real_m) <= share * line.real_m).length;
  const total = (metres: Record<Verdict, number>) => Object.values(metres).reduce((sum, value) => sum + value, 0);
  const rightNetwork = real.right + real.no_dn + real.wrong_dn;
  return {
    summary: {
      real: total(real), read: total(readAs), review, found: rightNetwork + real.wrong_network, right_network: rightNetwork, ...real,
      read_right: readAs.right, read_far: readAs.unread,
      lines: judged.length, lines_5: within(0.05), lines_10: within(0.1),
    },
    lines,
  };
}

export function sumTubeSummaries(summaries: readonly TubeSummary[]): TubeSummary {
  const total: TubeSummary = { real: 0, read: 0, review: 0, found: 0, right_network: 0, right: 0, no_dn: 0, wrong_dn: 0, wrong_network: 0, unread: 0,
    read_right: 0, read_far: 0, lines: 0, lines_5: 0, lines_10: 0 };
  for (const summary of summaries) for (const field of Object.keys(total) as Array<keyof TubeSummary>) total[field] += summary[field];
  return total;
}
