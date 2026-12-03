## Purpose and change

Describe the observable result and link the issue or lot when one exists.

## Risk and scope

- Affected journey and concrete failure to prevent:
- Sensitive boundaries or consumers affected (calculation version/rounding, auth/RLS, persistence, exports, migrations, OpenAPI, CI/publication):
- Poids JS : +N kB, pourquoi (only when `check:performance` reports a page grown by 10 kB gzip or more vs main):

## Validation

- Tested source revision, local changes and build/environment:
- Local checks run and outcomes:
- Affected TesterArmy journey, exact expected/actual result and existing evidence path (or why no runtime journey is affected):
- Remaining failures, skipped/blocked cases and platform/backend limits:

GitHub `quality-gate` provides the full PR code check. Record the affected
TesterArmy, SQL and RLS outcomes when applicable. For a UI change, name
the screen and viewport checked, in words: a pull request carries no
screenshots. Anonymous or simulated evidence does not qualify authenticated
business or real backend behavior.

## Review

- Independent findings and their disposition, when `AGENTS.md` (« Review and delivery ») requires a reviewer; otherwise "none needed":
- Corrections rechecked against the final diff and affected journeys:

## Delivery and recovery

State migration/environment prerequisites and the applicable recovery action.
Use `npm run check:release` when preparing publication.
Keep publication separate from this PR; a code revert does not undo data changes.
