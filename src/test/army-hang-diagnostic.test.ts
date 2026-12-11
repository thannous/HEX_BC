import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  collectHangDiagnostic, createKnownSecretsFile, createLineLog, diagnosticPrivacyProblem, HANG_DIAGNOSTIC_FILE,
  HANG_DIAGNOSTIC_MAX_BYTES, KNOWN_SECRETS_FILE, PROCESS_SNAPSHOT_FILE, PS_ARGS, replaceKnownSecrets, scrubDiagnosticText,
  startProcessWatch, writeHangDiagnostic, type DiagnosticCommand,
} from "../../scripts/tester-army/hang-diagnostic";
import { redactOutput } from "../../scripts/tester-army/local-recipe-common.mjs";

// Fictional values shaped like the run's real secrets (issue #715): the stack's
// JWT keys, the database URL and its password, the ARMY account and the
// recovery secret. Values a repository scanner would flag are assembled here.
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoiYW5vbiJ9.c2lnbmF0dXJlLW9mLWEtZmFrZS10b2tlbg";
const DSN = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const EMAIL = "army-ci-0b9a3c1e-5f0d-4b7e-9a51-2f3c4d5e6f70@example.test";
const PASSWORD = "Army-7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f-A1!";
const CRON = "1f2e3d4c-5b6a-4978-8695-a4b3c2d1e0f9";
const SB_SECRET = ["sb", "secret", "N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz"].join("_");
/** What the runner records: the database password `postgres` among them. */
const RECORDED = [CRON, JWT, DSN, "postgres", EMAIL, PASSWORD];
const PATTERN_SECRETS = ["hunter2-not-real", "s3cret-value", "super-secret-jwt-token", "N7UND0UgjKTVK"];

const directories: string[] = [];
function temporary(prefix: string) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

/** A checkout, the native runtime's stacks and the runner's shared folder, as a step stopped at its limit leaves them. */
function hungRun() {
  const root = temporary("army-hang-root-");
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

  // The native runtime's layout: ~/.supabase/stacks/<stack>/logs/<service>/<uuid>/NNNNNNNNNN.log.
  const stacksDirectory = temporary("army-hang-stacks-");
  const logs = path.join(stacksDirectory, "0f98e444bd88f65d070ccc7d691d9672a27ef2b4f31bdad5d6368d99b4043f1c/logs");
  const database = path.join(logs, "database/a2d4db42-c786-48b1-b301-a8a28153e634");
  const auth = path.join(logs, "auth/b4fc268d-f0b2-47c0-bcd8-7b157d5cf3fd");
  fs.mkdirSync(database, { recursive: true });
  fs.mkdirSync(auth, { recursive: true });
  fs.mkdirSync(path.join(logs, "gateway/gateway"), { recursive: true });
  fs.writeFileSync(path.join(database, "0000000001.log"), [
    "LOG:  database system is ready to accept connections",
    "LOG:  statement: ALTER ROLE authenticator PASSWORD 'hunter2-not-real'",
    "LOG:  statement: ALTER DATABASE postgres SET \"app.settings.jwt_secret\" TO 'super-secret-jwt-token-with-at-least-32-characters-long'",
    "ERROR:  canceling statement due to statement timeout",
    "ERROR:  deadlock detected",
    "LOG:  process 4242 still waiting for ShareLock on transaction 991 after 1000.123 ms",
  ].join("\n"));
  fs.writeFileSync(path.join(auth, "0000000001.log"), `{"level":"info","msg":"login","email":"${EMAIL}"}\n{"level":"error","msg":"FATAL token"}\n`);
  fs.writeFileSync(path.join(logs, "gateway/gateway/0000000001.log"), "ok\n");

  // The runner's shared folder: its recorded secrets and its snapshot 36 minutes in.
  const watchDirectory = path.join(temporary("army-hang-watch-"), "army-hang-watch");
  createKnownSecretsFile(watchDirectory)(...RECORDED);
  fs.writeFileSync(path.join(watchDirectory, PROCESS_SNAPSHOT_FILE), [
    "Taken at 2026-11-29T03:13:31.000Z by the runner.",
    "    PID    PPID ELAPSED %CPU   RSS STAT COMMAND",
    `   5120    5000    2100 98.0 812000 Rl  node scripts/run-tester-army.mjs critical e2e/army/local/chatgpt-local-decisions.e2e.ts --password=s3cret-value`,
    `   5200    5120    2090  0.0 40000 S    psql ${DSN} -c select 1`,
  ].join("\n"));
  return { root, stacksDirectory, watchDirectory };
}

const commands: DiagnosticCommand = (command, args) => {
  if (command === "ps") {
    return [
      "    PID    PPID ELAPSED %CPU   RSS STAT COMMAND",
      `   5300    5120     280  1.0 50000 S    next-server SUPABASE_SERVICE_ROLE_KEY=${SB_SECRET} CRON_SECRET=${CRON} --key ${JWT}`,
      "   4000       1    2380  0.5 90000 Ss   postgres: postgres postgres 127.0.0.1(51234) idle in transaction",
      ...Array.from({ length: 400 }, (_, index) => `   ${6000 + index}    5120      10  0.0  1000 S    chromium --type=renderer ${"x".repeat(400)}`),
    ].join("\n");
  }
  if (command === "free") return "              total        used        free\nMem:          15995       15200         120\nSwap:          4095        4095           0\n";
  if (command === "ss") return 'State  Recv-Q Send-Q Local Address:Port\nLISTEN 0      511    127.0.0.1:54322 users:(("postgres",pid=4000,fd=7))\n';
  if (command === "sudo") return "[Sat Nov 29 03:20:00 2026] Out of memory: Killed process 5300 (next-server)\n[Sat Nov 29 03:20:01 2026] eth0: link up\n";
  if (command === "cat") return `${args[0]}: some avg10=12.50 avg60=8.00\n`;
  return `${command} output\n`;
};

function expectNoSecret(text: string) {
  for (const secret of [...RECORDED, ...PATTERN_SECRETS, SB_SECRET]) {
    expect(text, secret).not.toContain(secret);
    expect(text, secret).not.toContain(encodeURIComponent(secret));
  }
  expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]+\./u);
  expect(text).not.toMatch(/Bearer\s+(?!\[REDACTED\])\S/u);
}

describe("diagnostic of a journeys step that left no evidence (issue #715)", () => {
  it("records processes, ports, memory, kernel lines and the logs written so far, without any secret", () => {
    const { root, stacksDirectory, watchDirectory } = hungRun();
    const out = path.join(temporary("army-hang-out-"), "army-hang-diagnostic");
    const file = writeHangDiagnostic({ root, stacksDirectory, watchDirectory, run: commands, out, now: new Date("2026-11-29T03:15:30Z") });
    expect(file).toBe(path.join(out, HANG_DIAGNOSTIC_FILE));
    const text = fs.readFileSync(file, "utf8");

    for (const section of ["## Load and uptime", "## Memory (MiB)", "## Disk", "## Processes shortly before the step's limit (runner snapshot)",
      "## Processes now", "## Listening TCP ports", "## Kernel: out-of-memory and hung-task lines",
      "## Runner evidence folder .e2e/army/ci/2026-11-29T02-37-31-000Z-critical", "## Runner logs, last lines",
      "## TesterArmy results so far", "## Native stack logs (names, sizes, times and error-shaped line counts only)"]) {
      expect(text).toContain(section);
    }
    expect(text).toContain("Captured at 2026-11-29T03:15:30.000Z");
    // What a reader needs: the stuck command before the limit, memory, the OOM kill, the last journey.
    expect(text).toContain("node scripts/run-tester-army.mjs critical e2e/army/local/chatgpt-local-decisions.e2e.ts");
    expect(text).toContain("Swap:          4095        4095");
    expect(text).toContain("Out of memory: Killed process 5300 (next-server)");
    expect(text).not.toContain("eth0: link up");
    expect(text).toContain("127.0.0.1:54322");
    expect(text).toContain("chatgpt-local-decisions.e2e.ts › waits for the decision");
    expect(text).toContain("journey-149.e2e.ts passed");
    expect(text).toContain("Local database reset completed in 9.4 s.");
    expect(text).not.toContain("older run");
    expect(text).toContain("estimate-integrity-keeps-the-totals/result.json");

    // The native stack's logs: per service, names, sizes and counts; never their text.
    const native = text.slice(text.indexOf("## Native stack logs"));
    expect(native).toContain("stack 0f98e444bd88: 3 service(s)");
    expect(native).toMatch(/\n {2}database: 1 file\(s\), \d+ bytes\n {4}\S+ +\d+ \[REDACTED-UUID\]\/0000000001\.log error-shaped lines: 2\n/u);
    expect(native).toMatch(/\n {2}auth: 1 file\(s\), \d+ bytes\n {4}\S+ +\d+ \[REDACTED-UUID\]\/0000000001\.log error-shaped lines: 1\n/u);
    expect(native).toContain("  gateway: 1 file(s), 3 bytes");
    for (const copied of ["ALTER ROLE", "ShareLock", "deadlock detected", "\"login\""]) expect(text).not.toContain(copied);

    // Bounded: the log's oldest lines, the processes beyond the limit and long command lines are cut.
    expect(text).not.toContain("journey-0.e2e.ts");
    expect(text).toMatch(/\[\d+ line\(s\) omitted\]/u);
    expect(Math.max(...text.split("\n").map((line) => line.length))).toBeLessThanOrEqual(241);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(HANG_DIAGNOSTIC_MAX_BYTES);

    // The exact recorded values, `postgres` in the ps and ss lines included, and every pattern secret are gone.
    expectNoSecret(text);
    expect(text).toContain("[REDACTED-SECRET]: [REDACTED-SECRET] [REDACTED-SECRET] 127.0.0.1(51234) idle in transaction");
    expect(text).toContain('users:(("[REDACTED-SECRET]",pid=4000,fd=7))');
  });

  it("scrubs every line before cutting it, so a cut never shows the start of a secret", () => {
    const { root, stacksDirectory, watchDirectory } = hungRun();
    // The reviewer's lines: each secret starts before character 240 and ends after it.
    const pad = "x".repeat(200);
    const lines = [
      `  101 1 50 0.0 1 S node a.js ${pad.slice(0, 185)} --password="${PASSWORD}"`,
      `  102 1 50 0.0 1 S curl ${pad.slice(0, 190)} https://army:VerySecretPassw0rdValue@example.test/x`,
      `  103 1 50 0.0 1 S node ${pad.slice(0, 170)} SB=${SB_SECRET}`,
      `  104 1 50 0.0 1 S node ${pad.slice(0, 150)} Authorization: Bearer ${JWT}`,
      `  105 1 50 0.0 1 S psql ${pad.slice(0, 200)} ${DSN}`,
    ];
    const text = collectHangDiagnostic({ root, stacksDirectory, watchDirectory, run: (command) => (command === "ps" ? lines.join("\n") : "") }, RECORDED);
    const processes = text.slice(text.indexOf("## Processes now"), text.indexOf("## Listening"));
    for (const fragment of ["Army-7c1d", "VerySecret", "N7UND0", "eyJhbGci", "postgresql://", ":postgres@"]) expect(processes, fragment).not.toContain(fragment);
    expect(processes).toContain("--password=[REDACTED]");
    expect(diagnosticPrivacyProblem(text, RECORDED)).toBeUndefined();
  });

  it("refuses to publish when a recorded secret remains, a check independent of the patterns", () => {
    // A value no pattern recognises, plain and URL-encoded.
    const secret = "plain words nobody would flag";
    expect(scrubDiagnosticText(`note: ${secret}`)).toContain(secret);
    expect(diagnosticPrivacyProblem(`note: ${secret}`, [secret])).toBe("a secret the runner recorded is still in it");
    expect(diagnosticPrivacyProblem(`note: ${encodeURIComponent(secret)}`, [secret])).toBe("a secret the runner recorded is still in it");
    expect(replaceKnownSecrets(`a ${encodeURIComponent(secret)} b ${secret}`, [secret])).toBe("a [REDACTED-SECRET] b [REDACTED-SECRET]");
    expect(diagnosticPrivacyProblem(`left ${JWT}`, [])).toBe("a JWT or bearer token is still in it");
  });

  it("publishes only the reason when the runner's list of secrets is missing", () => {
    const { root, stacksDirectory, watchDirectory } = hungRun();
    fs.rmSync(path.join(watchDirectory, KNOWN_SECRETS_FILE));
    const file = writeHangDiagnostic({ root, stacksDirectory, watchDirectory, run: commands, out: temporary("army-hang-out-") });
    expect(fs.readFileSync(file, "utf8")).toBe(
      `The diagnostic was withheld: the runner's list of secrets (${KNOWN_SECRETS_FILE}) is missing, so the exact check cannot run.\n`);
  });

  it("never reads the environment of the job", () => {
    const { root, stacksDirectory, watchDirectory } = hungRun();
    const previous = process.env.ARMY_FAKE_SECRET_FOR_TEST;
    process.env.ARMY_FAKE_SECRET_FOR_TEST = "environment-value-never-captured";
    try {
      const text = collectHangDiagnostic({ root, stacksDirectory, watchDirectory, run: commands });
      expect(text).not.toContain("environment-value-never-captured");
    } finally {
      if (previous === undefined) delete process.env.ARMY_FAKE_SECRET_FOR_TEST;
      else process.env.ARMY_FAKE_SECRET_FOR_TEST = previous;
    }
  });

  it("still writes a diagnostic when nothing was left to read", () => {
    const root = temporary("army-hang-empty-");
    const text = collectHangDiagnostic({ root, stacksDirectory: path.join(root, "none"), run: () => "(unavailable: not found)" }, []);
    expect(text).toContain("(none under .e2e/army/ci)");
    expect(text).toContain("(none: the runner took no process snapshot)");
    expect(text).toContain("(no stack under ");
  });

  it("lists processes without kernel threads, youngest first", () => {
    expect(PS_ARGS).toEqual(expect.arrayContaining(["--ppid", "2", "-p", "2", "--deselect", "--sort=etimes"]));
    expect(PS_ARGS).not.toContain("-e");
    expect(PS_ARGS.join(" ")).toContain("pid,ppid,etimes,pcpu,rss,stat,args");
  });

  // The quality gate runs on the same ubuntu-24.04 image as the shards: the real commands answer there.
  it.runIf(process.platform === "linux")("reads processes, memory, disk and ports with the runner image's own commands", () => {
    const text = collectHangDiagnostic({ root: temporary("army-hang-linux-"), stacksDirectory: temporary("army-hang-linux-stacks-") }, []);
    const section = (title: string) => text.slice(text.indexOf(title), text.indexOf("\n## ", text.indexOf(title) + 1));
    expect(section("## Memory (MiB)")).toMatch(/\nMem:\s+\d+/u);
    expect(section("## Disk")).toContain("Filesystem");
    expect(section("## Listening TCP ports")).toMatch(/^State\s+Recv-Q/mu);
    const processes = section("## Processes now");
    expect(processes).toMatch(/\n\s+PID\s+PPID\s+ELAPSED\s+%CPU\s+RSS\s+STAT\s+COMMAND\n/u);
    expect(processes).not.toMatch(/\[(?:kworker|kthreadd|ksoftirqd)/u);
  });
});

describe("credential-shaped values (the reviewer's samples)", () => {
  // [line, fragments that must not survive]
  const samples: Array<[string, string[]]> = [
    [JWT, ["eyJ"]],
    [DSN, [":postgres@"]],
    ["host=127.0.0.1 port=54322 user=postgres password=topsecretpw dbname=postgres", ["topsecretpw"]],
    ["PGPASSWORD=Xy7-secretpw node x", ["Xy7-secretpw"]],
    [`${SB_SECRET} ${["sb", "publishable", "ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH"].join("_")}`, ["N7UND0", "ACJWlz"]],
    [`OPENAI_API_KEY=${["sk", "proj", "AbCdEf0123456789", "AbCdEf0123456789_AbCdEf0123456789", "xyz"].join("-")}`, ["AbCdEf0123"]],
    [`using ${["sk", "proj", "Ab1", "Cd2EfGh3IjKl4MnOp5QrSt6UvWx7YzAb8CdEf9GhIj0", "KlMn1OpQr2StUv3WxYz4"].join("-")}`, ["Ab1", "Cd2EfGh3", "KlMn1"]],
    [`using ${["sk", "ant", "api03", "AbC1dEf2GhI3jKl4MnO5pQr6StU7vWx8YzA9bCd0", "EfG_hIj", "KlM"].join("-")}`, ["api03", "AbC1dEf2", "EfG_hIj"]],
    ["Authorization: Bearer abc.def-ghi", ["abc.def"]],
    ["authorization: Basic dXNlcjpwYXNz", ["dXNlcjpwYXNz"]],
    ["apikey: someOpaqueValue123", ["someOpaqueValue123"]],
    ["Cookie: sb-127-auth-token=base64-eyJhY2Nlc3NfdG9rZW4iOiJleUpoYkdjaU9pSklVekkxTmlKOS5leUp6ZFdJaU9pSXhJbjAuYWJjIiwicmVmcmVzaF90b2tlbiI6Ijl4eXo3YWJjZGVmMSJ9; other=1", ["eyJhY2Nl"]],
    ['{"email":"jane.doe@example.com","password":"hunter2!"}', ["jane.doe", "hunter2"]],
    ['{"email": "jane.doe@example.com", "password": "hunter two"}', ["jane.doe", "hunter two"]],
    [`{"refresh_token":"9xyz7abcdef1","access_token":"${JWT}"}`, ["9xyz7abcdef1", "eyJ"]],
    ['POST /auth/v1/token?grant_type=password body={"pass":"hunter2"}', ["hunter2"]],
    ["GET /auth/v1/verify?token=abc123def&type=recovery&redirect_to=http://localhost:3000", ["abc123def"]],
    ["GET /auth/v1/verify?token_hash=pkce_abc123&type=recovery", ["pkce_abc123"]],
    ["otp=123456 code=987654", ["123456", "987654"]],
    ["ALTER ROLE authenticator WITH PASSWORD 'hunter2-not-real'", ["hunter2"]],
    ['ALTER ROLE authenticator PASSWORD "hunter2"', ["hunter2"]],
    ["ALTER DATABASE postgres SET \"app.settings.jwt_secret\" TO 'super-secret-jwt-token-with-at-least-32-characters-long'", ["super-secret"]],
    ["next-server --secret s3cr3t-value", ["s3cr3t"]],
    [`CRON_SECRET: ${CRON}`, [CRON]],
    ["x-cron-secret: 1f2e3d4c5b6a49788695a4b3c2d1e0f9", ["1f2e3d4c5b6a"]],
    ["E2E_LOGIN_EMAIL=qa@army.test E2E_LOGIN_PASSWORD='p@ss w0rd'", ["qa@army", "p@ss", "w0rd"]],
    ["login qa+army@army-tester.co.uk", ["qa+army"]],
    [PASSWORD, ["7c1d2e3f"]],
    ["redis://:sup3rpass@localhost:6379", ["sup3rpass"]],
    ["https://user:p%40ss@host/x", ["p%40ss"]],
    ['password="partial-secret-cut', ["partial-secret"]],
    ["DB: postgres:topsecretpw@127.0.0.1:54322", ["topsecretpw"]],
    ["GOTRUE_JWT_SECRET=d0c7e6f5a4b3c2d1e0f9a8b7c6d5e4f3 PGRST_JWT_SECRET=abc", ["d0c7e6f5", "=abc"]],
    ["JWT_SECRET=6f3a2b-1c9d8e-7f6a5b-4c3d2e-1f0a9b-8c7d6e-5f4a3b", ["6f3a2b"]],
    [`${["gh", "p"].join("")}_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789`, ["AbCdEfGhIj"]],
    ["ACTIONS_RUNTIME_TOKEN=abc", ["=abc"]],
  ];

  it.each(samples)("scrubs %s", (line, fragments) => {
    const scrubbed = scrubDiagnosticText(line);
    for (const fragment of fragments) expect(scrubbed, fragment).not.toContain(fragment);
    expect(diagnosticPrivacyProblem(scrubbed, [])).toBeUndefined();
  });

  it("keeps journey names, paths, counts and exit codes readable", () => {
    for (const line of [
      "  ✓ 12 e2e/army/local/engine-v3-import-optima-keeps-every-section-and-amount.e2e.ts passed (73.2s)",
      "  12 passed, 1 failed (exit code 1)",
      "    PID    PPID ELAPSED %CPU   RSS STAT COMMAND",
    ]) expect(scrubDiagnosticText(line)).toBe(line);
  });
});

describe("the runner's side", () => {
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

  it("stops the progressive log on a write failure without stopping the step", () => {
    const directory = temporary("army-line-log-");
    const file = path.join(directory, "journeys-critical.log");
    const log = createLineLog(file, redact);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    fs.rmSync(directory, { recursive: true, force: true });
    expect(() => {
      log.write(Buffer.from("line one\n"));
      log.write(Buffer.from("line two\n"));
      log.end();
    }).not.toThrow();
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0][0])).toContain("journeys-critical.log stopped (ENOENT)");
  });

  it("records the run's secrets once each, readable by the runner's user only", () => {
    const watchDirectory = path.join(temporary("army-hang-watch-"), "army-hang-watch");
    const remember = createKnownSecretsFile(watchDirectory);
    remember(CRON);
    remember(JWT, undefined, "", CRON, "postgres");
    const file = path.join(watchDirectory, KNOWN_SECRETS_FILE);
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([CRON, JWT, "postgres"]);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readdirSync(watchDirectory)).toEqual([KNOWN_SECRETS_FILE]);
  });

  it("takes the process list once, at the given time, without keeping the process alive", () => {
    vi.useFakeTimers();
    const watchDirectory = path.join(temporary("army-hang-watch-"), "army-hang-watch");
    const calls: string[][] = [];
    startProcessWatch(watchDirectory, 36 * 60_000, (command, args) => { calls.push([command, ...args]); return "PID COMMAND\n1 node\n"; });
    vi.advanceTimersByTime(36 * 60_000 - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([["ps", ...PS_ARGS]]);
    const file = path.join(watchDirectory, PROCESS_SNAPSHOT_FILE);
    expect(fs.readFileSync(file, "utf8")).toMatch(/^Taken at .+ by the runner\.\nPID COMMAND\n1 node\n$/u);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    vi.advanceTimersByTime(60 * 60_000);
    expect(calls).toHaveLength(1);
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
  const journeys = step("Run native database and TesterArmy critical journeys");
  const limit = Number(/^ {8}timeout-minutes: (\d+)$/mu.exec(journeys)?.[1]);

  it("stops the journeys step before the job, after the journeys' own 30-minute cap", () => {
    // e2e.config.ts caps a critical campaign at 30 minutes; the stack and the build come before it.
    expect(limit).toBeGreaterThanOrEqual(36);
    for (const id of ["army-critical-shard", "army-critical-pr-shard"]) {
      // Room for the diagnostic and both uploads before the job's own limit.
      expect(jobTimeout(id) - limit, id).toBeGreaterThanOrEqual(5);
    }
    expect(workflow).toContain("\n    steps: *critical-shard-steps\n");
  });

  it("has the runner record its secrets and its process list shortly before that limit, outside every upload", () => {
    expect(journeys).toContain("\n          ARMY_HANG_WATCH_DIR: ${{ runner.temp }}/army-hang-watch\n");
    const watchAfter = Number(/\n {10}ARMY_HANG_WATCH_AFTER_MINUTES: "(\d+)"\n/u.exec(journeys)?.[1]);
    expect(watchAfter).toBeLessThan(limit);
    expect(watchAfter).toBeGreaterThanOrEqual(limit - 3);
    for (const match of steps.matchAll(/^ {10}path: (.+)$/gmu)) expect(match[1]).not.toContain("army-hang-watch");
  });

  it("captures the diagnostic only when the journeys step failed without evidence, and keeps the failure red", () => {
    const diagnostic = step("Capture a diagnostic of a journeys step that left no evidence");
    expect(diagnostic).toContain("\n        id: hang_diagnostic\n");
    expect(diagnostic).toContain("\n        if: ${{ !cancelled() && steps.journeys.outcome == 'failure' && (steps.journeys.outputs.evidence == '' || steps.journeys.outputs.oom_kills != '' && steps.journeys.outputs.oom_kills != '0') }}\n");
    expect(diagnostic).toContain('run: node --import tsx scripts/tester-army/hang-diagnostic.ts --out "$RUNNER_TEMP/army-hang-diagnostic" --watch "$RUNNER_TEMP/army-hang-watch"');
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
    // Only preparations with a local fallback may continue on error. Journeys and evidence must fail closed.
    const optionalSteps = steps.split(/^ {6}- /mu)
      .filter((entry) => /^ {8}continue-on-error:/mu.test(entry))
      .map((entry) => entry.split("\n", 1)[0]);
    expect(optionalSteps).toEqual([
      "name: Preinitialize this runner's private database",
      "name: Download the production build of this run",
      "name: Restore the verified production build for this PR merge",
    ]);
  });
});
