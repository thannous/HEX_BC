// The exact (Clopper–Pearson) interval of a proportion of `successes` among `trials` (TI-749): the proportions under
// which the count observed, or a more extreme one on either side, keeps a probability of at least (1 − level) / 2.
// No normal approximation: with no error among 20 keys, the upper bound at 95 % is 1 − 0.025^(1/20) ≈ 0.1684. It treats
// the trials as independent: the caller says when they are not (keys of one plan).

function logFactorials(n: number) {
  const values = new Float64Array(n + 1);
  for (let index = 2; index <= n; index += 1) values[index] = values[index - 1] + Math.log(index);
  return values;
}

/** P(X ≤ k) for X binomial (n, p). */
function binomialCdf(k: number, n: number, p: number, logFactorial: Float64Array) {
  if (k < 0) return 0;
  if (k >= n || p <= 0) return 1;
  if (p >= 1) return 0;
  let total = 0;
  for (let index = 0; index <= k; index += 1) {
    total += Math.exp(logFactorial[n] - logFactorial[index] - logFactorial[n - index] + index * Math.log(p) + (n - index) * Math.log1p(-p));
  }
  return Math.min(1, total);
}

/** The p in [low, high] where a decreasing function of p crosses `target`, by bisection. */
function solveDecreasing(f: (p: number) => number, target: number, low: number, high: number) {
  for (let step = 0; step < 100; step += 1) {
    const middle = (low + high) / 2;
    if (f(middle) > target) low = middle;
    else high = middle;
  }
  return (low + high) / 2;
}

/** The exact interval of successes / trials at `level` (0.95 by default); null without a trial. */
export function clopperPearson(successes: number, trials: number, level = 0.95): [number, number] | null {
  if (!Number.isInteger(trials) || trials <= 0) return null;
  if (!Number.isInteger(successes) || successes < 0 || successes > trials) throw new Error(`${successes} successes among ${trials} trials.`);
  const tail = (1 - level) / 2;
  const logFactorial = logFactorials(trials);
  const ratio = successes / trials;
  // The upper bound: P(X ≤ successes) falls to the tail; the lower: P(X ≥ successes) falls to it, P(X ≤ successes − 1) rises to 1 − tail.
  const upper = successes === trials ? 1 : solveDecreasing((p) => binomialCdf(successes, trials, p, logFactorial), tail, ratio, 1);
  const lower = successes === 0 ? 0 : solveDecreasing((p) => binomialCdf(successes - 1, trials, p, logFactorial), 1 - tail, 0, ratio);
  return [lower, upper];
}
