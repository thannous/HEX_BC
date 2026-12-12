import { invoiceAmounts, type Flow, type Guarantee, type Job, type Plan } from "./plan";

export function after(day: string, days: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const sum = <T>(rows: readonly T[], value: (row: T) => number) =>
  rows.reduce((total, row) => total + value(row), 0);

export const posts = {
  labor: "Main-d’œuvre",
  purchases: "Achats",
  subcontract: "Sous-traitance",
  other: "Autres coûts",
};

export const postKeys = Object.keys(posts) as (keyof typeof posts)[];

export function margins(job: Job) {
  const budget = job.sales - sum(postKeys, (key) => job[key].budget);
  const forecast = job.sales - sum(postKeys, (key) => job[key].forecast);
  return { job, budget, forecast, delta: forecast - budget };
}

export function simulate(job: Job, pace: number, expense: number) {
  const p = job.production;
  if (!p || !Number.isFinite(pace) || pace <= 0 || !Number.isSafeInteger(expense) || expense < 0) return null;
  const current = p.delivered / p.spent;
  const hours = p.left / current - p.left / pace;
  const savings = Math.round(hours * p.hourlyCost);
  const gain = savings - expense;
  const revised = margins(job).forecast + gain;
  if (!Number.isSafeInteger(revised) || savings > job.labor.forecast || !Number.isSafeInteger(gain)) return null;
  return { current, hours, savings, gain, revised };
}

export function calculate(plan: Plan, delayedId?: string) {
  const { company: c } = plan;
  const jobs = plan.jobs.map(margins).sort((a, b) => a.delta - b.delta);
  const sales = sum(jobs, (j) => j.job.sales);
  const forecast = sum(jobs, (j) => j.forecast);
  const budget = sum(jobs, (j) => j.budget);
  const losses = jobs.filter((j) => j.delta < 0);
  const decline = -sum(losses, (j) => j.delta);
  const result = c.realized !== null && c.remaining !== null && c.closing ? c.realized + c.remaining : null;
  const change = c.capital !== null && c.previousCapital !== null ? c.capital - c.previousCapital : null;
  const load = c.signedHours !== null && c.capacity ? c.signedHours / c.capacity : null;
  const credits = plan.credits ?? [];
  const deductions = new Map<string, number>();
  for (const c of credits) deductions.set(c.invoiceId, (deductions.get(c.invoiceId) ?? 0) + c.value);
  const names = new Map(plan.jobs.map((j) => [j.id, j.name]));
  const invoices = plan.invoices.map((i) => {
    const amounts = invoiceAmounts(i);
    const credited = deductions.get(i.id) ?? 0;
    return {
      ...i,
      ...amounts,
      credited,
      name: (i.jobId && names.get(i.jobId)) || i.name,
      outstanding: amounts.outstanding - credited,
      overdue: i.state !== "draft" && i.due !== null && i.due < c.day,
    };
  });
  const issued = invoices.filter((i) => i.state !== "draft");
  const open = issued.filter((i) => i.outstanding > 0);
  const late = open.filter((i) => i.overdue);
  const drafts = invoices.filter((i) => i.state === "draft");
  const guarantees: Guarantee[] = [...plan.guarantees];
  for (const i of issued) {
    if (i.retained)
      guarantees.push({
        id: i.id,
        name: i.name,
        reference: i.reference,
        kind: "retention",
        value: i.retained,
        release: i.state === "dispute" && i.release !== "released" ? "blocked" : i.release,
        releaseDay: i.releaseDay,
      });
  }
  guarantees.sort((a, b) => (a.releaseDay ?? "z").localeCompare(b.releaseDay ?? "z"));
  const retained = guarantees.filter((g) => g.kind === "retention" && g.release !== "released");
  const bonds = guarantees.filter((g) => g.kind === "bond" && g.release !== "released");
  const expected = open.filter((i) => i.state === "issued" && i.expected && i.expected > c.day);
  const entries: Flow[] = [...plan.flows];
  for (const i of expected) {
    const day = i.expected!;
    entries.push({
      id: i.id,
      name: i.reference + " · " + i.name,
      value: i.outstanding,
      day: delayedId === i.id ? after(day, 14) : day,
    });
  }
  for (const g of retained) {
    if (g.release === "confirmed" && g.releaseDay) {
      entries.push({
        id: "retention-" + g.id,
        name: "Retenue · " + g.reference,
        value: g.value,
        day: g.releaseDay,
      });
    }
  }
  let balance = c.balance;
  const weeks = Array.from({ length: 13 }, (_, index) => {
    const start = after(c.day, index * 7);
    const day = after(start, 7);
    const movements = entries
      .filter((f) => f.day > start && f.day <= day)
      .sort((a, b) => a.day.localeCompare(b.day));
    const income = sum(movements, (f) => Math.max(f.value, 0));
    const expense = -sum(movements, (f) => Math.min(f.value, 0));
    const opening = balance;
    balance = balance === null ? null : balance + income - expense;
    return { day, opening, income, expense, balance, movements };
  });
  const lowest = weeks.reduce((a, b) => ((b.balance ?? Infinity) < (a.balance ?? Infinity) ? b : a));
  return {
    jobs,
    sales,
    forecast,
    budget,
    losses,
    decline,
    result,
    change,
    load,
    invoices,
    credits,
    issued,
    open,
    late,
    drafts,
    guarantees,
    retained,
    bonds,
    expected,
    weeks,
    lowest,
  };
}

export type Metrics = ReturnType<typeof calculate>;
