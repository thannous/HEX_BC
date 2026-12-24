# MergeOne

Do what was asked. List other useful work at the end and leave it alone; for an
unrelated bug, open an issue too. For a question or an analysis, report findings
without changing code. Work from the original plan, image or screenshot and say
what does not match. Check what other agents and automatic reviewers claim
before acting on it.

## Checks

- Check types, lint and the tests of what you changed, once. The PR's CI is the
  full run: do not repeat it locally or re-run passing tests.
- Leave journeys to CI, except when defaults change: run the affected ones once
  before pushing.
- For a bug that is hard to reproduce, or a change to money, access, migrations
  or concurrency, check as much as you need to.
- Change a SQL function from its current text in `supabase/current/functions/`,
  never from an older migration unless its header says so, then read the diff
  `supabase:types` gives it.
- Benchmark only when the task is about performance: measure first, fix the
  biggest cause, keep a change only if it is clearly faster, give both times.
- Treat the first version of a screen or document as a draft: look at the real
  rendering, have a fresh agent critique it, then fix it. Two rounds at most.

## Delivery

Keep a task and the owner's feedback in one PR, draft from the first push. Get
an independent read-only review for money, access, migrations, concurrency and
public contracts. Then mark it ready, resolve threads, enable squash auto-merge
and follow it until it is merged into main.

## Owner's go

Ask the owner before deployment, production activation, unrelated merges,
access or key changes, widening data access, deleting or overwriting shared
data, dropping columns or tables, new providers or spending. Within those
limits, apply reviewed migrations after merge; any other shared SQL write needs
approval per statement. Shared tests need an explicit request and ARMY
TesterArmy QA. Use fictional data in public. Keep private feedback and customer
evidence local.

## Interface

Write UI copy in French. Keep screens uncluttered and usable on a tablet or a
laptop: little text, clear actions, no information shown twice. For local starts
use port 3001 unless specified, report the localhost URL and private login path.
