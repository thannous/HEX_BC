# MergeOne

For analysis, report findings. For changes, keep the owner's feedback in one
draft PR from first push. Get independent read-only review for money, access,
migrations, concurrency, public contracts and cross-module changes. Mark ready
after fixes, resolve threads, enable squash auto-merge and verify green checks
and merge into main. Report tooling gaps in the PR and handoff.

If you find a bug unrelated to the changes you’re making, mention it briefly and open a new issue to track it. Don’t stop to fix it.

Ask the owner before deployment, production activation, unrelated merges,
access or key changes, widening data access, deleting or overwriting shared
data, dropping columns or tables, new providers or spending. Apply reviewed
migrations after merge within those limits. Shared SQL writes need per-statement
approval. Shared tests need an explicit request and ARMY TesterArmy QA.
Use fictional data in public. Keep private feedback and customer evidence local.

Write UI copy in French. For local starts use port 3001 unless specified,
report the localhost URL and private login path. For small UI edits check
types, lint and focused tests, leaving journeys to CI except when defaults
change. Run affected journeys once before pushing those changes.
