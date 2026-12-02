import fs from "node:fs";

import { runDependencyAuditGate } from "../src/test/dependency-audit";
import { dependencyAuditVerdict, resolveDependencyAuditScope } from "../src/test/dependency-audit-scope";

// Blocking when the PR/push (or local branch vs origin/main) changes a dependency or audit file,
// or when DEPENDENCY_AUDIT_STRICT=1 is set (e.g. check:release). Otherwise a red audit is a
// warning in CI (src/test/dependency-audit-scope.ts), and local runs skip the live registry
// call unless DEPENDENCY_AUDIT_ONLINE=1 or DEPENDENCY_AUDIT_STRICT=1 is set.
const scope = resolveDependencyAuditScope();
const isCiRun = Boolean(process.env.CI || process.env.DEPENDENCY_AUDIT_EVENT);
const skipLocalNetworkAudit = !scope.blocking && !isCiRun && process.env.DEPENDENCY_AUDIT_ONLINE !== "1";

if (skipLocalNetworkAudit) {
  console.log(`Dependency audit skipped locally (non-blocking): ${scope.reason}.`);
  process.exitCode = 0;
} else {
  let failure: string | null = null;
  try {
    const result = runDependencyAuditGate();
    console.log(
      `Dependency audit passed (${result.findings.length} blocking advisories, ${result.exceptedFindings.length} active exceptions).`
    );
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }

  const verdict = dependencyAuditVerdict(scope, failure);
  if (failure !== null) {
    if (verdict.exitCode === 0) {
      if (process.env.GITHUB_ACTIONS || process.env.DEPENDENCY_AUDIT_EVENT) {
        console.log(verdict.annotation);
      } else {
        console.warn(`Dependency audit warning (non-blocking):\n${failure}`);
      }
      console.log(`Not blocking: ${scope.reason}.`);
    } else {
      console.error(failure);
      console.error(`Blocking: ${scope.reason}.`);
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, verdict.summary);
  }
  process.exitCode = verdict.exitCode;
}
