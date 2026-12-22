import { describe, expect, it } from "vitest";

import { scoreTubes, sumTubeSummaries, type Tube } from "@/lib/takeoff/bench/tube-score";

// The score of takeoff:bench:tubes on invented tubes. At 1/50, SCALE points of paper are one metre on site.

const SCALE = 1000 / 50 / (25.4 / 72);

/** A straight tube, in metres on site. */
function tube(network: string | null, dn: number | null, [x0, y0, x1, y1]: [number, number, number, number]): Tube {
  return { network, dn, segment: { x0: x0 * SCALE, y0: y0 * SCALE, x1: x1 * SCALE, y1: y1 * SCALE } };
}

function score(truth: Tube[], read: Tube[], options: Partial<Parameters<typeof scoreTubes>[0]> = {}) {
  return scoreTubes({ truth, read, denominator: 50, tolerance: 6, sameNetworks: [], ...options });
}

describe("the tube score of the takeoff bench", () => {
  it("gives every metre to a reading that is the reference, however its tubes are cut", () => {
    const truth = [tube("EF", 22, [0, 0, 10, 0]), tube("EU", 100, [0, 2, 0, 6])];
    const read = [tube("EF", 22, [10, 0, 6, 0]), tube("EF", 22, [0, 0, 6, 0]), tube("EU", 100, [0, 6, 0, 2])];
    const { summary, lines } = score(truth, read);
    expect(summary.real).toBeCloseTo(14);
    expect(summary.right).toBeCloseTo(14);
    expect(summary.read_right).toBeCloseTo(14);
    expect(summary).toMatchObject({ no_dn: 0, wrong_dn: 0, wrong_network: 0, unread: 0, read_far: 0, lines: 2, lines_5: 2, lines_10: 2 });
    expect(lines.map(({ network, dn }) => `${network} ${dn}`)).toEqual(["EF 22", "EU 100"]);
    // The smallest tolerance a reference may ask for.
    const cut = [0.02, 0.05, 0.3, 4.21, 7.777, 10].map((to, index, ends) => tube("EF", 22, [index ? ends[index - 1] : 0, 0, to, 0]));
    expect(score(truth.slice(0, 1), cut, { tolerance: 0.25 }).summary).toMatchObject({ right: expect.closeTo(10), read_right: expect.closeTo(10) });
  });

  it("puts each real metre in one of right, no diameter, wrong diameter, wrong or no network, unread", () => {
    const truth = [0, 1, 2, 3, 4, 5].map((row) => tube("EF", 22, [0, row, 1 + row, row]));
    const read = [
      tube("EF", 22, [0, 0, 1, 0]), tube("EF", null, [0, 1, 2, 1]), tube("EF", 28, [0, 2, 3, 2]), tube("ECS", 22, [0, 3, 4, 3]), tube(null, 22, [0, 4, 5, 4]),
      // Far from any real tube.
      tube("EF", 22, [0, 8, 7, 8]),
    ];
    const { summary } = score(truth, read);
    expect(summary.right).toBeCloseTo(1);
    expect(summary.no_dn).toBeCloseTo(2);
    expect(summary.wrong_dn).toBeCloseTo(3);
    expect(summary.wrong_network).toBeCloseTo(4 + 5);
    expect(summary.unread).toBeCloseTo(6);
    expect(summary.right_network).toBeCloseTo(1 + 2 + 3);
    expect(summary.found).toBeCloseTo(15);
    expect(summary.real).toBeCloseTo(21);
    expect(summary.read_right).toBeCloseTo(1);
    expect(summary.read_far).toBeCloseTo(7);
    expect([summary.read, summary.review]).toEqual([expect.closeTo(1 + 2 + 3 + 4 + 7), expect.closeTo(5)]);
  });

  it("counts no metre the reading leaves to a member, whatever network and diameter it proposes", () => {
    const { summary, lines } = score([tube("EF", 22, [0, 0, 10, 0])], [{ ...tube("EF", 22, [0, 0, 10, 0]), review: true }]);
    expect(summary).toMatchObject({ right: 0, read: 0, read_right: 0, wrong_network: expect.closeTo(10), review: expect.closeTo(10), lines: 1, lines_10: 0 });
    expect(lines).toEqual([{ network: "EF", dn: 22, real_m: expect.closeTo(10), read_m: 0 }]);
  });

  it("finds the right tube among parallel ones, and otherwise names the nearest of its network", () => {
    const near = 2 / SCALE, far = 5 / SCALE;
    const truth = [tube("EF", 22, [0, 0, 10, 0])];
    expect(score(truth, [tube("EF", 28, [0, near, 10, near]), tube("EF", 22, [0, far, 10, far])]).summary.right).toBeCloseTo(10);
    expect(score(truth, [tube("EF", null, [0, near, 10, near]), tube("EF", 28, [0, far, 10, far])]).summary.no_dn).toBeCloseTo(10);
    expect(score(truth, [tube("EF", 28, [0, near, 10, near]), tube("EF", null, [0, far, 10, far])]).summary.wrong_dn).toBeCloseTo(10);
  });

  it("matches neither past the tolerance nor across the direction of the tube", () => {
    const truth = [tube("EF", 22, [0, 0, 10, 0])];
    const aside = 8 / SCALE;
    expect(score(truth, [tube("EF", 22, [0, aside, 10, aside])]).summary.unread).toBeCloseTo(10);
    expect(score(truth, [tube("EF", 22, [0, aside, 10, aside])], { tolerance: 10 }).summary.right).toBeCloseTo(10);
    // A tube crossing it at a right angle says nothing of it.
    expect(score(truth, [tube("EF", 22, [5, -5, 5, 5])]).summary.unread).toBeCloseTo(10);
  });

  it("takes networks for one another only where the reference says so", () => {
    const truth = [tube("EU", 100, [0, 0, 6, 0]), tube("EV", 100, [0, 2, 4, 2])];
    const read = [tube("EUV", 100, [0, 0, 6, 0]), tube("EUV", 100, [0, 2, 4, 2])];
    expect(score(truth, read).summary).toMatchObject({ right: 0, lines: 2, lines_10: 0 });
    const same = score(truth, read, { sameNetworks: [["EU", "EV", "EUV"], ["ECS", "RECS"]] });
    expect(same.summary.right).toBeCloseTo(10);
    expect(same.lines).toHaveLength(1);
    expect(same.lines[0]).toMatchObject({ network: "EU/EV/EUV", dn: 100 });
  });

  it("counts a tube whose size the plan does not print as right only when none is read", () => {
    const truth = [tube("EF", null, [0, 0, 10, 0])];
    expect(score(truth, [tube("EF", null, [0, 0, 10, 0])]).summary.right).toBeCloseTo(10);
    expect(score(truth, [tube("EF", 22, [0, 0, 10, 0])]).summary.wrong_dn).toBeCloseTo(10);
  });

  it("counts nothing outside the surveyed zone, on either side", () => {
    const zone = [[0, -1], [4, -1], [4, 1], [0, 1]].map(([x, y]) => [x * SCALE, y * SCALE] as const);
    const read = [tube("EF", 22, [0, 0, 10, 0]), tube("ECS", 16, [0, 5, 10, 5])];
    const { summary, lines } = score([tube("EF", 22, [0, 0, 4, 0])], read, { zone });
    expect(summary.real).toBeCloseTo(4);
    expect(summary.read).toBeCloseTo(4, 1);
    expect(summary).toMatchObject({ read_far: 0, lines: 1, lines_5: 1 });
    expect(lines).toHaveLength(1);
  });

  it("judges a line on its total, from 1 m, at 5 % and 10 %", () => {
    const truth = [tube("EF", 22, [0, 0, 10, 0]), tube("EF", 28, [0, 2, 10, 2]), tube("EF", 35, [0, 4, 10, 4]), tube("EF", 42, [0, 6, 0.8, 6])];
    // The total counts wherever the line is read: here far from its tube.
    const read = [tube("EF", 22, [0, 20, 10.4, 20]), tube("EF", 28, [0, 2, 9.2, 2]), tube("EF", 35, [0, 4, 8, 4]), tube("EF", 42, [0, 6, 0.8, 6])];
    expect(score(truth, read).summary).toMatchObject({ lines: 3, lines_5: 1, lines_10: 2 });
  });

  it("adds sheets up, each line staying the line of its sheet", () => {
    const short = score([tube("EF", 22, [0, 0, 10, 0])], [tube("EF", 22, [0, 0, 5, 0])]).summary;
    const long = score([tube("EF", 22, [0, 0, 10, 0])], [tube("EF", 22, [0, 0, 10, 0]), tube("EF", 22, [0, 3, 5, 3])]).summary;
    const total = sumTubeSummaries([short, long]);
    expect(total.real).toBeCloseTo(20);
    // 15 m read of 20 on the two sheets, but neither line is right on its own sheet.
    expect(total).toMatchObject({ lines: 2, lines_10: 0 });
    expect(sumTubeSummaries([]).real).toBe(0);
  });
});
