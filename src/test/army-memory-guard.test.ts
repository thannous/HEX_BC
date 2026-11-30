import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  formatReport, groupProcesses, oomKernelLines, parseKeyValues, parseMeminfo, parsePressure, processLabel, summarizeSamples,
  type GuardResult, type Sample,
} from "../../scripts/tester-army/memory-guard";

const sample = (time: string, usedMiB: number, extra: Partial<Sample> = {}): Sample => ({
  time, usedMiB, availableMiB: 16_000 - usedMiB, swapUsedMiB: 0, cachedMiB: 2_000, psiSomeAvg10: 0, psiFullAvg10: 0, load1: 2,
  cgroupMiB: undefined, cgroupAnonMiB: undefined, cgroupFileMiB: undefined, cgroupSwapMiB: undefined, diskFreeMiB: 20_000, ...extra,
});

describe("memory guard readings (issue #715)", () => {
  it("reads meminfo, pressure and cgroup counters", () => {
    expect(parseMeminfo("MemTotal:       16374972 kB\nMemAvailable:   12000000 kB\nActive(anon):  10 kB\n"))
      .toEqual({ MemTotal: 16374972, MemAvailable: 12000000, "Active(anon)": 10 });
    expect(parsePressure("some avg10=1.50 avg60=0.20 avg300=0.00 total=1\nfull avg10=0.25 avg60=0.00 avg300=0.00 total=1\n"))
      .toEqual({ some: 1.5, full: 0.25 });
    expect(parseKeyValues("anon 1048576\nfile 2097152\n")).toEqual({ anon: 1048576, file: 2097152 });
  });

  it("labels a process by its program, its script's base name or Chromium's type, never by a value it was given", () => {
    expect(processLabel("node --import tsx scripts/run-tester-army-ci.ts critical --shard 3/5")).toBe("node run-tester-army-ci.ts");
    expect(processLabel("/opt/hostedtoolcache/node/26.12.1/x64/bin/node /home/runner/work/x/node_modules/.bin/next start")).toBe("node next");
    expect(processLabel("/home/runner/.cache/ms-playwright/chromium-1/chrome-linux/chrome --type=renderer --user-data-dir=/tmp/x")).toBe("chrome renderer");
    expect(processLabel("postgres: runner postgres 127.0.0.1(5432) idle")).toBe("postgres");
    expect(processLabel("next-server (v16.0.0)")).toBe("next-server");
    for (const args of [
      "node --password=hunter2-not-real app.js", "node -e console.log('super-secret-jwt-token')",
      "gotrue --jwt-secret s3cret-value", "sh -c PGPASSWORD=s3cret-value psql postgresql://u:p@127.0.0.1/db",
    ]) {
      expect(processLabel(args)).not.toMatch(/hunter2|secret|PGPASSWORD|postgresql|127\.0/u);
    }
  });

  it("groups resident memory by label, largest first", () => {
    const groups = groupProcesses(" 400000 chrome --type=renderer\n 300000 chrome --type=renderer\n 900000 next-server (v16)\nbad line\n");
    expect(groups).toEqual([
      { label: "next-server", count: 1, rssKiB: 900000 },
      { label: "chrome renderer", count: 2, rssKiB: 700000 },
    ]);
  });

  it("keeps the highest sample and the extremes of the run", () => {
    const summary = summarizeSamples([
      sample("t1", 4_000, { load1: 3 }), sample("t2", 9_000, { swapUsedMiB: 120, diskFreeMiB: 18_000 }), sample("t3", 6_000, { psiFullAvg10: 4.2 }),
    ]);
    expect(summary.peak?.time).toBe("t2");
    expect(summary).toMatchObject({ count: 3, swapUsedMiB: 120, psiFullAvg10: 4.2, load1: 3, diskFreeMiB: 18_000 });
  });

  it("keeps only out-of-memory kernel lines, scrubbed", () => {
    const lines = oomKernelLines([
      "[Mon Nov 30 10:00:00 2026] eth0: link up",
      "[Mon Nov 30 10:00:01 2026] oom-kill:constraint=CONSTRAINT_MEMCG,oom_memcg=/army-journeys-42,task=chrome,pid=812,uid=1001",
      "[Mon Nov 30 10:00:01 2026] Memory cgroup out of memory: Killed process 812 (chrome) total-vm:1000kB, anon-rss:900kB",
      "[Mon Nov 30 10:00:02 2026] audit: password=hunter2-not-real out of memory",
    ].join("\n"));
    expect(lines).toHaveLength(3);
    expect(lines.join("\n")).toContain("Killed process 812 (chrome)");
    expect(lines.join("\n")).not.toContain("hunter2");
  });

  it("reports the machine, the cap, the peak and its processes", () => {
    const result: GuardResult = {
      machine: { cores: 4, memoryMiB: 15_990, swapMiB: 4_096, kernel: "6.11.0" },
      cap: { memoryMaxMiB: 14_454 },
      summary: summarizeSamples([sample("2026-11-30T10:00:00.000Z", 9_216)]),
      peakGroups: [{ label: "chrome renderer", count: 6, rssKiB: 3 * 1024 * 1024 }],
      cgroupPeakMiB: 8_800, oomKills: 1, exitCode: 1,
      oomLines: ["Memory cgroup out of memory: Killed process 812 (chrome)"],
    };
    const text = formatReport(result);
    expect(text).toContain("Runner: 4 cores, 15.6 GiB memory, 4.0 GiB swap");
    expect(text).toContain("memory.max 14.1 GiB, swap unlimited");
    expect(text).toContain("Peak used memory: 9.0 GiB of 15.6 GiB at 2026-11-30T10:00:00.000Z");
    expect(text).toContain("3.0 GiB    6 × chrome renderer");
    expect(text).toContain("Killed process 812 (chrome)");
    expect(formatReport(result, true)).toContain("| 3.0 GiB | 6 | `chrome renderer` |");
  });
});

describe("workflow wiring of the memory guard (issue #715)", () => {
  const read = (name: string) => fs.readFileSync(path.join(process.cwd(), ".github/workflows", name), "utf8");
  const guard = "run: node --import tsx scripts/tester-army/memory-guard.ts --reserve-mib 1536 --swap-max-mib 2048 -- node --import tsx scripts/run-tester-army-ci.ts";
  it("runs the critical and the full journeys capped, with 2 GiB of swap, leaving 1.5 GiB of memory to the runner", () => {
    expect(read("e2e-army-critical.yml")).toContain(`${guard} critical --shard "$ARMY_SHARD"`);
    expect(read("e2e-army-full.yml")).toContain(`${guard} full --shard "$ARMY_SHARD"`);
  });
});

describe("native stack labels", () => {
  it("names the file the dynamic loader runs", () => {
    expect(processLabel("/lib64/ld-linux-x86-64.so.2 --library-path /home/runner/.supabase/lib /home/runner/.supabase/bin/postgres -D /data")).toBe("postgres (ld.so)");
    expect(processLabel("/lib64/ld-linux-x86-64.so.2 /home/runner/.supabase/bin/gotrue")).toBe("gotrue (ld.so)");
  });
});
