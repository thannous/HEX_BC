/**
 * What a journeys step that ended without evidence leaves to read (issue #715).
 *
 * The Critical shard workflow runs this in its own step after the journeys step
 * failed without publishing evidence: its own time limit, or a failure whose
 * evidence was withheld. It runs in a fresh process, so a runner script blocked
 * in a synchronous command does not stop it, and it reads the machine as the
 * step left it: processes still running, listening ports, memory, disk, the
 * kernel's out-of-memory and hung-task lines, the last lines of the logs the
 * runner had written so far (`.e2e/army/ci/<run>/`), and the process list the
 * runner took shortly before the step's limit (a step stopped at its limit
 * loses its process tree before this step starts).
 *
 * The native stacks' own logs (auth, database: e-mails, passwords, settings)
 * are never copied: per service, only file names, sizes, times and counts of
 * error-shaped lines.
 *
 * The result is a public artifact. It never reads the environment, takes
 * process command lines (`ps -o args`) but not their environment, replaces
 * every exact secret the runner recorded (`known-secrets.json`, mode 0600,
 * outside any uploaded folder), scrubs every line of anything shaped like a
 * credential before cutting it, and then refuses to publish if one recorded
 * secret is still there: an exact check independent of the patterns.
 *
 * The runner's side: `createLineLog` writes a step's output to its log as it
 * arrives, one redacted complete line at a time; `createKnownSecretsFile`
 * records the run's secrets for this diagnostic; `startProcessWatch` takes the
 * process list a little before the step's limit.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";

export const HANG_DIAGNOSTIC_FILE = "hang-diagnostic.txt";
/** The whole file; each section and each line has its own, smaller limit. */
export const HANG_DIAGNOSTIC_MAX_BYTES = 256 * 1024;
const SECTION_MAX_BYTES = 48 * 1024;
const LINE_MAX_CHARS = 240;
const PROCESS_LINES = 200;
const LOG_TAIL_LINES = 80;
const LISTED_FILES = 120;
const NATIVE_STACKS = 3;
const NATIVE_FILES_PER_SERVICE = 8;
/** Lines of a native stack log that are counted, never copied. */
const NATIVE_ERROR_LINE = /FATAL|PANIC|ERROR|timeout|deadlock|out of memory|killed/i;
/** In the folder the runner and this step share (ARMY_HANG_WATCH_DIR), outside any uploaded folder. */
export const KNOWN_SECRETS_FILE = "known-secrets.json";
export const PROCESS_SNAPSHOT_FILE = "processes.txt";
/** Written by the memory guard (memory-guard.ts) in the same folder. */
export const MEMORY_SAMPLES_FILE = "memory-samples.tsv";
export const MEMORY_PEAK_FILE = "memory-peak-processes.txt";
/** Kernel threads deselected; the youngest processes first, where a stuck command of the run sits. */
export const PS_ARGS = ["-ww", "--ppid", "2", "-p", "2", "--deselect", "-o", "pid,ppid,etimes,pcpu,rss,stat,args", "--sort=etimes"];

const CREDENTIAL_NAME = String.raw`(?:password|passwd|passphrase|secret|token|api[_-]?key|service[_-]?role[_-]?key|anon[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie|jwt)`;

/** Anything shaped like a credential, in any line of the diagnostic. */
export function scrubDiagnosticText(text: string): string {
  // A quoted value may be cut or unclosed: it then runs to the end of its line.
  const value = String.raw`("[^"\n]*"?|'[^'\n]*'?|[^\s"',;&]+)`;
  return text
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED-JWT]")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:"']*:[^\s/@"']*@[^\s"']*/gi, "[REDACTED-URL-WITH-CREDENTIALS]")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED-DSN]")
    // user:password@host without a scheme.
    .replace(/\b[\w.+-]+:[^\s/@"':]+@[\w-]+(?:\.[\w-]+)*(?::\d+)?/g, "[REDACTED-CREDENTIALS]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [REDACTED]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, "[REDACTED-KEY]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED-KEY]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[REDACTED-KEY]")
    // SQL settings: SET "app.settings.jwt_secret" TO '…', ALTER ROLE … WITH PASSWORD '…'.
    .replace(new RegExp(String.raw`(\bSET\s+["']?[\w.]*${CREDENTIAL_NAME}[\w.]*["']?\s*(?:TO\b|=)\s*)${value}`, "gi"), "$1[REDACTED]")
    // NAME=value, NAME: value, --name value, "name": "value", PASSWORD 'value' (SQL).
    .replace(new RegExp(String.raw`(\b[A-Z0-9_]*${CREDENTIAL_NAME}[A-Z0-9_]*["']?\s*(?:[:=]|\s)\s*)${value}`, "gi"), "$1[REDACTED]")
    // Short names only before = or : ("passed: 12" stays).
    .replace(new RegExp(String.raw`(\b(?:pass|pwd|otp|one[_-]?time[_-]?code|code)["']?\s*[:=]\s*)${value}`, "gi"), "$1[REDACTED]")
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[REDACTED-EMAIL]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[REDACTED-UUID]")
    // Long opaque values with letters and digits (keys, hashes, random secrets). Hyphenated
    // journey and file names, and paths, keep their hyphens and slashes, so they stay readable.
    .replace(/(?=[A-Za-z0-9+_]*\d)(?=[A-Za-z0-9+_]*[A-Za-z])[A-Za-z0-9+_]{32,}={0,2}/g, "[REDACTED-LONG]");
}

/** Each value plain and URL-encoded, longest first, so a secret that contains another is replaced whole. */
function secretForms(secrets: readonly string[]) {
  return [...new Set(secrets.filter(Boolean).flatMap((secret) => [secret, encodeURIComponent(secret)]))]
    .sort((left, right) => right.length - left.length);
}

/** Every exact value the runner recorded, plain or URL-encoded. */
export function replaceKnownSecrets(text: string, secrets: readonly string[]) {
  let replaced = text;
  for (const form of secretForms(secrets)) replaced = replaced.replaceAll(form, "[REDACTED-SECRET]");
  return replaced;
}

/**
 * Why the text must not be published, if it must not: a recorded secret still in it (an exact check that does
 * not depend on the patterns), or a JWT or bearer token the patterns left.
 */
export function diagnosticPrivacyProblem(text: string, secrets: readonly string[]) {
  if (secretForms(secrets).some((form) => text.includes(form))) return "a secret the runner recorded is still in it";
  if (/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(text) || /Bearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/-]+=*/i.test(text)) {
    return "a JWT or bearer token is still in it";
  }
  return undefined;
}

type Scrub = (line: string) => string;

/** Every line scrubbed whole, then cut: a cut never shows the start of a secret. */
function boundLines(text: string, maxLines: number, from: "head" | "tail", scrub: Scrub) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const kept = from === "tail" ? lines.slice(-maxLines) : lines.slice(0, maxLines);
  const omitted = lines.length - kept.length;
  const bounded = kept.map(scrub).map((line) => (line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}…` : line));
  if (omitted > 0) bounded[from === "tail" ? "unshift" : "push"](`[${omitted} line(s) omitted]`);
  let section = bounded.join("\n");
  if (Buffer.byteLength(section) > SECTION_MAX_BYTES) {
    section = from === "tail"
      ? `[section truncated]\n${section.slice(-SECTION_MAX_BYTES)}`
      : `${section.slice(0, SECTION_MAX_BYTES)}\n[section truncated]`;
  }
  return section;
}

/** The last bytes of a file, without reading a large log whole. */
function readTail(file: string, maxBytes = 512 * 1024) {
  const descriptor = fs.openSync(file, "r");
  try {
    const { size } = fs.fstatSync(descriptor);
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(descriptor, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A cut first line is dropped rather than shown half.
    return size > length ? text.slice(text.indexOf("\n") + 1) : text;
  } finally {
    fs.closeSync(descriptor);
  }
}

/** Files under a directory, newest first, as relative path, size and modification time. */
function listFiles(directory: string, maxDepth: number) {
  const files: Array<{ relative: string; size: number; mtimeMs: number }> = [];
  const visit = (current: string, depth: number) => {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const file = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { if (depth < maxDepth) visit(file, depth + 1); continue; }
      try {
        const stat = fs.statSync(file);
        files.push({ relative: path.relative(directory, file), size: stat.size, mtimeMs: stat.mtimeMs });
      } catch { /* A file removed meanwhile is left out. */ }
    }
  };
  visit(directory, 0);
  return files.sort((left, right) => right.mtimeMs - left.mtimeMs);
}

function fileLine(file: { relative: string; size: number; mtimeMs: number }) {
  return `${new Date(file.mtimeMs).toISOString()} ${String(file.size).padStart(10)} ${file.relative}`;
}

function describeFiles(files: ReturnType<typeof listFiles>) {
  return files.length ? files.map(fileLine).join("\n") : "(none)";
}

/** Error-shaped lines of a log, counted over its last 16 MiB; the text itself is never kept. */
function countErrorLines(file: string) {
  try {
    return readTail(file, 16 * 1024 * 1024).split("\n").filter((line) => NATIVE_ERROR_LINE.test(line)).length;
  } catch {
    return "unreadable";
  }
}

/**
 * The native stacks' logs (`~/.supabase/stacks/<stack>/logs/<service>/…`), per service: names, sizes, times and
 * the number of error-shaped lines. Their text (e-mails, passwords, settings of the auth and database services)
 * never reaches the artifact.
 */
function describeNativeStackLogs(stacksDirectory: string) {
  let stacks: Array<{ name: string; mtimeMs: number }> = [];
  try {
    stacks = fs.readdirSync(stacksDirectory, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, mtimeMs: fs.statSync(path.join(stacksDirectory, entry.name)).mtimeMs }))
      .sort((left, right) => right.mtimeMs - left.mtimeMs);
  } catch { /* No native stack on this machine. */ }
  if (!stacks.length) return `(no stack under ${stacksDirectory})`;
  const lines: string[] = [];
  for (const stack of stacks.slice(0, NATIVE_STACKS)) {
    const logs = path.join(stacksDirectory, stack.name, "logs");
    let services: string[] = [];
    try { services = fs.readdirSync(logs, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort(); } catch { /* None yet. */ }
    lines.push(`stack ${stack.name.slice(0, 12)}: ${services.length} service(s)`);
    for (const service of services) {
      const files = listFiles(path.join(logs, service), 3).filter((file) => file.relative.endsWith(".log"));
      const total = files.reduce((sum, file) => sum + file.size, 0);
      lines.push(`  ${service}: ${files.length} file(s), ${total} bytes`);
      for (const file of files.slice(0, NATIVE_FILES_PER_SERVICE)) {
        lines.push(`    ${fileLine(file)} error-shaped lines: ${countErrorLines(path.join(logs, service, file.relative))}`);
      }
    }
  }
  if (stacks.length > NATIVE_STACKS) lines.push(`[${stacks.length - NATIVE_STACKS} older stack(s) omitted]`);
  return lines.join("\n");
}

export type DiagnosticCommand = (command: string, args: string[]) => string;

/** Runs a read-only command with a short limit; its failure becomes the section's text. */
export const runDiagnosticCommand: DiagnosticCommand = (command, args) => {
  try {
    return execFileSync(command, args, {
      encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
      // A minimal environment: nothing of the job's reaches the commands, which need none.
      env: { PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", LC_ALL: "C", NODE_ENV: "production" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    return `(unavailable: ${message})`;
  }
};

export interface HangDiagnosticOptions {
  /** The checkout, whose `.e2e/army/ci` holds the runner's evidence folders. */
  root: string;
  /** Where the native runtime keeps its stacks (`~/.supabase/stacks`). */
  stacksDirectory?: string;
  /** The folder the runner shared: its known secrets and its process snapshot. */
  watchDirectory?: string;
  run?: DiagnosticCommand;
  now?: Date;
}

/** The exact secrets the runner recorded; undefined when the file is missing or unreadable. */
export function readKnownSecrets(watchDirectory: string | undefined) {
  if (!watchDirectory) return undefined;
  try {
    const values: unknown = JSON.parse(fs.readFileSync(path.join(watchDirectory, KNOWN_SECRETS_FILE), "utf8"));
    return Array.isArray(values) && values.every((value) => typeof value === "string") ? values as string[] : undefined;
  } catch {
    return undefined;
  }
}

/** The newest evidence folder the runner created, if any (named after its start time). */
function latestEvidenceFolder(root: string) {
  const parent = path.join(root, ".e2e/army/ci");
  try {
    const folders = fs.readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}T/.test(entry.name)).map((entry) => entry.name).sort();
    return folders.length ? path.join(parent, folders.at(-1)!) : undefined;
  } catch {
    return undefined;
  }
}

function logTails(directory: string, files: string[], maxLines: number, scrub: Scrub) {
  return files.map((relative) => {
    let text: string;
    try { text = readTail(path.join(directory, relative)); } catch (error) {
      text = `(unreadable: ${error instanceof Error ? error.message : String(error)})`;
    }
    return `--- ${relative} (last ${maxLines} lines) ---\n${boundLines(text, maxLines, "tail", scrub) || "(empty)"}`;
  }).join("\n\n") || "(none)";
}

/** The diagnostic as text, every line scrubbed (the recorded secrets, then the patterns) and every section bounded. */
export function collectHangDiagnostic(options: HangDiagnosticOptions, secrets: readonly string[] = readKnownSecrets(options.watchDirectory) ?? []): string {
  const run = options.run ?? runDiagnosticCommand;
  const stacksDirectory = options.stacksDirectory ?? path.join(os.homedir(), ".supabase", "stacks");
  const scrub: Scrub = (line) => scrubDiagnosticText(replaceKnownSecrets(line, secrets));
  const sections: Array<[string, string]> = [];
  const add = (title: string, body: string, maxLines = PROCESS_LINES, from: "head" | "tail" = "head") => {
    sections.push([title, boundLines(body, maxLines, from, scrub)]);
  };

  add("Load and uptime", `${run("uptime", [])}${run("cat", ["/proc/loadavg"])}`);
  add("Memory (MiB)", `${run("free", ["-m"])}\n${["memory", "cpu", "io"].map((resource) =>
    `pressure ${resource}: ${run("cat", [`/proc/pressure/${resource}`]).trim()}`).join("\n")}`);
  add("Disk", run("df", ["-h", "-x", "tmpfs", "-x", "devtmpfs", "-x", "squashfs", "-x", "overlay"]));
  // Command lines (args), never the environment (no `e` option); kernel threads left out, youngest first.
  let snapshot = "(none: the runner took no process snapshot)";
  if (options.watchDirectory) {
    try { snapshot = fs.readFileSync(path.join(options.watchDirectory, PROCESS_SNAPSHOT_FILE), "utf8"); } catch { /* Not taken. */ }
  }
  add("Processes shortly before the step's limit (runner snapshot)", snapshot, PROCESS_LINES);
  add("Processes now (elapsed seconds, CPU %, resident KiB, state, command line)", run("ps", PS_ARGS), PROCESS_LINES);
  // The memory guard's samples of the step (scripts/tester-army/memory-guard.ts): the last minutes, and the
  // processes at the step's highest memory use.
  if (options.watchDirectory) {
    const memory = (file: string) => { try { return fs.readFileSync(path.join(options.watchDirectory!, file), "utf8"); } catch { return "(none)"; } };
    const samples = memory(MEMORY_SAMPLES_FILE);
    add("Memory samples of the step (MiB, every 5 s; header, then the last 60)",
      `${samples.split("\n")[0]}\n${boundLines(samples.split("\n").slice(1).join("\n"), 60, "tail", (line) => line)}`, 62);
    add("Processes at the step's highest memory use (memory guard)", memory(MEMORY_PEAK_FILE), 32);
  }
  add("Listening TCP ports", run("ss", ["-ltnp"]));
  // Out-of-memory kills and tasks blocked in the kernel: the runner itself stopped answering in the four
  // occurrences of #715. Kernel lines only, filtered; nothing when sudo needs a password.
  const kernel = run("sudo", ["-n", "dmesg", "-T"]);
  add("Kernel: out-of-memory and hung-task lines",
    kernel.startsWith("(unavailable")
      ? kernel
      : kernel.split("\n").filter((line) => /out of memory|oom|killed process|hung_task|blocked for more than/i.test(line)).join("\n") || "(none)",
    40, "tail");

  const evidence = latestEvidenceFolder(options.root);
  if (evidence) {
    const files = listFiles(evidence, 3);
    add(`Runner evidence folder ${path.relative(options.root, evidence)}`, describeFiles(files), LISTED_FILES);
    const logs = files.filter((file) => !file.relative.includes(path.sep) && file.relative.endsWith(".log")).map((file) => file.relative);
    sections.push(["Runner logs, last lines", logTails(evidence, logs, LOG_TAIL_LINES, scrub)]);
  } else {
    add("Runner evidence folder", "(none under .e2e/army/ci)");
  }
  // The TesterArmy CLI's own folder: which journeys had produced results, and when.
  add("TesterArmy results so far (.e2e/army/critical)", describeFiles(listFiles(path.join(options.root, ".e2e/army/critical"), 2)), LISTED_FILES);
  add("Native stack logs (names, sizes, times and error-shaped line counts only)", describeNativeStackLogs(stacksDirectory), PROCESS_LINES);

  const header = [
    "TesterArmy journeys step: diagnostic of a step that ended without evidence (issue #715).",
    `Captured at ${(options.now ?? new Date()).toISOString()}. Every line is scrubbed of the run's recorded secrets and of credential-shaped values; sections are bounded.`,
  ].join("\n");
  let text = scrub(`${header}\n\n${sections.map(([title, body]) => `## ${title}\n${body.trimEnd()}`).join("\n\n")}\n`);
  if (Buffer.byteLength(text) > HANG_DIAGNOSTIC_MAX_BYTES) {
    text = `${Buffer.from(text).subarray(0, HANG_DIAGNOSTIC_MAX_BYTES - 64).toString("utf8")}\n[diagnostic truncated]\n`;
  }
  return text;
}

/**
 * Writes the diagnostic into `out` and returns the file. Without the runner's list of secrets (the exact check
 * cannot run), or when the check fails, only the reason is written.
 */
export function writeHangDiagnostic(options: HangDiagnosticOptions & { out: string }) {
  const secrets = readKnownSecrets(options.watchDirectory);
  let text: string;
  if (!secrets) {
    text = `The diagnostic was withheld: the runner's list of secrets (${KNOWN_SECRETS_FILE}) is missing, so the exact check cannot run.\n`;
  } else {
    text = collectHangDiagnostic(options, secrets);
    const problem = diagnosticPrivacyProblem(text, secrets);
    if (problem) text = `The diagnostic was withheld: ${problem}.\n`;
  }
  fs.mkdirSync(options.out, { recursive: true });
  const file = path.join(options.out, HANG_DIAGNOSTIC_FILE);
  fs.writeFileSync(file, text);
  return file;
}

/**
 * A step's log written as its output arrives: each complete line is redacted and
 * appended, so the file never holds a secret split across two chunks, and a
 * process stopped mid-step leaves every line it had finished.
 */
export function createLineLog(file: string, redact: (value: string) => string, maxBytes = 64 * 1024 * 1024) {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  let written = 0;
  let failed = false;
  // A full or failing disk stops this log, never the step: the complete log is still written at its end.
  const append = (text: string) => {
    if (!text || failed || written >= maxBytes) return;
    const redacted = redact(text);
    written += Buffer.byteLength(redacted);
    try {
      fs.appendFileSync(file, redacted);
    } catch (error) {
      failed = true;
      console.error(`TesterArmy CI: the progressive log ${path.basename(file)} stopped (${error instanceof Error && "code" in error ? String(error.code) : "write failed"}).`);
    }
  };
  try { fs.writeFileSync(file, ""); } catch { failed = true; }
  return {
    write(chunk: Buffer) {
      pending += decoder.write(chunk);
      const end = pending.lastIndexOf("\n");
      if (end === -1) return;
      append(pending.slice(0, end + 1));
      pending = pending.slice(end + 1);
    },
    /** Appends the last, unterminated line. */
    end() {
      pending += decoder.end();
      append(pending);
      pending = "";
    },
  };
}

/** Writes a file only its owner can read, whole or not at all. */
function writePrivateFile(file: string, content: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { mode: 0o600 });
  fs.chmodSync(temporary, 0o600);
  fs.renameSync(temporary, file);
}

/**
 * The runner's record of its secrets, for the diagnostic's exact check: rewritten whole each time one is added,
 * mode 0600, in a folder no artifact uploads. Returns `remember`.
 */
export function createKnownSecretsFile(watchDirectory: string) {
  const file = path.join(watchDirectory, KNOWN_SECRETS_FILE);
  const secrets: string[] = [];
  return (...values: Array<string | undefined>) => {
    const added = values.filter((value): value is string => Boolean(value) && !secrets.includes(value!));
    if (!added.length) return;
    secrets.push(...added);
    writePrivateFile(file, JSON.stringify(secrets));
  };
}

/**
 * Takes the process list once, `afterMs` from now (shortly before the step's limit), into the shared folder:
 * a step stopped at its limit loses its process tree before the diagnostic step starts. Never keeps the
 * process alive; returns a function that cancels it.
 */
export function startProcessWatch(watchDirectory: string, afterMs: number, run: DiagnosticCommand = runDiagnosticCommand) {
  const timer = setTimeout(() => {
    try {
      writePrivateFile(path.join(watchDirectory, PROCESS_SNAPSHOT_FILE),
        `Taken at ${new Date().toISOString()} by the runner.\n${run("ps", PS_ARGS)}`);
    } catch (error) {
      console.error(`TesterArmy CI: the process snapshot failed (${error instanceof Error ? error.message : String(error)}).`);
    }
  }, afterMs);
  timer.unref();
  return () => clearTimeout(timer);
}

function main(argv: string[]) {
  const option = (name: string) => { const index = argv.indexOf(name); return index === -1 ? undefined : argv[index + 1]; };
  const out = option("--out");
  const watch = option("--watch");
  if (!out || !watch || argv.length !== 4) throw new Error("Usage: hang-diagnostic.ts --out <directory> --watch <directory>");
  const file = writeHangDiagnostic({ root: process.cwd(), out: path.resolve(out), watchDirectory: path.resolve(watch) });
  console.log(`TesterArmy hang diagnostic: ${file} (${fs.statSync(file).size} bytes)`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `path=${path.dirname(file)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
