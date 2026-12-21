import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { defaultAiAccessDirectory, readAiAccessFile, writeAiAccessFile } from "@/lib/ai/access/api-key-store";
import { hasLocalChatGptStore, ownerKey, readChatGptHostId, readChatGptStore, saveChatGptStore, withChatGptLock } from "@/lib/ai/chatgpt-local-store";
import { localAiStack } from "../../scripts/dev-ai-local.mjs";
import { serveEnvironment } from "../../scripts/serve-local.mjs";

const backend = {
  MERGEONE_DEV_SUPABASE_TARGET: "local", MERGEONE_DEV_QUICK_LOGIN: "1",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-public",
};
const member = { userId: "member", tenantId: "tenant" };
const host = "urn:uuid:11111111-1111-4111-8111-111111111111";
const here = process.cwd();
let home: string, main: string, work: string, admin: string;

function write(file: string, contents: string) {
  mkdirSync(join(file, ".."), { mode: 0o700, recursive: true });
  writeFileSync(file, contents, { mode: 0o600 });
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mergeone-ai-launch-")));
  vi.stubEnv("HOME", home);
  main = join(home, "principal");
  work = join(home, "branche de test");
  admin = join(main, ".git", "worktrees", "branche");
  // A local, unborn repository. Git must recognize the fixture's reciprocal worktree links.
  execFileSync("git", ["init", "-q", "--initial-branch=main", main], { env: { NODE_ENV: "test", HOME: home, PATH: process.env.PATH } });
  write(join(work, ".git"), "gitdir: " + admin + "\n");
  write(join(admin, "commondir"), "../..\n");
  write(join(admin, "gitdir"), join(work, ".git") + "\n");
  write(join(admin, "HEAD"), "ref: refs/heads/branche\n");
  write(join(home, ".supabase", "mergeone-dev", "active", "owner.json"), JSON.stringify({
    projectId: "mergeone-dev-12345678-1234-1234-1234-123456789012", configHash: "a".repeat(64), ports: { 54321: 54321 },
  }));
  write(join(main, ".private", "chatgpt-local", "host.json"), JSON.stringify(host));
  write(join(main, ".private", "chatgpt-local", ownerKey(member) + ".json"), JSON.stringify({ selectedId: null, profiles: [] }));
  write(join(main, ".private", "ai-access", ownerKey(member) + ".json"), JSON.stringify({
    schema_version: 1, next_version: 7, connections: {},
  }));
  write(join(main, ".env.local"), "MERGEONE_ASSISTANT=0\nNEXT_PUBLIC_SUPABASE_URL=https://other.example.test\n");
  process.chdir(work);
  for (const name of ["VITEST", "NODE_TEST_CONTEXT", "E2E_ARMY", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV",
    "NEXT_PUBLIC_VERCEL_ENV", "CI", "MERGEONE_DEV_HOSTS", "NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "MERGEONE_CHATGPT_LOCAL",
    "MERGEONE_LOCAL_RUNTIME", "NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME"]) vi.stubEnv(name, "");
  for (const [name, value] of Object.entries(backend)) vi.stubEnv(name, value);
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
});

afterEach(() => {
  process.chdir(here);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

describe("local AI installation for a linked worktree", () => {
  it("keeps a protected profile enrolled once in the main installation across linked launches", async () => {
    const directory = defaultAiAccessDirectory();
    const profile = await readAiAccessFile(directory, member);
    const sealed = "mac1." + "A".repeat(80);
    await writeAiAccessFile(directory, member, {
      ...profile, protection: "mac1", next_version: 8,
      connections: { openai: { provider: "openai", connection_id: "11111111-2222-4333-8444-555555555555",
        sealed, version: 7, suffix: "TEST", verification: "models_listed", models: ["fixture-model"],
        saved_at: "2026-01-01T00:00:00Z", last_test: null, last_used_at: null } },
    });
    expect(existsSync(join(work, ".private", "ai-access"))).toBe(false);
    expect(existsSync(join(main, ".private", "ai-access", ownerKey(member) + ".profile.json"))).toBe(true);
    vi.stubEnv("PORT", "3001");
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
    expect((await readAiAccessFile(defaultAiAccessDirectory(), member)).connections.openai?.sealed).toBe(sealed);
    expect((await readAiAccessFile(defaultAiAccessDirectory(), { ...member, tenantId: "other" })).connections).toEqual({});
    expect((await readAiAccessFile(defaultAiAccessDirectory(), { ...member, userId: "other" })).connections).toEqual({});
  });

  it("uses the same host and member records on different ports without copying or exposing another profile", async () => {
    const ownHost = join(work, ".private", "chatgpt-local", "host.json");
    write(ownHost, JSON.stringify("urn:uuid:unused"));
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
    for (const port of ["3001", "3018"]) {
      vi.stubEnv("PORT", port);
      expect(defaultAiAccessDirectory()).toBe(join(main, ".private", "ai-access"));
      expect(await readChatGptHostId()).toBe(host);
      expect(await hasLocalChatGptStore(member)).toBe(true);
      expect((await readAiAccessFile(defaultAiAccessDirectory(), member)).next_version).toBe(7);
      for (const other of [{ ...member, userId: "other" }, { ...member, tenantId: "other" }]) {
        expect(await hasLocalChatGptStore(other)).toBe(false);
        expect((await readAiAccessFile(defaultAiAccessDirectory(), other)).next_version).toBe(1);
      }
    }
    expect(readFileSync(ownHost, "utf8")).toBe(JSON.stringify("urn:uuid:unused"));
  });

  it("forwards the verified stack only to a loopback dev server and overwrites an inherited marker", () => {
    write(join(work, "node_modules/next/dist/bin/next"), "console.log('marker=' + process.env.MERGEONE_LOCAL_AI_STACK);\n");
    const start = (...args: string[]) => execFileSync(process.execPath, [join(here, "scripts/dev-local.mjs"), "--webpack", ...args], {
      env: { ...backend, NODE_ENV: "development", HOME: home, PATH: process.env.PATH, MERGEONE_LOCAL_AI_STACK: "forged" },
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).split("\n").find(line => line.startsWith("marker="));
    expect(start("--port", "3018")).toBe("marker=" + JSON.stringify([backend.NEXT_PUBLIC_SUPABASE_URL, work, main]));
    expect(start("--hostname", "0.0.0.0")).toBe("marker=");
  });

  it("shares only a validated local production start, never a production build on its own", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
    const { env } = serveEnvironment({ port: 3121, origin: "", quickLogin: false }, backend, {});
    expect(env.MERGEONE_ASSISTANT).toBe("1");
    for (const name of ["NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME", "MERGEONE_LOCAL_RUNTIME", "MERGEONE_LOCAL_AI_STACK"]) vi.stubEnv(name, env[name]);
    expect(defaultAiAccessDirectory()).toBe(join(main, ".private", "ai-access"));
  });

  it("declines another stack, a network listener, proxy or hosted/test launch even with inherited settings", () => {
    for (const change of [{ NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:51111" }, { NEXT_PUBLIC_SUPABASE_URL: "https://example.test" },
      { MERGEONE_DEV_QUICK_LOGIN: "0" }, { NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: "https://proxy.example.test" }]) {
      expect(localAiStack({ ...backend, ...change }, {}, {}, home)).toBe("");
    }
    for (const name of ["CI", "VITEST", "E2E_ARMY", "VERCEL", "VERCEL_ENV", "NEXT_PUBLIC_VERCEL_ENV", "MERGEONE_DEV_HOSTS"]) {
      expect(localAiStack(backend, { [name]: "1" }, {}, home)).toBe("");
      expect(localAiStack(backend, {}, { [name]: "1" }, home)).toBe("");
      vi.stubEnv(name, "1");
      expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
      vi.stubEnv(name, "");
    }
    vi.stubEnv("NODE_ENV", "test");
    expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
  });

  it("will not trust a path in the environment, a copied .git link or another Supabase origin", () => {
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", main);
    expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:51111");
    expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", backend.NEXT_PUBLIC_SUPABASE_URL);
    write(join(admin, "gitdir"), join(home, "unrelated", ".git"));
    expect(defaultAiAccessDirectory).toThrow(/ne peut plus être vérifiée/);
    expect(localAiStack(backend, {}, {}, home)).toBe("");
  });

  it.each(["ai-access", "chatgpt-local"])("keeps an independent %s installation intact, including its host", async directory => {
    write(join(work, ".private", "chatgpt-local", "host.json"), JSON.stringify("urn:uuid:local"));
    write(join(work, ".private", directory, ownerKey(member) + ".json"), "{}");
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
    expect(process.env.MERGEONE_LOCAL_AI_STACK).toBe("");
    expect(defaultAiAccessDirectory()).toBe(join(work, ".private", "ai-access"));
    expect(await readChatGptHostId()).toBe("urn:uuid:local");
  });

  it("never moves a locked profile when another server starts an independent installation", async () => {
    const filename = ownerKey(member) + ".json";
    await withChatGptLock(member, async () => {
      const current = await readChatGptStore(member);
      mkdirSync(join(work, ".private", "chatgpt-local", "concurrent.lock"), { recursive: true });
      write(join(work, ".private", "ai-access", "new.json"), "{}");
      expect(defaultAiAccessDirectory()).toBe(join(main, ".private", "ai-access"));
      expect(await readChatGptHostId()).toBe(host);
      await saveChatGptStore(member, { ...current, selectedId: "test" });
    });
    expect(existsSync(join(work, ".private", "chatgpt-local", filename))).toBe(false);
    expect(JSON.parse(readFileSync(join(main, ".private", "chatgpt-local", filename), "utf8")).selectedId).toBe("test");
  });

  it.each(["git", "marker"])("blocks a write under lock if its %s binding is lost", async source => {
    const file = join(main, ".private", "chatgpt-local", ownerKey(member) + ".json");
    const before = readFileSync(file, "utf8");
    await expect(withChatGptLock(member, async () => {
      if (source === "git") rmSync(join(admin, "gitdir"));
      else vi.stubEnv("MERGEONE_LOCAL_AI_STACK", "");
      await saveChatGptStore(member, { selectedId: "test", profiles: [] });
    })).rejects.toThrow(/ne peut plus être vérifiée/);
    expect(existsSync(join(work, ".private"))).toBe(false);
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("rejects links at the primary host and at either profile directory", () => {
    const file = join(main, ".private", "chatgpt-local", "host.json");
    rmSync(file);
    symlinkSync(join(home, "outside"), file);
    expect(defaultAiAccessDirectory).toThrow(/Lien interdit/);
    const folder = join(main, ".private", "chatgpt-local");
    rmSync(folder, { recursive: true });
    symlinkSync(join(home, "outside"), folder, "dir");
    expect(defaultAiAccessDirectory).toThrow(/non sécurisé/);
  });

  it.each([".private", ".private/chatgpt-local", ".private/ai-access"])("refuses a symbolic link at %s", directory => {
    const link = join(work, directory);
    mkdirSync(join(link, ".."), { recursive: true });
    symlinkSync(join(main, directory), link, "dir");
    vi.stubEnv("MERGEONE_LOCAL_AI_STACK", localAiStack(backend, {}, {}, home));
    expect(process.env.MERGEONE_LOCAL_AI_STACK).toBe("");
    expect(defaultAiAccessDirectory).toThrow(/non sécurisé/);
  });
});
