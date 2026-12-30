import "server-only";

import { spawn } from "node:child_process";
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

import { localProfileRuntime } from "@/lib/ai/local-profile-root";
import { isLocalChatGptEnabled } from "@/lib/ai/chatgpt-local-auth";
import type { ApiKeyProvider } from "@/lib/ai/access/api-key-errors";
import { ApiKeySecret } from "@/lib/ai/access/api-key-secret";

// The Mac's Keychain holds only a random encryption key under a separate service.
// The API key is encrypted in the local profile, scoped to the member, tenant and connection.
// - Read: `find-generic-password -w` prints the value on its standard output.
// - Write: `security -i` reads its command from standard input, so the value is
//   in no argument (visible to `ps`), no environment, no file. It travels as
//   hexadecimal (-X) and updates the item in place (-U). The interactive mode's
//   exit status does not prove the command ran: every write is read back.
// - The exit status of `security` is the low byte of the Keychain status:
//   44 item not found, 36 interaction not allowed (locked, no session),
//   51 authorization failed, 128 cancelled. Its messages are localized and
//   never read; its standard error is discarded.
// A managed local server can instead protect the same field with a dedicated, server-only master key.
// The client never chooses the protection or receives the encrypted record.

export const PROFILE_KEY_SERVICE = "fr.mergeone.ai-profile-encryption";
type SealedConnection = { connection_id: string; sealed?: string };
/** `provider`: whose key the item protects, OpenAI's when absent. The account name binds it too. */
export type SecretItem = { service: string; account: string; provider?: ApiKeyProvider };

export class SecretStoreError extends Error {
  constructor(readonly reason: "locked" | "unavailable" | "failed" | "mismatch") {
    super(`Secret store ${reason}.`);
    this.name = "SecretStoreError";
  }
}

export interface SecretStore {
  readonly kind: "macos-profile" | "server-profile" | "e2e-memory";
  readonly profileTag?: string;
  /** Shown with the masked key: « Sur ce Mac ». */
  readonly placeLabel: string;
  read(item: SecretItem, profile: SealedConnection): Promise<ApiKeySecret | null>;
  write(item: SecretItem, secret: ApiKeySecret, connectionId: string): Promise<string | void>;
  remove(item: SecretItem): Promise<void>;
}

export type SecurityRunResult = { code: number | null; stdout: string; timedOut: boolean; spawnFailed: boolean };
export type SecurityRun = (args: readonly string[], stdin: string | null, timeoutMs: number) => Promise<SecurityRunResult>;

const SECURITY = "/usr/bin/security";
/** An unlock dialog left open: the request answers « Déverrouillez le Trousseau » instead of hanging. */
const TIMEOUT_MS = 30_000;
const MAX_STDOUT = 64 * 1024;
const ITEM_WORD = /^[A-Za-z0-9._:-]{1,200}$/;
const LABEL = "MergeOne-Profile-Encryption";
const LOCKED = new Set([36, 51, 128]);
const NOT_FOUND = 44;

/** A SIGKILLed process closes at once; this only bounds a broken platform, never the normal path. */
const CLOSE_AFTER_KILL_MS = 10_000;

/**
 * The real process: a minimal environment, standard error discarded. At its deadline it is killed, and the
 * answer waits for it to close, so a later command never runs beside a write still in flight.
 */
export function createSecurityRunner(spawnProcess: typeof spawn = spawn): SecurityRun {
  return (args, stdin, timeoutMs) => new Promise((resolve) => {
    let stdout = "";
    let timedOut = false;
    let settled = false;
    let backstop: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: SecurityRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(backstop);
      resolve(result);
    };
    const child = spawnProcess(SECURITY, [...args], {
      // Only what the tool needs to find the member's login Keychain; nothing of the server's own environment.
      env: { NODE_ENV: process.env.NODE_ENV, HOME: process.env.HOME ?? "", USER: process.env.USER ?? "", LOGNAME: process.env.LOGNAME ?? "",
        PATH: "/usr/bin:/bin", LANG: "C" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
      backstop = setTimeout(() => finish({ code: null, stdout: "", timedOut: true, spawnFailed: false }), CLOSE_AFTER_KILL_MS);
    }, timeoutMs);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (stdout.length < MAX_STDOUT) stdout += chunk;
    });
    child.on("error", () => finish({ code: null, stdout: "", timedOut, spawnFailed: !timedOut }));
    child.on("close", (code: number | null) => finish(timedOut ? { code: null, stdout: "", timedOut: true, spawnFailed: false }
      : { code, stdout, timedOut: false, spawnFailed: false }));
    child.stdin?.on("error", () => undefined);
    child.stdin?.end(stdin ?? "");
  });
}

const runSecurity = createSecurityRunner();

function checkItem(item: SecretItem) {
  if (item.service !== PROFILE_KEY_SERVICE || !ITEM_WORD.test(item.account)) throw new SecretStoreError("failed");
}

function failureOf(result: SecurityRunResult): SecretStoreError {
  if (result.spawnFailed) return new SecretStoreError("unavailable");
  if (result.timedOut || (result.code !== null && LOCKED.has(result.code))) return new SecretStoreError("locked");
  return new SecretStoreError("failed");
}

/** Only the submitted field supplies API key bytes. The OS protects an independent random key per save. */
export function createMacosProfileStore(run: SecurityRun = runSecurity): SecretStore {
  return encryptedProfile({
    kind: "macos-profile",
    placeLabel: "Sur ce Mac",
    async read(item) {
      const result = await run(["find-generic-password", "-s", item.service, "-a", item.account, "-w"], null, TIMEOUT_MS);
      if (result.code === NOT_FOUND) return null;
      if (result.code !== 0) throw failureOf(result);
      return result.stdout.replace(/\n$/, "");
    },
    async write(item, value) {
      const hex = Buffer.from(value, "utf8").toString("hex");
      const result = await run(["-i"], `add-generic-password -U -s ${item.service} -a ${item.account} -l ${LABEL} -X ${hex}\n`, TIMEOUT_MS);
      if (result.code !== 0) throw failureOf(result);
    },
    async remove(item) {
      const result = await run(["delete-generic-password", "-s", item.service, "-a", item.account], null, TIMEOUT_MS);
      if (result.code === 0 || result.code === NOT_FOUND) return;
      throw failureOf(result);
    },
  });
}

type Protection = Pick<SecretStore, "placeLabel" | "remove"> & ({
  kind: "macos-profile" | "e2e-memory";
  read(item: SecretItem): Promise<string | null>;
  write(item: SecretItem, value: string): Promise<void>;
} | { kind: "server-profile"; tag: string; derive(item: SecretItem, id: string): Buffer });

function associatedData(item: SecretItem, connectionId: string) {
  return Buffer.from(JSON.stringify(["v1", item.service, item.account, connectionId]));
}

function serverProfile(material: string): SecretStore | null {
  // A separately provisioned 256-bit deployment secret, never an API key, password or service-role key.
  if (!/^[A-Za-z0-9+/]{43}=$/.test(material)) return null;
  const master = Buffer.from(material, "base64");
  if (master.toString("base64") !== material || new Set(master).size < 2) return null;
  const tag = "server1-" + createHmac("sha256", master).update("MergeOne local profile binding v1").digest("hex").slice(0, 32);
  return encryptedProfile({
    tag, kind: "server-profile", placeLabel: "Sur ce serveur",
    derive(item, id) {
      return Buffer.from(hkdfSync("sha256", master, Buffer.from(id), associatedData(item, id), 32));
    },
    // The per-connection key is derived in memory. Removing the encrypted field deletes the credential.
    async remove() {},
  });
}

function encryptedProfile(protection: Protection): SecretStore {
  const profileTag = protection.kind === "server-profile" ? protection.tag : protection.kind === "macos-profile" ? "mac1" : "test1";
  const format = profileTag + ".";
  async function unlock(item: SecretItem, id: string) {
    if (protection.kind === "server-profile") return protection.derive(item, id);
    const material = await protection.read(item);
    if (material === null) return null;
    if (!/^v1\.[A-Za-z0-9_-]{43}$/.test(material)) throw new SecretStoreError("mismatch");
    return Buffer.from(material.slice(3), "base64url");
  }
  async function read(item: SecretItem, profile: SealedConnection) {
    checkItem(item);
    const { sealed, connection_id } = profile;
    if (!sealed?.startsWith(format)) throw new SecretStoreError("mismatch");
    const key = await unlock(item, connection_id);
    if (!key) return null;
    try {
      const encoded = sealed.slice(format.length);
      const bytes = Buffer.from(encoded, "base64url");
      if (bytes.length <= 28 || bytes.toString("base64url") !== encoded) throw new SecretStoreError("mismatch");
      const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 });
      decipher.setAAD(associatedData(item, connection_id));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      try {
        const value = ApiKeySecret.fromStore(plaintext.toString("utf8"), item.provider);
        if (!value) throw new SecretStoreError("mismatch");
        return value;
      } finally { plaintext.fill(0); }
    } catch { throw new SecretStoreError("mismatch"); }
    finally { key.fill(0); }
  }
  return {
    kind: protection.kind, placeLabel: protection.placeLabel, profileTag,
    read,
    async write(item, secret, connectionId) {
      checkItem(item);
      const key = protection.kind === "server-profile" ? protection.derive(item, connectionId) : randomBytes(32);
      try {
        const nonce = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
        cipher.setAAD(associatedData(item, connectionId));
        const encrypted = Buffer.concat([cipher.update(secret.reveal("profile-encryption"), "utf8"), cipher.final()]);
        const sealed = format + Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url");
        if (protection.kind !== "server-profile") await protection.write(item, "v1." + key.toString("base64url"));
        const stored = await read(item, { sealed, connection_id: connectionId }).catch(error => {
          // A failed candidate never invalidates the previously saved connection.
          if (error instanceof SecretStoreError && error.reason === "mismatch") throw new SecretStoreError("failed");
          throw error;
        });
        if (!stored?.equals(secret)) throw new SecretStoreError("failed");
        return sealed;
      } finally { key.fill(0); }
    },
    async remove(item) {
      checkItem(item);
      return protection.remove(item);
    },
  };
}

// ---------------------------------------------------------------------------
// The TesterArmy journey's store. CI runs on Linux without a Keychain, so the
// journey's preload (e2e/army/local/api-key-provider-fixture.mjs, loaded with
// NODE_OPTIONS --import into its own development server) puts an in-memory
// store on this global. It is honoured only when all hold: not a production
// build, the local integration enabled (isLocalChatGptEnabled: any development
// server, CI included, or an explicit opt-in outside CI), E2E_ARMY=1 — and the
// object exists, which takes code run inside the server process at its start.
// No setting alone turns it on, it writes nothing to disk, and it is gone when
// the process ends. It decodes exactly what this code writes: it proves the
// wiring, not the behaviour of the real Keychain.

export const E2E_SECRET_STORE = Symbol.for("mergeone.e2e.aiSecretStore");

type MemoryStore = {
  kind: "e2e-memory";
  placeLabel: string;
  read: (service: string, account: string) => string | null;
  write: (service: string, account: string, value: string) => void;
  remove: (service: string, account: string) => void;
};

function isMemoryStore(value: unknown): value is MemoryStore {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<MemoryStore>;
  return candidate.kind === "e2e-memory" && typeof candidate.placeLabel === "string" && typeof candidate.read === "function"
    && typeof candidate.write === "function" && typeof candidate.remove === "function";
}

function journeyStore(): SecretStore | null {
  if (process.env.NODE_ENV === "production" || process.env.E2E_ARMY !== "1" || !isLocalChatGptEnabled()) return null;
  const memory = (globalThis as Record<symbol, unknown>)[E2E_SECRET_STORE];
  if (!isMemoryStore(memory)) return null;
  return encryptedProfile({
    kind: "e2e-memory", placeLabel: memory.placeLabel,
    async read(item) { return memory.read(item.service, item.account); },
    async write(item, value) { memory.write(item.service, item.account, value); },
    async remove(item) { memory.remove(item.service, item.account); },
  });
}

let keychain: SecretStore | null = null;

/** The store of this server, or null: the key entry is then unavailable, never degraded. */
export function resolveSecretStore(host: { platform: NodeJS.Platform } = { platform: process.platform }): SecretStore | null {
  const journey = journeyStore();
  if (journey) return journey;
  const configured = process.env.MERGEONE_AI_PROFILE_ENCRYPTION_KEY;
  if (configured) {
    if (!localProfileRuntime() || process.env.E2E_ARMY || process.env.VERCEL || process.env.VERCEL_ENV ||
      process.env.VERCEL_URL || process.env.VERCEL_TARGET_ENV || process.env.NEXT_PUBLIC_VERCEL_ENV ||
      (process.env.CI && !/^(?:0|false)$/i.test(process.env.CI))) return null;
    return serverProfile(configured);
  }
  if (host.platform !== "darwin") return null;
  keychain ??= createMacosProfileStore();
  return keychain;
}
