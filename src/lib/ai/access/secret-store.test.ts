import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { ApiKeySecret } from "@/lib/ai/access/api-key-secret";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

import {
  createMacosProfileStore, createSecurityRunner, E2E_SECRET_STORE, resolveSecretStore, SecretStoreError, type SecurityRun, type SecurityRunResult,
} from "@/lib/ai/access/secret-store";

// The macOS Keychain through /usr/bin/security, with the process injected: no
// real Keychain is read or written here. Failure modes, written first:
// - the secret reaches a command's arguments or its environment (visible to
//   `ps` and to every child), instead of the process's standard input;
// - a write reported as done although the item holds another value (the
//   interactive mode's exit status does not prove the command ran);
// - a locked Keychain, or an unlock dialog nobody answers, reported as a
//   missing key or hanging the request;
// - a test store that an ordinary installation could switch on;
// - the secret printed by a log, a JSON response or util.inspect.

const ID = "22222222-2222-4222-8222-222222222222";
const sample = { sealed: "mac1." + "a".repeat(80), connection_id: ID };
const ITEM = { service: "fr.mergeone.ai-profile-encryption", account: "11111111-1111-4111-8111-111111111111:user-1:tenant-1:openai" };
const KEY = `sk-proj-${"Ab3_".repeat(12)}7K2F`;

function fakeSecurity(script: (args: readonly string[], stdin: string | null) => Partial<SecurityRunResult>) {
  const calls: Array<{ args: readonly string[]; stdin: string | null; timeoutMs: number }> = [];
  const run: SecurityRun = async (args, stdin, timeoutMs) => {
    calls.push({ args, stdin, timeoutMs });
    return { code: 0, stdout: "", timedOut: false, spawnFailed: false, ...script(args, stdin) };
  };
  return { run, calls };
}

/** A fake Keychain: what `add-generic-password -X` wrote is what `find-generic-password -w` reads. */
function keychainBackedSecurity(options: { readCode?: number; writeIgnored?: boolean } = {}) {
  let stored: string | null = null;
  return fakeSecurity((args, stdin) => {
    if (args[0] === "-i") {
      const hex = /-X ([0-9a-f]+)\n$/.exec(stdin ?? "")?.[1];
      if (hex && !options.writeIgnored) stored = Buffer.from(hex, "hex").toString("utf8");
      return { code: 0 };
    }
    if (args[0] === "find-generic-password") {
      if (options.readCode !== undefined) return { code: options.readCode };
      return stored === null ? { code: 44 } : { code: 0, stdout: `${stored}\n` };
    }
    if (args[0] === "delete-generic-password") {
      const had = stored !== null;
      stored = null;
      return { code: had ? 0 : 44 };
    }
    return { code: 1 };
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE];
});

describe("ApiKeySecret", () => {
  it("accepts an OpenAI key, trimmed, and refuses anything that could break a command line", () => {
    expect(ApiKeySecret.parseOpenAi(`  ${KEY}\n`).suffix).toBe("7K2F");
    for (const bad of ["", "sk-", "pk-live-abcdefghijklmnopqrstuvwxyz", `${KEY} -A`, `${KEY}\n-U`, `sk-"${"a".repeat(30)}`, 42]) {
      expect(() => ApiKeySecret.parseOpenAi(bad)).toThrow(ApiKeyError);
    }
  });

  it("never prints its value", () => {
    const secret = ApiKeySecret.parseOpenAi(KEY);
    const shown = [String(secret), `${secret}`, JSON.stringify({ secret }), inspect(secret), inspect({ nested: [secret] }, { depth: 5 })];
    for (const text of shown) expect(text).not.toContain(KEY);
  });
});

describe("macOS Keychain store", () => {
  it("writes through standard input only, then reads the item back", async () => {
    const security = keychainBackedSecurity();
    const store = createMacosProfileStore(security.run);
    const sealed = await store.write(ITEM, ApiKeySecret.parseOpenAi(KEY), ID);
    expect(typeof sealed).toBe("string");
    if (!sealed) throw new Error("Champ de profil absent");
    const [write, readBack] = security.calls;
    expect(write.args).toEqual(["-i"]);
    expect(write.args.join(" ")).not.toContain(KEY);
    // Hexadecimal data, update in place, the creating tool (not « any application ») trusted.
    expect(write.stdin).toContain(`add-generic-password -U -s ${ITEM.service} -a ${ITEM.account} -l MergeOne-Profile-Encryption -X `);
    expect(write.stdin).not.toContain(Buffer.from(KEY).toString("hex"));
    expect(sealed).not.toContain(KEY);
    expect(write.stdin).not.toContain(" -A");
    expect(write.stdin).not.toContain(KEY);
    expect(readBack.args).toEqual(["find-generic-password", "-s", ITEM.service, "-a", ITEM.account, "-w"]);
    const profile = { sealed, connection_id: ID };
    expect((await store.read(ITEM, profile))?.equals(ApiKeySecret.parseOpenAi(KEY))).toBe(true);
    const changed = "mac1." + (sealed[5] === "A" ? "B" : "A") + sealed.slice(6);
    for (const other of [{ ...profile, sealed: changed }, { ...profile, connection_id: "other" }]) {
      await expect(store.read(ITEM, other)).rejects.toMatchObject({ reason: "mismatch" });
    }
    await expect(store.read({ ...ITEM, account: "other" }, profile)).rejects.toMatchObject({ reason: "mismatch" });
    for (const call of security.calls) expect(call.args.join(" ")).not.toContain(KEY);
  });

  it("rejects a raw API key even with the expected suffix and never queries the former service", async () => {
    const security = fakeSecurity(() => ({ code: 0, stdout: KEY + "\n" }));
    const store = createMacosProfileStore(security.run);
    await expect(store.read(ITEM, { connection_id: ID })).rejects.toMatchObject({ reason: "mismatch" });
    await expect(store.read({ ...ITEM, service: "fr.mergeone.ai-api-key" }, sample)).rejects.toMatchObject({ reason: "failed" });
    expect(security.calls).toHaveLength(0);
    await expect(store.read(ITEM, sample)).rejects.toMatchObject({ reason: "mismatch" });
  });

  it("refuses a write whose interactive command exits non-zero, even if an item can be read back", async () => {
    const security = keychainBackedSecurity();
    const run: SecurityRun = async (args, stdin, timeoutMs) => {
      const result = await security.run(args, stdin, timeoutMs);
      return args[0] === "-i" ? { ...result, code: 1 } : result;
    };
    await expect(createMacosProfileStore(run).write(ITEM, ApiKeySecret.parseOpenAi(KEY), ID)).rejects.toMatchObject({ reason: "failed" });
  });

  it("reports a write the Keychain did not keep as a failure, not a success", async () => {
    const store = createMacosProfileStore(keychainBackedSecurity({ writeIgnored: true }).run);
    await expect(store.write(ITEM, ApiKeySecret.parseOpenAi(KEY), ID)).rejects.toMatchObject({ reason: "failed" });
  });

  it("tells a missing item from a locked Keychain or an unanswered unlock dialog", async () => {
    expect(await createMacosProfileStore(keychainBackedSecurity().run).read(ITEM, sample)).toBeNull();
    for (const code of [36, 51, 128]) {
      await expect(createMacosProfileStore(keychainBackedSecurity({ readCode: code }).run).read(ITEM, sample)).rejects.toMatchObject({ reason: "locked" });
    }
    const unanswered = createMacosProfileStore(fakeSecurity(() => ({ code: null, timedOut: true })).run);
    await expect(unanswered.read(ITEM, sample)).rejects.toMatchObject({ reason: "locked" });
    const missingTool = createMacosProfileStore(fakeSecurity(() => ({ code: null, spawnFailed: true })).run);
    await expect(missingTool.read(ITEM, sample)).rejects.toMatchObject({ reason: "unavailable" });
    await expect(createMacosProfileStore(keychainBackedSecurity({ readCode: 9 }).run).read(ITEM, sample)).rejects.toBeInstanceOf(SecretStoreError);
  });

  it("removes an item, and accepts one already gone", async () => {
    const security = keychainBackedSecurity();
    const store = createMacosProfileStore(security.run);
    await store.write(ITEM, ApiKeySecret.parseOpenAi(KEY), ID);
    await store.remove(ITEM);
    await store.remove(ITEM);
    expect(await store.read(ITEM, sample)).toBeNull();
  });

  it("refuses an item identity that could inject words into the interactive command", async () => {
    const security = keychainBackedSecurity();
    const store = createMacosProfileStore(security.run);
    await expect(store.write({ ...ITEM, account: "a -A" }, ApiKeySecret.parseOpenAi(KEY), ID)).rejects.toMatchObject({ reason: "failed" });
    expect(security.calls).toEqual([]);
  });
});

describe("security process", () => {
  /** A child process that ignores SIGKILL until told to close, as a process stuck in a Keychain call would for a moment. */
  function stuckChild() {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), killed: [] as string[],
      kill(signal: string) { this.killed.push(signal); return true; } });
    return child;
  }

  it("waits for the killed process to close before answering a timeout", async () => {
    const child = stuckChild();
    const run = createSecurityRunner(() => child as never);
    let settled = false;
    const result = run(["find-generic-password"], null, 10).then((value) => { settled = true; return value; });
    await vi.waitFor(() => expect(child.killed).toEqual(["SIGKILL"]));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(settled).toBe(false);
    child.emit("close", null);
    await expect(result).resolves.toMatchObject({ timedOut: true, code: null });
  });

  it("passes the command on standard input, never in the arguments or the environment", async () => {
    let seen: { args: readonly string[]; env: Record<string, string | undefined>; stdin: string } | null = null;
    const run = createSecurityRunner(((_command: string, args: readonly string[], options: { env: Record<string, string | undefined> }) => {
      const child = stuckChild();
      let stdin = "";
      child.stdin.on("data", (chunk) => { stdin += String(chunk); });
      child.stdin.on("finish", () => {
        seen = { args, env: options.env, stdin };
        child.emit("close", 0);
      });
      return child as never;
    }) as never);
    const hex = Buffer.from(KEY).toString("hex");
    await run(["-i"], `add-generic-password -X ${hex}\n`, 1_000);
    expect(seen!.args).toEqual(["-i"]);
    expect(seen!.stdin).toContain(hex);
    expect(JSON.stringify(seen!.env)).not.toContain(hex);
    expect(Object.keys(seen!.env).sort()).toEqual(["HOME", "LANG", "LOGNAME", "NODE_ENV", "PATH", "USER"]);
  });
});

describe("store resolution", () => {
  const memory = () => {
    const values = new Map<string, string>();
    return { kind: "e2e-memory", placeLabel: "Trousseau de test",
      read: (service: string, account: string) => values.get(`${service}\u0000${account}`) ?? null,
      write: (service: string, account: string, value: string) => { values.set(`${service}\u0000${account}`, value); },
      remove: (service: string, account: string) => { values.delete(`${service}\u0000${account}`); } };
  };

  it("requires a local stack and explicit opt-in for a protected server worker without Next", () => {
    for (const name of ["VITEST", "NODE_ENV", "E2E_ARMY", "NODE_TEST_CONTEXT", "CI", "VERCEL", "VERCEL_ENV",
      "VERCEL_TARGET_ENV", "VERCEL_URL", "NEXT_PUBLIC_VERCEL_ENV"]) vi.stubEnv(name, undefined);
    vi.stubEnv("MERGEONE_AI_PROFILE_ENCRYPTION_KEY", Buffer.from("1234567890abcdef".repeat(2)).toString("base64"));
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:51312");
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", undefined);
    const worker = () => resolveSecretStore({ platform: "linux" });
    expect(worker()).toBeNull();
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
    expect(worker()?.kind).toBe("server-profile");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic-project.supabase.co");
    expect(worker()).toBeNull();
  });

  it("uses the Keychain on macOS and nothing elsewhere: no weaker store", () => {
    expect(resolveSecretStore({ platform: "darwin" })?.kind).toBe("macos-profile");
    expect(resolveSecretStore({ platform: "linux" })).toBeNull();
    expect(resolveSecretStore({ platform: "win32" })).toBeNull();
  });

  it("takes the journey's in-memory store only in a local Army development server", () => {
    (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE] = memory();
    // An ordinary local installation: the injected object alone is not enough.
    vi.stubEnv("NODE_ENV", "development");
    expect(resolveSecretStore({ platform: "linux" })).toBeNull();
    vi.stubEnv("E2E_ARMY", "1");
    expect(resolveSecretStore({ platform: "linux" })?.kind).toBe("e2e-memory");
    // Never in a production build, whatever the environment says.
    vi.stubEnv("NODE_ENV", "production");
    expect(resolveSecretStore({ platform: "linux" })).toBeNull();
    expect(resolveSecretStore({ platform: "darwin" })?.kind).toBe("macos-profile");
    // Nor in a CI test process.
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("CI", "1");
    expect(resolveSecretStore({ platform: "linux" })).toBeNull();
  });

  it("ignores an injected object that is not a store", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_ARMY", "1");
    (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE] = { kind: "e2e-memory" };
    expect(resolveSecretStore({ platform: "linux" })).toBeNull();
  });
});
