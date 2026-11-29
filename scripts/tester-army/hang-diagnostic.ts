/**
 * What a journeys step that ended without evidence leaves to read (issue #715).
 *
 * The Critical shard workflow runs this in its own step after the journeys step
 * failed without publishing evidence: its own time limit, or a failure whose
 * evidence was withheld. It runs in a fresh process, so a runner script blocked
 * in a synchronous command does not stop it, and it reads the machine as the
 * step left it: processes still running, listening ports, memory, disk, the
 * kernel's out-of-memory and hung-task lines, and the last lines of the logs
 * the runner had written so far (`.e2e/army/ci/<run>/`, the native stacks'
 * `*.log` files).
 *
 * The result is a public artifact and does not pass the runner's privacy check
 * (that check needs the run's secrets, which only the runner process held). So
 * it never reads the environment, takes process command lines (`ps -o args`)
 * but not their environment, scrubs every line of anything shaped like a
 * credential, and bounds every section and the whole file.
 *
 * `createLineLog` is the runner's side: it writes a step's output to its log as
 * it arrives, one redacted complete line at a time, so a step stopped mid-run
 * still leaves its log for this diagnostic to read.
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
const NATIVE_LOG_FILES = 6;
const NATIVE_LOG_TAIL_LINES = 40;
const LISTED_FILES = 120;
/** The prefix of an isolated native stack's project (src/test/local-supabase-ci.ts). */
const NATIVE_STACK_PREFIX = "miaouffrage-supabase-ci-";

const CREDENTIAL_NAME = String.raw`(?:password|passwd|passphrase|secret|token|api[_-]?key|service[_-]?role[_-]?key|anon[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie|jwt)`;

/** Anything shaped like a credential, in any line of the diagnostic. */
export function scrubDiagnosticText(text: string): string {
  return text
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[REDACTED-JWT]")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:"']*:[^\s/@"']*@[^\s"']*/gi, "[REDACTED-URL-WITH-CREDENTIALS]")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED-DSN]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [REDACTED]")
    .replace(/\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g, "[REDACTED-KEY]")
    // NAME=value, NAME: value, --name value, "name": "value", PASSWORD 'value' (SQL).
    .replace(new RegExp(String.raw`(\b[A-Z0-9_]*${CREDENTIAL_NAME}[A-Z0-9_]*["']?\s*(?:[:=]|\s)\s*)("[^"]*"|'[^']*'|[^\s"',;]+)`, "gi"),
      "$1[REDACTED]")
    .replace(/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "[REDACTED-EMAIL]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "[REDACTED-UUID]")
    // Long opaque values with letters and digits (keys, hashes, random secrets). Hyphenated
    // journey and file names, and paths, keep their hyphens and slashes, so they stay readable.
    .replace(/(?=[A-Za-z0-9+_]*\d)(?=[A-Za-z0-9+_]*[A-Za-z])[A-Za-z0-9+_]{32,}={0,2}/g, "[REDACTED-LONG]");
}

/** True when a scrubbed text still holds a JWT or a bearer token: the file is then withheld. */
export function failsDiagnosticPrivacyCheck(text: string) {
  return /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/.test(text) || /Bearer\s+(?!\[REDACTED\])[A-Za-z0-9._~+/-]+=*/i.test(text);
}

function boundLines(text: string, maxLines: number, from: "head" | "tail") {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  const kept = from === "tail" ? lines.slice(-maxLines) : lines.slice(0, maxLines);
  const omitted = lines.length - kept.length;
  const bounded = kept.map((line) => (line.length > LINE_MAX_CHARS ? `${line.slice(0, LINE_MAX_CHARS)}…` : line));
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

function describeFiles(files: ReturnType<typeof listFiles>) {
  if (!files.length) return "(none)";
  return boundLines(files.map((file) => `${new Date(file.mtimeMs).toISOString()} ${String(file.size).padStart(10)} ${file.relative}`)
    .join("\n"), LISTED_FILES, "head");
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
  /** Where the native stacks' isolated projects live (os.tmpdir() on the runner). */
  tempDirectory?: string;
  run?: DiagnosticCommand;
  now?: Date;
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

function logTails(directory: string, files: string[], maxLines: number) {
  return files.map((relative) => {
    let text: string;
    try { text = readTail(path.join(directory, relative)); } catch (error) {
      text = `(unreadable: ${error instanceof Error ? error.message : String(error)})`;
    }
    return `--- ${relative} (last ${maxLines} lines) ---\n${boundLines(text, maxLines, "tail") || "(empty)"}`;
  }).join("\n\n") || "(none)";
}

/** The diagnostic as text, every line scrubbed and every section bounded. */
export function collectHangDiagnostic(options: HangDiagnosticOptions): string {
  const run = options.run ?? runDiagnosticCommand;
  const tempDirectory = options.tempDirectory ?? os.tmpdir();
  const sections: Array<[string, string]> = [];
  const add = (title: string, body: string, maxLines = PROCESS_LINES, from: "head" | "tail" = "head") => {
    sections.push([title, boundLines(body, maxLines, from)]);
  };

  add("Load and uptime", `${run("uptime", [])}${run("cat", ["/proc/loadavg"])}`);
  add("Memory (MiB)", `${run("free", ["-m"])}\n${["memory", "cpu", "io"].map((resource) =>
    `pressure ${resource}: ${run("cat", [`/proc/pressure/${resource}`]).trim()}`).join("\n")}`);
  add("Disk", run("df", ["-h", "-x", "tmpfs", "-x", "devtmpfs", "-x", "squashfs", "-x", "overlay"]));
  // Command lines (args), never the environment (no `e` option); oldest first, so a stuck command stands out.
  add("Processes (elapsed seconds, CPU %, resident KiB, state, command line)",
    run("ps", ["-eww", "-o", "pid,ppid,etimes,pcpu,rss,stat,args", "--sort=-etimes"]), PROCESS_LINES);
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
    add(`Runner evidence folder ${path.relative(options.root, evidence)}`, describeFiles(files), LISTED_FILES + 1);
    const logs = files.filter((file) => !file.relative.includes(path.sep) && file.relative.endsWith(".log")).map((file) => file.relative);
    sections.push(["Runner logs, last lines", logTails(evidence, logs, LOG_TAIL_LINES)]);
  } else {
    add("Runner evidence folder", "(none under .e2e/army/ci)");
  }
  // The TesterArmy CLI's own folder: which journeys had produced results, and when.
  add("TesterArmy results so far (.e2e/army/critical)", describeFiles(listFiles(path.join(options.root, ".e2e/army/critical"), 2)), LISTED_FILES + 1);

  let stacks: string[] = [];
  try {
    stacks = fs.readdirSync(tempDirectory).filter((name) => name.startsWith(NATIVE_STACK_PREFIX)).map((name) => path.join(tempDirectory, name));
  } catch { /* No temporary directory to read. */ }
  const nativeLogs = stacks.flatMap((stack) => listFiles(stack, 6).filter((file) => file.relative.endsWith(".log"))
    .map((file) => ({ ...file, stack }))).sort((left, right) => right.mtimeMs - left.mtimeMs).slice(0, NATIVE_LOG_FILES);
  sections.push(["Native stack logs, last lines", nativeLogs.length
    ? nativeLogs.map((file) => logTails(file.stack, [file.relative], NATIVE_LOG_TAIL_LINES)
      .replace(/^--- /, `--- ${path.basename(file.stack)}/`)).join("\n\n")
    : `(no *.log under ${NATIVE_STACK_PREFIX}* in the temporary directory; ${stacks.length} stack folder(s))`]);

  const header = [
    "TesterArmy journeys step: diagnostic of a step that ended without evidence (issue #715).",
    `Captured at ${(options.now ?? new Date()).toISOString()}. Every line is scrubbed of credential-shaped values; sections are bounded.`,
  ].join("\n");
  let text = scrubDiagnosticText(`${header}\n\n${sections.map(([title, body]) => `## ${title}\n${body.trimEnd()}`).join("\n\n")}\n`);
  if (Buffer.byteLength(text) > HANG_DIAGNOSTIC_MAX_BYTES) {
    text = `${Buffer.from(text).subarray(0, HANG_DIAGNOSTIC_MAX_BYTES - 64).toString("utf8")}\n[diagnostic truncated]\n`;
  }
  return text;
}

/** Writes the diagnostic into `out` and returns the file; a text that fails the check is withheld. */
export function writeHangDiagnostic(options: HangDiagnosticOptions & { out: string }) {
  let text = collectHangDiagnostic(options);
  if (failsDiagnosticPrivacyCheck(text)) {
    text = "The diagnostic still held a credential-shaped value after scrubbing and was withheld.\n";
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
  const append = (text: string) => {
    if (!text || written >= maxBytes) return;
    const redacted = redact(text);
    written += Buffer.byteLength(redacted);
    fs.appendFileSync(file, redacted);
  };
  fs.writeFileSync(file, "");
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

function main(argv: string[]) {
  const outIndex = argv.indexOf("--out");
  const out = outIndex === -1 ? undefined : argv[outIndex + 1];
  if (!out || argv.length !== 2) throw new Error("Usage: hang-diagnostic.ts --out <directory>");
  const file = writeHangDiagnostic({ root: process.cwd(), out: path.resolve(out) });
  console.log(`TesterArmy hang diagnostic: ${file} (${fs.statSync(file).size} bytes)`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `path=${path.dirname(file)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
