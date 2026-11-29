import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  collectHangDiagnostic, createLineLog, HANG_DIAGNOSTIC_FILE, HANG_DIAGNOSTIC_MAX_BYTES, scrubDiagnosticText, writeHangDiagnostic,
  type DiagnosticCommand,
} from "../../scripts/tester-army/hang-diagnostic";
import { redactOutput } from "../../scripts/tester-army/local-recipe-common.mjs";

// Fictional values shaped like the run's real secrets (issue #715): the stack's
// JWT keys, the database URL, the ARMY account and the recovery secret.
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.c2lnbmF0dXJlLW9mLWEtZmFrZS10b2tlbg";
const DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL = "army-ci-0b9a3c1e-5f0d-4b7e-9a51-2f3c4d5e6f70@example.test";
const PASSWORD = "Army-7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f-A1!";
const CRON = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";
const SECRETS = [JWT, DSN, EMAIL, PASSWORD, CRON, "hunter2-not-real", "s3cret-value", "sb_secret_fakeFAKEfake123"];

const directories: string[] = [];
function temporary(prefix: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

/** A checkout and a temporary directory as a journeys step stopped at its limit leaves them. */
function hungRun() {
  const root = temporary("army-hang-root-");
  const tempDirectory = temporary("army-hang-tmp-");
  const evidence = path.join(root, ".e2e/army/ci/2026-11-29T02-37-31-000Z-critical");
  fs.mkdirSync(evidence, { recursive: true });
  // An older folder of an earlier run in the same checkout is not the one read.
  fs.mkdirSync(path.join(root, ".e2e/army/ci/2026-11-28T10-00-00-000Z-critical"));
  fs.writeFileSync(path.join(root, ".e2e/army/ci/2026-11-28T10-00-00-000Z-critical/database.log"), "older run\n");
  fs.writeFileSync(path.join(evidence, "database.log"), [
    "Local Supabase stack started.", "Local database reset completed in 9.4 s.", "Application validation started.",
  ].join("\n"));
  fs.writeFileSync(path.join(evidence, "journeys-critical.log"), [
    ...Array.from({ length: 150 }, (_, index) => `  ✓ ${index + 1} e2e/army/critical/journey-${index}.e2e.ts passed (2.1s)`),
    `  calling API with Authorization: Bearer ${JWT}`,
    `  login ${EMAIL} password=${PASSWORD}`,
    "  … e2e/army/local/chatgpt-local-decisions.e2e.ts › waits for the decision",
  ].join("\n"));
  fs.mkdirSync(path.join(root, ".e2e/army/critical/results/estimate-integrity-keeps-the-totals"), { recursive: true });
  fs.writeFileSync(path.join(root, ".e2e/army/critical/results/estimate-integrity-keeps-the-totals/result.json"), "{}");
  const stackLogs = path.join(tempDirectory, "miaouffrage-supabase-ci-abc123/supabase/.temp/logs");
  fs.mkdirSync(stackLogs, { recursive: true });
  fs.writeFileSync(path.join(stackLogs, "postgres.log"), [
    "LOG:  database system is ready to accept connections",
    "LOG:  statement: ALTER ROLE authenticator PASSWORD 'hunter2-not-real'",
    `LOG:  connection from ${DSN}`,
    "LOG:  process 4242 still waiting for ShareLock on transaction 991 after 1000.123 ms",
  ].join("\n"));
  return { root, tempDirectory, evidence };
}

const commands: DiagnosticCommand = (command, args) => {
  if (command === "ps") {
    return [
      "    PID    PPID ELAPSED %CPU   RSS STAT COMMAND",
      "      1       0    2400  0.0  9000 Ss   /sbin/init",
      `   5120    5000    2300 98.0 812000 Rl  node scripts/run-tester-army.mjs critical --password=s3cret-value --key ${JWT}`,
      `   5200    5120    2290  0.0 40000 S    psql ${DSN} -c select 1`,
      `   5300    5120    2280  1.0 50000 S    next-server SUPABASE_SERVICE_ROLE_KEY=sb_secret_fakeFAKEfake123 CRON_SECRET=${CRON}`,
      ...Array.from({ length: 400 }, (_, index) => `   ${6000 + index}    5120      10  0.0  1000 S    chromium --type=renderer ${"x".repeat(400)}`),
    ].join("\n");
  }
  if (command === "free") return "              total        used        free\nMem:          15995       15200         120\nSwap:          4095        4095           0\n";
  if (command === "ss") return "State  Recv-Q Send-Q Local Address:Port\nLISTEN 0      511    127.0.0.1:54321\n";
  if (command === "sudo") return "[Sat Nov 29 03:20:00 2026] Out of memory: Killed process 5300 (next-server)\n[Sat Nov 29 03:20:01 2026] eth0: link up\n";
  if (command === "cat") return `${args[0]}: some avg10=12.50 avg60=8.00\n`;
  return `${command} output\n`;
};

describe("diagnostic of a journeys step that left no evidence (issue #715)", () => {
  it("records processes, ports, memory, kernel lines and the logs written so far, without any secret", () => {
    const { root, tempDirectory } = hungRun();
    const out = path.join(temporary("army-hang-out-"), "army-hang-diagnostic");
    const file = writeHangDiagnostic({ root, tempDirectory, run: commands, out, now: new Date("2026-11-29T03:15:30Z") });
    expect(file).toBe(path.join(out, HANG_DIAGNOSTIC_FILE));
    const text = fs.readFileSync(file, "utf8");

    for (const section of ["## Load and uptime", "## Memory (MiB)", "## Disk", "## Processes", "## Listening TCP ports",
      "## Kernel: out-of-memory and hung-task lines", "## Runner evidence folder .e2e/army/ci/2026-11-29T02-37-31-000Z-critical",
      "## Runner logs, last lines", "## TesterArmy results so far", "## Native stack logs, last lines"]) {
      expect(text).toContain(section);
    }
    expect(text).toContain("Captured at 2026-11-29T03:15:30.000Z");
    // What a reader needs: the stuck command, the memory, the OOM kill, the last journey and the stack's last lines.
    expect(text).toContain("node scripts/run-tester-army.mjs critical");
    expect(text).toContain("Swap:          4095        4095");
    expect(text).toContain("Out of memory: Killed process 5300 (next-server)");
    expect(text).not.toContain("eth0: link up");
    expect(text).toContain("127.0.0.1:54321");
    expect(text).toContain("chatgpt-local-decisions.e2e.ts › waits for the decision");
    expect(text).toContain("journey-149.e2e.ts passed");
    expect(text).toContain("Local database reset completed in 9.4 s.");
    expect(text).not.toContain("older run");
    expect(text).toContain("estimate-integrity-keeps-the-totals/result.json");
    expect(text).toContain("still waiting for ShareLock on transaction 991");

    // Bounded: the log's oldest lines, the processes beyond the limit and long command lines are cut.
    expect(text).not.toContain("journey-0.e2e.ts");
    expect(text).toMatch(/\[\d+ line\(s\) omitted\]/u);
    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(241);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(HANG_DIAGNOSTIC_MAX_BYTES);

    for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
    expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\./u);
    expect(text).not.toMatch(/Bearer\s+(?!\[REDACTED\])\S/u);
  });

  it("never reads the environment of the job", () => {
    const { root, tempDirectory } = hungRun();
    const previous = process.env.ARMY_FAKE_SECRET_FOR_TEST;
    process.env.ARMY_FAKE_SECRET_FOR_TEST = "environment-value-never-captured";
    try {
      const text = collectHangDiagnostic({ root, tempDirectory, run: commands });
      expect(text).not.toContain("environment-value-never-captured");
    } finally {
      if (previous === undefined) delete process.env.ARMY_FAKE_SECRET_FOR_TEST;
      else process.env.ARMY_FAKE_SECRET_FOR_TEST = previous;
    }
  });

  it("still writes a diagnostic when nothing was left to read", () => {
    const root = temporary("army-hang-empty-");
    const text = collectHangDiagnostic({ root, tempDirectory: root, run: () => "(unavailable: not found)" });
    expect(text).toContain("(none under .e2e/army/ci)");
    expect(text).toContain("## Native stack logs, last lines");
  });

  // The quality gate runs on the same ubuntu-24.04 image as the shards: the real commands answer there.
  it.runIf(process.platform === "linux")("reads processes, memory, disk and ports with the runner image's own commands", () => {
    const text = collectHangDiagnostic({ root: temporary("army-hang-linux-"), tempDirectory: temporary("army-hang-linux-tmp-") });
    const section = (title: string) => text.slice(text.indexOf(title), text.indexOf("\n## ", text.indexOf(title) + 1));
    expect(section("## Memory (MiB)")).toMatch(/\nMem:\s+\d+/u);
    expect(section("## Disk")).toContain("Filesystem");
    expect(section("## Listening TCP ports")).toMatch(/^State\s+Recv-Q/mu);
    expect(text).toMatch(/\n\s+PID\s+PPID\s+ELAPSED\s+%CPU\s+RSS\s+STAT\s+COMMAND\n/u);
  });

  it("keeps journey names, paths and counts readable", () => {
    const line = "  ✓ 12 e2e/army/local/engine-v3-import-optima-keeps-every-section-and-amount.e2e.ts passed (73.2s)";
    expect(scrubDiagnosticText(line)).toBe(line);
  });
});

describe("a step's log written as it arrives", () => {
  const redact = (value: string) => redactOutput(value, { NODE_ENV: "test", SECRET_0: PASSWORD, SECRET_1: EMAIL });

  it("leaves every finished line, redacted, when the step is stopped mid-run", () => {
    const file = path.join(temporary("army-line-log-"), "journeys-critical.log");
    const log = createLineLog(file, redact);
    const output = `  ✓ 1 auth.setup passed\n  login ${EMAIL} with ${PASSWORD}\n  … still running journey 2`;
    // The secret is cut across chunks: the file must never hold a piece of it.
    const bytes = Buffer.from(output);
    for (let start = 0; start < bytes.length; start += 7) {
      log.write(bytes.subarray(start, start + 7));
      const written = fs.readFileSync(file, "utf8");
      for (const secret of [PASSWORD, EMAIL]) {
        expect(written).not.toContain(secret);
        expect(written).not.toContain(secret.slice(0, 12));
      }
    }
    // Stopped here (no end()): the finished lines are there, redacted; the unfinished one is not.
    expect(fs.readFileSync(file, "utf8")).toBe("  ✓ 1 auth.setup passed\n  login [REDACTED] with [REDACTED]\n");
    log.end();
    expect(fs.readFileSync(file, "utf8")).toBe("  ✓ 1 auth.setup passed\n  login [REDACTED] with [REDACTED]\n  … still running journey 2");
  });

  it("does not split a multi-byte character across chunks", () => {
    const file = path.join(temporary("army-line-log-"), "journeys-critical.log");
    const log = createLineLog(file, redact);
    const line = "  ✓ métré passé\n";
    for (const byte of Buffer.from(line)) log.write(Buffer.from([byte]));
    expect(fs.readFileSync(file, "utf8")).toBe(line);
  });
});

describe("Critical shard workflow wiring (issue #715)", () => {
  const workflow = fs.readFileSync(path.join(process.cwd(), ".github/workflows/e2e-army-critical.yml"), "utf8");
  const steps = workflow.slice(workflow.indexOf("    steps: &critical-shard-steps\n"), workflow.indexOf("\n  army-critical-pr-shard:"));
  const step = (name: string) => {
    const start = steps.indexOf(`      - name: ${name}\n`);
    expect(start, name).toBeGreaterThan(-1);
    const next = steps.indexOf("\n      - name: ", start + 1);
    return steps.slice(start, next === -1 ? undefined : next);
  };
  const jobTimeout = (id: string) => Number(new RegExp(`\\n  ${id}:\\n[\\s\\S]*?\\n    timeout-minutes: (\\d+)\\n`, "u").exec(workflow)?.[1]);

  it("stops the journeys step before the job, after the journeys' own 30-minute cap", () => {
    const limit = Number(/^ {8}timeout-minutes: (\d+)$/mu.exec(step("Run native database and TesterArmy critical journeys"))?.[1]);
    // e2e.config.ts caps a critical campaign at 30 minutes; the stack and the build come before it.
    expect(limit).toBeGreaterThanOrEqual(36);
    for (const id of ["army-critical-shard", "army-critical-pr-shard"]) {
      // Room for the diagnostic and both uploads before the job's own limit.
      expect(jobTimeout(id) - limit, id).toBeGreaterThanOrEqual(5);
    }
    expect(workflow).toContain("\n    steps: *critical-shard-steps\n");
  });

  it("captures the diagnostic only when the journeys step failed without evidence, and keeps the failure red", () => {
    const diagnostic = step("Capture a diagnostic of a journeys step that left no evidence");
    expect(diagnostic).toContain("\n        id: hang_diagnostic\n");
    expect(diagnostic).toContain("\n        if: ${{ !cancelled() && steps.journeys.outcome == 'failure' && steps.journeys.outputs.evidence == '' }}\n");
    expect(diagnostic).toContain('run: node --import tsx scripts/tester-army/hang-diagnostic.ts --out "$RUNNER_TEMP/army-hang-diagnostic"');
    expect(diagnostic).not.toContain("continue-on-error");
    expect(diagnostic).not.toMatch(/\$\{\{\s*(secrets|env)\./u);

    const upload = step("Retain the diagnostic of a journeys step that left no evidence");
    expect(upload).toContain("\n        if: ${{ !cancelled() && steps.hang_diagnostic.outputs.path != '' }}\n");
    expect(upload).toContain("\n          name: army-critical-shard-${{ matrix.shard }}-hang-diagnostic\n");
    expect(upload).toContain("\n          path: ${{ steps.hang_diagnostic.outputs.path }}\n");
    // Not one of the shard evidence artifacts the army-critical job downloads and verifies.
    expect(/^army-critical-shard-[^/]+-evidence$/u.test("army-critical-shard-3-hang-diagnostic")).toBe(false);

    // The evidence upload is unchanged: only privacy-checked evidence of the runner, after a timeout too.
    expect(step("Retain sanitized business evidence")).toContain("\n        if: always() && steps.journeys.outputs.evidence != ''\n");
    const order = ["Run native database and TesterArmy critical journeys", "Capture a diagnostic of a journeys step that left no evidence",
      "Retain sanitized business evidence", "Retain the diagnostic of a journeys step that left no evidence"].map((name) => steps.indexOf(`- name: ${name}\n`));
    expect(order).toEqual([...order].sort((left, right) => left - right));
    // No step of the shard tolerates its own failure apart from the prebuilt download: a hang stays red.
    expect([...steps.matchAll(/^ {8}continue-on-error: true$/gmu)]).toHaveLength(1);
  });
});
