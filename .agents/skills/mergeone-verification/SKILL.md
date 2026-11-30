---
name: mergeone-verification
description: Run MergeOne locally, select checks for UI, code, database or performance changes, or qualify a release.
---

Browse with Turbopack and the canonical checkout's ignored local environment
for shared reads. Use the [local journey setup](../../../e2e/README.md#démarrer-un-parcours-local)
for credential isolation, the runner's temporary stack and the acknowledgement
for authorized shared writes. A stable uncommitted diff can qualify. For
shared fixtures, check [retention of test affaires](../../../supabase/README.md#données-de-test).

- **Documentation.** Check content, relative links and `git diff --check`
  for a [documentation-only change](../../../e2e/README.md#choisir-le-contrôle).
  Follow the required GitHub checks through merge.
- **Small visual changes.** Check the screen at affected viewports and run a
  scoped diff check. Before moving, renaming, hiding or removing a control,
  label, role or test ID, search the journeys. Use the code checks for a
  matching selector or a change to behavior, persistence, authorization, APIs
  or schema.
- **Code and journeys.** Iterate with `verify:fast`. Use
  `npm run e2e:army:reach -- --base <immediate-base>` on a code or journey PR
  to identify affected métré, calc-v3, development and changed extended
  journeys. Run the applicable selections it prints and choose affected
  Critical journeys separately. Stop the development loop and qualify the
  final sources with `e2e:army:local` for Critical and the corresponding
  [autonomous runners](../../../e2e/README.md#démarrer-un-parcours-local) for
  other suites. Assert affected amounts, persisted values, access rights or
  downloads.
- **Database and performance.** For SQL, RLS and migrations, use `db:ci:local`
  or the equivalent SQL/RLS checks already run by `supabase:types` on the same
  inputs. Write isolated tests before the fix for SQL/RLS, parsers, races,
  recovery or calculations a journey cannot expose reliably. Measure real inputs and the
  largest supported volumes against the [SQL statement budget](../../../docs/testing/large-estimate-statement-budget.md)
  and [browser measurements](../../../docs/testing/tester-army-performance.md).
  Fix over-budget writes.
- **Push and release.** Run `verify:pr` last on each code revision pushed,
  including review fixes. Release preparation adds `check:release` with blank
  shared credentials. Confirm required shared migrations before an authorized
  deployment.

Use [the evidence guide](../../../e2e/README.md#lire-une-preuve) to confirm the
tested revision, environment, selection and outcomes. The dev loop produces
`qualification: false`. A green PR check covers only the selected journeys.
For a timeout attributed to load, verify the files pass alone and rerun once
after load drops. Record security-scan dispositions in the
[remediation log](../../../docs/security-remediation-91386191.md).
