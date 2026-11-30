/**
 * Memory of a TesterArmy journeys step, measured and capped (issue #715).
 *
 * `memory-guard.ts [--reserve-mib N] [--swap-max-mib N] -- <command…>` runs the command in a cgroup of its own
 * (cgroup v2, created with passwordless sudo, as on GitHub's hosted runners) and samples the machine every few
 * seconds from outside that cgroup: used and available memory, swap, memory pressure, load, free disk, the
 * cgroup's own charge, and at the peak the processes that held it.
 *
 * With `--reserve-mib`, the cgroup's `memory.max` is the machine's memory less that reserve: running out of memory
 * then kills a process of the command (the kernel's choice, inside the cgroup) instead of starving the runner
 * agent, so the step ends and the steps after it still run. A kill fails the step even when the command
 * recovered, names the killed process from the kernel's lines, and sets the step output `oom_kills`.
 *
 * Without sudo or the cgroup memory controller, the command runs uncapped and the report says why.
 *
 * Nothing of the environment is read into the report. Process labels keep only the program's name, the base name of
 * a script it runs and Chromium's process type; kernel lines go through the diagnostic's scrubbing
 * (`hang-diagnostic.ts`). The samples are written to `ARMY_HANG_WATCH_DIR` (outside every upload), where the
 * diagnostic of a step that left no evidence reads them.
 */
import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { MEMORY_PEAK_FILE, MEMORY_SAMPLES_FILE, scrubDiagnosticText } from "./hang-diagnostic";

export { MEMORY_PEAK_FILE, MEMORY_SAMPLES_FILE };
const CGROUP_ROOT = "/sys/fs/cgroup";
const SAMPLE_MS = 5_000;
const TOP_LABELS = 12;
const MIB = 1024 * 1024;
const SAFE_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

export const SAMPLE_COLUMNS = [
  "time", "usedMiB", "availableMiB", "swapUsedMiB", "cachedMiB", "psiSomeAvg10", "psiFullAvg10", "load1",
  "cgroupMiB", "cgroupAnonMiB", "cgroupFileMiB", "cgroupSwapMiB", "diskFreeMiB",
] as const;
export type Sample = { time: string } & Record<Exclude<(typeof SAMPLE_COLUMNS)[number], "time">, number | undefined>;

/** `/proc/meminfo` in KiB. */
export function parseMeminfo(text: string) {
  const values: Record<string, number> = {};
  for (const match of text.matchAll(/^(\w+(?:\(\w+\))?):\s+(\d+)/gmu)) values[match[1]] = Number(match[2]);
  return values;
}

/** `avg10` of the `some` and `full` lines of `/proc/pressure/memory`. */
export function parsePressure(text: string) {
  const avg10 = (kind: string) => {
    const value = new RegExp(`^${kind} avg10=([\\d.]+)`, "mu").exec(text)?.[1];
    return value === undefined ? undefined : Number(value);
  };
  return { some: avg10("some"), full: avg10("full") };
}

/** `memory.stat` of a cgroup, in bytes. */
export function parseKeyValues(text: string) {
  const values: Record<string, number> = {};
  for (const match of text.matchAll(/^(\w+) (\d+)$/gmu)) values[match[1]] = Number(match[2]);
  return values;
}

const SCRIPT = /^[\w.@-]+\.(?:[cm]?[jt]s|py)$/u;

/**
 * What a process is, from its command line, without any value it was given: the program's base name, the base
 * name of the script an interpreter runs, Chromium's `--type`. Never an option's value, a URL or an argument.
 */
export function processLabel(args: string) {
  const words = args.trim().split(/\s+/u);
  const program = path.basename(words[0] ?? "").replace(/:$/u, "").replace(/[^\w.@+-]/gu, "").slice(0, 32) || "?";
  // The native stack's services run through the dynamic loader: the program is the file it loads.
  if (/^ld-linux[\w.-]*$/u.test(program)) {
    const valued = new Set(["--library-path", "--preload", "--argv0", "--audit", "--inhibit-rpath"]);
    const loaded = words.slice(1).find((word, index, rest) => !word.startsWith("-") && !valued.has(rest[index - 1] ?? ""));
    const name = loaded && path.basename(loaded).replace(/[^\w.@+-]/gu, "").slice(0, 32);
    return name ? `${name} (ld.so)` : program;
  }
  if (/^(?:node|nodejs|bun|deno|python\d?(?:\.\d+)?|tsx)$/u.test(program)) {
    const script = words.slice(1).find((word) => !word.startsWith("-") && SCRIPT.test(path.basename(word)));
    const bin = words.slice(1).find((word) => !word.startsWith("-") && /\/(?:\.bin|bin)\/[\w.-]+$/u.test(word));
    const name = script ?? bin;
    return name ? `${program} ${path.basename(name)}` : program;
  }
  if (/^(?:chrome|chromium|chrome_crashpad_handler|headless_shell|chrome-headless-shell)$/u.test(program)) {
    const type = /--type=([\w-]+)/u.exec(args)?.[1];
    return type ? `${program} ${type}` : program;
  }
  return program;
}

export interface ProcessGroup { label: string; count: number; rssKiB: number }

/** `ps -eo rss=,args=` grouped by label, largest first. */
export function groupProcesses(psOutput: string): ProcessGroup[] {
  const groups = new Map<string, ProcessGroup>();
  for (const line of psOutput.split("\n")) {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line);
    if (!match) continue;
    const label = processLabel(match[2]);
    const group = groups.get(label) ?? { label, count: 0, rssKiB: 0 };
    group.count += 1;
    group.rssKiB += Number(match[1]);
    groups.set(label, group);
  }
  return [...groups.values()].sort((left, right) => right.rssKiB - left.rssKiB);
}

const mib = (bytes: number | undefined) => (bytes === undefined ? undefined : Math.round(bytes / MIB));
const gib = (valueMiB: number | undefined) => (valueMiB === undefined ? "n/a" : `${(valueMiB / 1024).toFixed(1)} GiB`);

function read(file: string) {
  try { return fs.readFileSync(file, "utf8"); } catch { return undefined; }
}

/** One sample of the machine and of the command's cgroup, if any. */
export function takeSample(cgroup: string | undefined, diskPath: string, now = new Date()): Sample {
  const memory = parseMeminfo(read("/proc/meminfo") ?? "");
  const pressure = parsePressure(read("/proc/pressure/memory") ?? "");
  const stat = cgroup ? parseKeyValues(read(path.join(cgroup, "memory.stat")) ?? "") : {};
  const number = (text: string | undefined) => (text === undefined || !/^\d+\s*$/u.test(text) ? undefined : Number(text));
  let diskFreeMiB: number | undefined;
  try { const disk = fs.statfsSync(diskPath); diskFreeMiB = mib(disk.bavail * disk.bsize); } catch { /* Unknown. */ }
  const kib = (name: string) => (memory[name] === undefined ? undefined : Math.round(memory[name] / 1024));
  return {
    time: now.toISOString(),
    usedMiB: memory.MemTotal !== undefined && memory.MemAvailable !== undefined ? Math.round((memory.MemTotal - memory.MemAvailable) / 1024) : undefined,
    availableMiB: kib("MemAvailable"),
    swapUsedMiB: memory.SwapTotal !== undefined && memory.SwapFree !== undefined ? Math.round((memory.SwapTotal - memory.SwapFree) / 1024) : undefined,
    cachedMiB: kib("Cached"),
    psiSomeAvg10: pressure.some,
    psiFullAvg10: pressure.full,
    load1: Number(read("/proc/loadavg")?.split(" ")[0]) || undefined,
    cgroupMiB: cgroup ? mib(number(read(path.join(cgroup, "memory.current")))) : undefined,
    cgroupAnonMiB: mib(stat.anon),
    cgroupFileMiB: mib(stat.file),
    cgroupSwapMiB: cgroup ? mib(number(read(path.join(cgroup, "memory.swap.current")))) : undefined,
    diskFreeMiB,
  };
}

export function sampleLine(sample: Sample) {
  return `${SAMPLE_COLUMNS.map((column) => sample[column] ?? "").join("\t")}\n`;
}

/** The extremes of a run's samples. */
export function summarizeSamples(samples: readonly Sample[]) {
  const max = (column: keyof Sample) => {
    const values = samples.map((sample) => sample[column]).filter((value): value is number => typeof value === "number");
    return values.length ? Math.max(...values) : undefined;
  };
  const min = (column: keyof Sample) => {
    const values = samples.map((sample) => sample[column]).filter((value): value is number => typeof value === "number");
    return values.length ? Math.min(...values) : undefined;
  };
  const peak = samples.reduce<Sample | undefined>((best, sample) => ((sample.usedMiB ?? -1) > (best?.usedMiB ?? -1) ? sample : best), undefined);
  return {
    count: samples.length, peak,
    swapUsedMiB: max("swapUsedMiB"), cgroupMiB: max("cgroupMiB"), cgroupAnonMiB: max("cgroupAnonMiB"),
    psiSomeAvg10: max("psiSomeAvg10"), psiFullAvg10: max("psiFullAvg10"), load1: max("load1"), diskFreeMiB: min("diskFreeMiB"),
  };
}

export interface Machine { cores: number; memoryMiB: number; swapMiB: number; kernel: string }

export function describeMachine(): Machine {
  const memory = parseMeminfo(read("/proc/meminfo") ?? "");
  return {
    cores: os.availableParallelism(),
    memoryMiB: Math.round((memory.MemTotal ?? os.totalmem() / 1024) / 1024),
    swapMiB: Math.round((memory.SwapTotal ?? 0) / 1024),
    kernel: os.release(),
  };
}

export interface GuardResult {
  machine: Machine;
  cap: { memoryMaxMiB?: number; swapMaxMiB?: number; problem?: string };
  summary: ReturnType<typeof summarizeSamples>;
  peakGroups: ProcessGroup[];
  cgroupPeakMiB?: number;
  oomKills: number;
  oomLines: string[];
  exitCode: number;
}

/** The report, as text for the step's log and as Markdown for the job summary. */
export function formatReport(result: GuardResult, markdown = false) {
  const { machine, cap, summary } = result;
  const peak = summary.peak;
  const capText = cap.problem ? `none (${cap.problem})`
    : cap.memoryMaxMiB === undefined ? "none (measure only)"
      : `memory.max ${gib(cap.memoryMaxMiB)}, swap ${cap.swapMaxMiB === undefined ? "unlimited" : gib(cap.swapMaxMiB)}`;
  const lines = [
    `Runner: ${machine.cores} cores, ${gib(machine.memoryMiB)} memory, ${gib(machine.swapMiB)} swap, kernel ${machine.kernel}.`,
    `Journeys cgroup cap: ${capText}.`,
    `Peak used memory: ${gib(peak?.usedMiB)} of ${gib(machine.memoryMiB)} at ${peak?.time ?? "n/a"} (available ${gib(peak?.availableMiB)}, page cache ${gib(peak?.cachedMiB)}).`,
    `Journeys cgroup: peak ${gib(result.cgroupPeakMiB ?? summary.cgroupMiB)}, anonymous at most ${gib(summary.cgroupAnonMiB)}.`,
    `Swap used at most ${gib(summary.swapUsedMiB)}; memory pressure avg10 at most some ${summary.psiSomeAvg10 ?? "n/a"} % / full ${summary.psiFullAvg10 ?? "n/a"} %; load1 at most ${summary.load1 ?? "n/a"}; free disk at least ${gib(summary.diskFreeMiB)}.`,
    `Out-of-memory kills in the journeys cgroup: ${result.oomKills}. Samples: ${summary.count}, every ${SAMPLE_MS / 1000} s. Command exit code: ${result.exitCode}.`,
  ];
  const groups = result.peakGroups.slice(0, TOP_LABELS);
  if (!markdown) {
    return [
      "TesterArmy memory guard (issue #715)", ...lines.map((line) => `  ${line}`),
      "  Resident memory at the peak, by process (RSS counts shared pages in each process):",
      ...groups.map((group) => `    ${gib(group.rssKiB / 1024).padStart(9)}  ${String(group.count).padStart(3)} × ${group.label}`),
      ...(result.oomLines.length ? ["  Kernel out-of-memory lines:", ...result.oomLines.map((line) => `    ${line}`)] : []),
    ].join("\n");
  }
  return [
    "### TesterArmy memory guard (issue #715)", "", ...lines.map((line) => `- ${line}`), "",
    "| Resident at the peak | Processes | Process |", "| ---: | ---: | --- |",
    ...groups.map((group) => `| ${gib(group.rssKiB / 1024)} | ${group.count} | \`${group.label}\` |`),
    ...(result.oomLines.length ? ["", "Kernel out-of-memory lines:", "", "```", ...result.oomLines, "```"] : []), "",
  ].join("\n");
}

/** Kernel lines of out-of-memory kills, scrubbed and bounded. */
export function oomKernelLines(dmesg: string) {
  return dmesg.split("\n").filter((line) => /out of memory|oom-kill|killed process/iu.test(line))
    .slice(-20).map((line) => scrubDiagnosticText(line).slice(0, 240));
}

function sudo(args: string[], input?: string) {
  return execFileSync("sudo", ["-n", ...args], {
    input, encoding: "utf8", timeout: 10_000, stdio: ["pipe", "pipe", "pipe"], env: { PATH: SAFE_PATH, LC_ALL: "C", NODE_ENV: "production" },
  });
}

/** A cgroup of its own for the command, `memory.max` set when a reserve is given; or why there is none. */
function prepareCgroup(name: string, memoryMaxMiB: number | undefined, swapMaxMiB: number | undefined) {
  const controllers = read(path.join(CGROUP_ROOT, "cgroup.subtree_control")) ?? "";
  if (!controllers.split(/\s+/u).includes("memory")) return { problem: "no cgroup v2 memory controller" };
  const cgroup = path.join(CGROUP_ROOT, name);
  try {
    sudo(["mkdir", "-p", cgroup]);
    sudo(["tee", path.join(cgroup, "memory.max")], memoryMaxMiB === undefined ? "max\n" : `${memoryMaxMiB * MIB}\n`);
    if (swapMaxMiB !== undefined) sudo(["tee", path.join(cgroup, "memory.swap.max")], `${swapMaxMiB * MIB}\n`);
    return { cgroup };
  } catch (error) {
    return { problem: `cgroup not created: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}` };
  }
}

export interface GuardOptions {
  command: string[];
  reserveMiB?: number;
  swapMaxMiB?: number;
  watchDirectory: string;
}

/** Runs the command under the guard and returns the report's data; never throws for a sampling problem. */
export async function runGuarded(options: GuardOptions): Promise<GuardResult> {
  const machine = describeMachine();
  const memoryMaxMiB = options.reserveMiB === undefined ? undefined : machine.memoryMiB - options.reserveMiB;
  const prepared = prepareCgroup(`army-journeys-${process.pid}`, memoryMaxMiB, options.swapMaxMiB);
  const cgroup = "cgroup" in prepared ? prepared.cgroup : undefined;
  const cap = { memoryMaxMiB: cgroup ? memoryMaxMiB : undefined, swapMaxMiB: cgroup ? options.swapMaxMiB : undefined,
    problem: "problem" in prepared ? prepared.problem : undefined };
  if (cap.problem) console.log(`::warning::TesterArmy memory guard: the journeys run without a cgroup (${cap.problem}).`);

  fs.mkdirSync(options.watchDirectory, { recursive: true, mode: 0o700 });
  const samplesFile = path.join(options.watchDirectory, MEMORY_SAMPLES_FILE);
  const peakFile = path.join(options.watchDirectory, MEMORY_PEAK_FILE);
  fs.writeFileSync(samplesFile, `${SAMPLE_COLUMNS.join("\t")}\n`);
  const samples: Sample[] = [];
  let peakGroups: ProcessGroup[] = [];
  let peakUsed = -1;
  const sample = () => {
    try {
      const current = takeSample(cgroup, process.cwd());
      samples.push(current);
      fs.appendFileSync(samplesFile, sampleLine(current));
      // The process list of the highest sample, taken right after it.
      if ((current.usedMiB ?? -1) >= peakUsed) {
        peakUsed = current.usedMiB ?? peakUsed;
        execFile("ps", ["-eo", "rss=,args="], { encoding: "utf8", timeout: 4_000, maxBuffer: 8 * MIB, env: { PATH: SAFE_PATH, LC_ALL: "C", NODE_ENV: "production" } },
          (error, stdout) => {
            if (error) return;
            peakGroups = groupProcesses(stdout);
            try {
              fs.writeFileSync(peakFile, `Peak of ${current.time}: used ${gib(current.usedMiB)}\n${peakGroups.slice(0, 30)
                .map((group) => `${String(group.rssKiB).padStart(10)} KiB ${String(group.count).padStart(3)} × ${group.label}`).join("\n")}\n`);
            } catch { /* The report keeps it in memory. */ }
          });
      }
    } catch { /* A failed sample never stops the step. */ }
  };
  sample();
  const timer = setInterval(sample, SAMPLE_MS);

  const [program, ...args] = options.command;
  // The child moves itself into the cgroup before it starts the command: every process the command starts,
  // daemons included, is charged to it. The sampler (this process) stays outside.
  const child = cgroup
    ? spawn("sh", ["-c", 'printf "%s\\n" "$$" | sudo -n tee "$0/cgroup.procs" > /dev/null || echo "::warning::TesterArmy memory guard: the journeys could not join their cgroup." >&2; exec "$@"', cgroup, program, ...args], { stdio: "inherit" })
    : spawn(program, args, { stdio: "inherit" });
  const forward = (signal: NodeJS.Signals) => () => { child.kill(signal); };
  const onInt = forward("SIGINT");
  const onTerm = forward("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  const exitCode = await new Promise<number>((resolve) => {
    child.once("error", (error) => { console.error(`TesterArmy memory guard: ${error.message}`); resolve(127); });
    child.once("close", (code, signal) => resolve(code ?? (signal ? 128 + (os.constants.signals[signal] ?? 0) : 1)));
  });
  process.off("SIGINT", onInt);
  process.off("SIGTERM", onTerm);
  clearInterval(timer);
  sample();

  const events = cgroup ? parseKeyValues(read(path.join(cgroup, "memory.events")) ?? "") : {};
  const oomKills = events.oom_kill ?? 0;
  let oomLines: string[] = [];
  try { oomLines = oomKernelLines(sudo(["dmesg", "-T"])); } catch { /* No kernel log without sudo. */ }
  const peakText = cgroup ? read(path.join(cgroup, "memory.peak")) : undefined;
  return {
    machine, cap, summary: summarizeSamples(samples), peakGroups,
    cgroupPeakMiB: peakText && /^\d+\s*$/u.test(peakText) ? mib(Number(peakText)) : undefined,
    oomKills, oomLines, exitCode,
  };
}

function parseArguments(argv: string[]) {
  const separator = argv.indexOf("--");
  if (separator === -1 || separator === argv.length - 1) throw new Error("Usage: memory-guard.ts [--reserve-mib N] [--swap-max-mib N] -- <command…>");
  const options = argv.slice(0, separator);
  const value = (name: string) => {
    const index = options.indexOf(name);
    if (index === -1) return undefined;
    const text = options[index + 1];
    if (!text || !/^\d{1,6}$/u.test(text)) throw new Error(`${name} takes a whole number of MiB.`);
    return Number(text);
  };
  return { reserveMiB: value("--reserve-mib"), swapMaxMiB: value("--swap-max-mib"), command: argv.slice(separator + 1) };
}

async function main(argv: string[]) {
  const parsed = parseArguments(argv);
  const watchDirectory = process.env.ARMY_HANG_WATCH_DIR?.trim() || path.join(process.env.RUNNER_TEMP || os.tmpdir(), "army-hang-watch");
  const result = await runGuarded({ ...parsed, watchDirectory });
  console.log(formatReport(result));
  try {
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, formatReport(result, true));
    if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `oom_kills=${result.oomKills}\n`);
  } catch { /* The log keeps the report. */ }
  if (result.oomKills > 0) {
    const killed = [...new Set(result.oomLines.map((line) => /Killed process \d+ \(([^)]+)\)/u.exec(line)?.[1]).filter(Boolean))];
    console.log(`::error::TesterArmy memory guard: the journeys ran out of their ${gib(result.cap.memoryMaxMiB)} and the kernel killed ${result.oomKills} process(es)${killed.length ? ` (${killed.join(", ")})` : ""} (issue #715).`);
    process.exitCode = result.exitCode || 1;
    return;
  }
  process.exitCode = result.exitCode;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  });
}
