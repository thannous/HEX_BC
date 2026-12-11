import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { readChatGptLiveProbe } from "../../e2e/army/local/chatgpt-live-probe.mts";

const now = 1_800_000_000_000;
const valid = { accessToken: "fictional-token", model: "fixture-model", expiresAt: now + 300_000 };
let directory: string;
let file: string;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  directory = mkdtempSync(path.join(tmpdir(), "mergeone-probe-"));
  mkdirSync(path.join(directory, ".private"));
  file = path.join(directory, ".private/chatgpt-local-live-probe.json");
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

it("uses fictional transport only when the file is absent, and accepts a five-minute probe", async () => {
  expect(await readChatGptLiveProbe(file)).toBeNull();
  for (const probe of [valid, { ...valid, reasoningEffort: null }, { ...valid, reasoningEffort: "medium" }]) {
    writeFileSync(file, JSON.stringify(probe));
    expect(await readChatGptLiveProbe(file, 300_000)).toEqual(probe);
  }
});

it("refuses malformed, overprivileged and expired files without echoing any input", async () => {
  const invalid = [
    { expiresAt: undefined }, { expiresAt: null }, { expiresAt: String(valid.expiresAt) },
    { expiresAt: now - 1 }, { expiresAt: now }, { expiresAt: valid.expiresAt - 1 },
    { accessToken: undefined }, { accessToken: 1 }, { accessToken: " " }, { accessToken: "a\nb" },
    { model: undefined }, { model: [] }, { model: " " }, { reasoningEffort: 1 }, { reasoningEffort: "unknown" },
    { refreshToken: "private-refresh" }, { idToken: "private-identity" }, { other: true },
  ];
  for (const text of [
    "null", "false", "[]", "malformed-credential", JSON.stringify(valid).replace(String(valid.expiresAt), "1e999"),
    ...invalid.map((fields) => JSON.stringify({ ...valid, ...fields })),
  ]) {
    writeFileSync(file, text);
    await expect(readChatGptLiveProbe(file, 300_000)).rejects.toThrow(/^Invalid live probe configuration\.$/);
  }
});

it("loads the transport in plain Node and refuses credentials outside the probe schema", () => {
  const preload = () => spawnSync(process.execPath, [
    "--import", path.resolve("e2e/army/local/chatgpt-provider-fixture.mjs"), "--eval", "",
  ], { cwd: directory, env: { NODE_ENV: "test" }, encoding: "utf8", timeout: 10_000 });
  const absent = preload();
  expect(absent.status, absent.stderr).toBe(0);
  writeFileSync(file, JSON.stringify({ ...valid, expiresAt: Number.MAX_SAFE_INTEGER, refreshToken: "private-refresh" }));
  const rejected = preload();
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain("Invalid live probe configuration.");
  expect(rejected.stderr + rejected.stdout).not.toMatch(/private-refresh|fictional-token/);
});
