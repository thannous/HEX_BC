import "server-only";

import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiKeyError, isApiKeyError, type ApiKeyErrorCode } from "@/lib/ai/access/api-key-errors";
import { ApiKeySecret, maskAnswerValue } from "@/lib/ai/access/api-key-secret";
import { defaultAiAccessDirectory, withAiAccessLock, type AiAccessOwner } from "@/lib/ai/access/api-key-store";
import { readClaudeKeyFile, writeClaudeKeyFile, type ClaudeKeyFile } from "@/lib/ai/access/claude-key-store";
import { boundClaudeRequest, CLAUDE_IMAGE, CLAUDE_PRICES, claudeImageTokens, costOfClaudeUsage } from "@/lib/ai/access/claude-pricing";
import { readClaudeStream } from "@/lib/ai/access/claude-stream";
import type { ClaudeKeyAccessState } from "@/lib/ai/access/contracts";
import { PROFILE_KEY_SERVICE, resolveSecretStore, SecretStoreError, type SecretItem, type SecretStore } from "@/lib/ai/access/secret-store";
import { getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import { containsCredential, REDACTED } from "@/lib/observability/redaction";

// The Claude adapter of a member's own API key: the one place that reads the saved key and sends it, to the fixed
// origin https://api.anthropic.com, redirects refused. The key comes from the member's private file only: a key set in
// the server's environment is never used.
// - Saving a key asks for the model's description first (free, nothing generated).
// - A request is sent once and never again, whatever happens: what may have been billed is said, not retried.
// - Money: a refusal costs nothing, an answer costs what its usage says, and an answer that did not arrive whole has an
//   unknown cost (null).
// - Diagnostics: our code, the HTTP status, the request id, the model, the tokens, the cost and the duration. The
//   provider's message is read here only, to recognise a case; it is neither shown nor logged, like the key, the prompt,
//   the pictures and the answer.

const CLAUDE_ORIGIN = "https://api.anthropic.com";
const API_VERSION = "2026-10-21";
const MODEL_CHECK_MS = 15_000;
/** No byte sent nor received. Claude may take 180 s to prepare an answer's format before its first word; Node gives up at 300. */
const SILENCE_MS = 240_000;
const ANSWER_MS = 12 * 60_000;
const PIECE_BYTES = 64 * 1024;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
/** A failure to connect proves the request never left this machine. The same codes, on a « read », end a connection already open. */
const NOT_SENT = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);
/** The system calls that connect. Undefined: Node names none when several addresses refuse together, nor on a timeout. */
const CONNECTING = new Set<unknown>(["getaddrinfo", "connect", undefined]);
const UNREADABLE_FILE = "Le descriptif local de la clé était illisible : aucune clé n’est considérée comme enregistrée. Enregistrez-la de nouveau.";
const REMOVAL_DEFERRED = "Clé retirée de MergeOne : aucun nouvel appel ne l’utilisera. Sa clé de chiffrement sera supprimée à la prochaine ouverture du Trousseau.";

/** `width` and `height` are the picture's own, in pixels: they give its price. */
export type ClaudePart = { type: "text"; text: string } | { type: "image"; mimeType: "image/png" | "image/jpeg"; data: string; width: number; height: number };
export type ClaudeRequest = { effort: "low" | "medium" | "high"; system: string; parts: readonly ClaudePart[]; schema: Record<string, unknown>; maxTokens: number };
/** `text`: the JSON of a complete answer, the key masked; empty for any other outcome, which is billed all the same. */
export type ClaudeReply = { text: string; outcome: "complete" | "cut" | "refused" | "invalid"; costNanoUsd: number; tokens: number; model: string; requestId: string | null };

export interface ClaudeKeyAccess {
  /** From MergeOne's own file only: the Keychain is not opened, Claude not called. */
  state(owner: AiAccessOwner): Promise<ClaudeKeyAccessState>;
  save(owner: AiAccessOwner, input: { key: string }): Promise<ClaudeKeyAccessState>;
  remove(owner: AiAccessOwner): Promise<ClaudeKeyAccessState>;
  /**
   * `beforeSend` runs last before the request leaves: if it throws, nothing leaves and the caller gets its error as it is.
   * Any other failure is an ApiKeyError whose `costNanoUsd` is 0 (not billed) or null (unknown). An interruption by
   * `signal` is one of the two: before the request leaves, or after.
   */
  send(owner: AiAccessOwner, connection: { id: string; version: number }, request: ClaudeRequest,
    options: { beforeSend: () => Promise<void>; signal?: AbortSignal }): Promise<ClaudeReply>;
}

export type ClaudeKeyDeps = {
  secretStore: () => SecretStore | null;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  now: () => Date;
  installationId: () => Promise<string>;
  directory: () => string;
  /** The atomic write of the member's file; a test makes one fail. */
  writeFile: typeof writeClaudeKeyFile;
};

type FailureContext = { providerStatus?: number; requestId?: string | null; costNanoUsd?: number | null };

/** Not billed, unless `context` says the cost is unknown. */
const failure = (code: ApiKeyErrorCode, context: FailureContext = {}) => new ApiKeyError(code, { costNanoUsd: 0, ...context, provider: "claude" });

const KEYCHAIN_CODES = { locked: "AI_KEY_KEYCHAIN_LOCKED", unavailable: "AI_KEY_KEYCHAIN_UNAVAILABLE", failed: "AI_KEY_KEYCHAIN_FAILED",
  mismatch: "AI_KEY_PROFILE_MISMATCH" } as const;

/** Whatever fails here fails before a request is sent: with a fixed message, and at no cost. */
async function guarded<T>(effect: () => Promise<T>): Promise<T> {
  try {
    return await effect();
  } catch (error) {
    if (isApiKeyError(error)) throw error.provider === "claude" ? error : failure(error.code);
    throw failure(error instanceof SecretStoreError ? KEYCHAIN_CODES[error.reason] : "AI_KEY_UNEXPECTED");
  }
}

// ---------------------------------------------------------------------------
// Transport: the only code that sends a key.

function notSent(error: unknown) {
  const cause = (error as { cause?: { code?: unknown; syscall?: unknown } } | null)?.cause;
  return typeof cause?.code === "string" && NOT_SENT.has(cause.code) && CONNECTING.has(cause.syscall);
}

/** A short provider field that may leave this module: never the key, nothing credential-shaped. */
function safeField(value: string | null, secret: ApiKeySecret) {
  return value && PROVIDER_ID.test(value) && !containsCredential(value) && secret.maskIn(value, REDACTED) === value ? value : null;
}

async function* chunksOf(response: Response, alive: () => void) {
  const reader = response.body?.getReader();
  if (!reader) return;
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    alive();
    size += value.byteLength;
    if (size > MAX_ANSWER_BYTES) throw new Error("reply too large");
    yield value;
  }
}

async function readJson(chunks: AsyncIterable<Uint8Array>): Promise<unknown> {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk);
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}

const errorReply = z.object({ error: z.object({ message: z.string(), details: z.object({ error_code: z.string().nullish() }).nullish() }) });

/** What a refusal says, for `refusalCode` only. An unreadable one leaves the status alone to speak. */
async function readRefusal(chunks: AsyncIterable<Uint8Array>): Promise<{ message: string; code: string | null }> {
  try {
    const { error } = errorReply.parse(await readJson(chunks));
    return { message: error.message, code: error.details?.error_code ?? null };
  } catch {
    return { message: "", code: null };
  }
}

/** The organization's limit, a workspace's, and the monthly one of the account's tier (which also has a code). */
const SPEND_LIMIT_WORDS = /You have reached your (?:specified (?:workspace )?)?API usage limits/i;
const SPEND_LIMIT_CODE = "enforced_spend_limit_reached";
/** A key whose organization is disabled, or whose creator has left: said with a 400. */
const KEY_OUT_OF_USE = new Set(["organization_on_hold", "claude_code_key_creator_not_member"]);

/** https://platform.claude.com/docs/en/api/errors. Null: a failure or a status the page does not list, which may come after a bill. */
function refusalCode(status: number, { message, code }: { message: string; code: string | null }): ApiKeyErrorCode | null {
  if (status === 401 || (status === 400 && code !== null && KEY_OUT_OF_USE.has(code))) return "AI_KEY_REFUSED";
  if (status === 402) return "AI_KEY_SPEND_LIMIT";
  if (status === 403 || status === 404) return "AI_KEY_MODEL_FORBIDDEN";
  if ((status === 400 || status === 429) && (code === SPEND_LIMIT_CODE || SPEND_LIMIT_WORDS.test(message))) return "AI_KEY_SPEND_LIMIT";
  if (status === 429 || status === 529) return "AI_KEY_RATE_LIMITED";
  if (status === 400 && /data retention/i.test(message)) return "AI_KEY_RETENTION";
  if (status === 400 && /anthropic-workspace-id/i.test(message)) return "AI_KEY_WORKSPACE";
  return [400, 409, 413].includes(status) ? "AI_KEY_REQUEST_REJECTED" : null;
}

/**
 * The body, sent piece by piece as the line takes it: each one is a sign of life. A body given whole is sent again by Node on
 * a 421, and past 10 MB, over HTTP/2, loses a refusal that comes before its end.
 */
function inPieces(body: Uint8Array, alive: () => void) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      alive();
      if (sent === body.length) return controller.close();
      const piece = body.subarray(sent, sent + PIECE_BYTES);
      sent += piece.length;
      controller.enqueue(piece);
    },
  }, { highWaterMark: 0 });
}

/** One request, never resent. `lost`: what is said when it left and no whole answer came back. */
async function transmit<T>(deps: ClaudeKeyDeps, secret: ApiKeySecret, path: string,
  request: { body?: string; limitMs: number; lost: (context: FailureContext) => ApiKeyError; signal?: AbortSignal },
  read: (chunks: AsyncIterable<Uint8Array>) => Promise<T>): Promise<{ answer: T; requestId: string | null }> {
  const watch = new AbortController();
  const stop = () => watch.abort();
  const limit = setTimeout(stop, request.limitMs);
  const silence = setTimeout(stop, SILENCE_MS);
  const alive = () => { silence.refresh(); };
  const body = request.body === undefined ? null : new TextEncoder().encode(request.body);
  try {
    const response = await deps.fetch(`${CLAUDE_ORIGIN}${path}`, {
      method: body ? "POST" : "GET",
      headers: { "x-api-key": secret.reveal("claude-request"), "anthropic-version": API_VERSION,
        ...(body ? { "content-type": "application/json", "content-length": String(body.length) } : {}) },
      ...(body ? { body: inPieces(body, alive), duplex: "half" } : {}),
      signal: request.signal ? AbortSignal.any([watch.signal, request.signal]) : watch.signal, cache: "no-store", redirect: "error",
    }).catch((error: unknown) => {
      throw notSent(error) ? failure("AI_KEY_UNREACHABLE") : request.lost({});
    });
    const requestId = safeField(response.headers.get("request-id"), secret);
    const context = { providerStatus: response.status, requestId };
    if (response.status !== 200) {
      const code = refusalCode(response.status, await readRefusal(chunksOf(response, alive)));
      throw code ? failure(code, context) : request.lost(context);
    }
    try {
      return { answer: await read(chunksOf(response, alive)), requestId };
    } catch {
      throw request.lost(context);
    }
  } finally {
    clearTimeout(limit);
    clearTimeout(silence);
    // Nothing outlives the result: neither a connection Claude keeps open, nor the rest of the pictures it has refused.
    stop();
  }
}

const modelReply = z.object({ type: z.literal("model") });

/** Free, and generates nothing: whether this key reaches the model. */
async function checkModel(deps: ClaudeKeyDeps, secret: ApiKeySecret) {
  await transmit(deps, secret, `/v1/models/${CLAUDE_PRICES.model}`, { limitMs: MODEL_CHECK_MS,
    lost: (context) => failure("AI_KEY_PROVIDER_FAILED", context) }, async (chunks) => modelReply.parse(await readJson(chunks)));
}

function requestBody(request: ClaudeRequest) {
  const content = request.parts.map((part) => {
    if (part.type === "text") return { type: "text", text: part.text };
    // Claude would refuse or reduce it: a request that cannot be read as it was priced does not leave.
    if (part.data.length > CLAUDE_IMAGE.maxBase64 || Math.max(part.width, part.height) > CLAUDE_IMAGE.maxEdgePx
      || claudeImageTokens(part) > CLAUDE_IMAGE.maxTokens) throw failure("AI_KEY_REQUEST_REJECTED");
    return { type: "image", source: { type: "base64", media_type: part.mimeType, data: part.data }, transformations: { oversized_image: "error" } };
  });
  return JSON.stringify({ model: CLAUDE_PRICES.model, max_tokens: request.maxTokens, stream: true, system: request.system,
    messages: [{ role: "user", content }],
    output_config: { effort: request.effort, format: { type: "json_schema", schema: request.schema } } });
}

const OUTCOMES = new Map<string | null, ClaudeReply["outcome"]>([["end_turn", "complete"], ["max_tokens", "cut"],
  ["model_context_window_exceeded", "cut"], ["refusal", "refused"]]);

/**
 * The answer decoded, then masked: neither an escape nor a deep nesting can hide the key. Null when it is not JSON. A plan's
 * « Bearer bracket » is kept, as with an OpenAI key: an answer already paid for is not thrown away for two words.
 */
function readableText(text: string, secret: ApiKeySecret) {
  try {
    return secret.maskIn(JSON.stringify(maskAnswerValue(JSON.parse(text), secret)), REDACTED);
  } catch {
    return null;
  }
}

async function ask(deps: ClaudeKeyDeps, secret: ApiKeySecret, body: string, signal?: AbortSignal): Promise<ClaudeReply> {
  const { answer, requestId } = await transmit(deps, secret, "/v1/messages", { body, limitMs: ANSWER_MS, signal,
    lost: (context) => failure("AI_KEY_RESPONSE_LOST", { ...context, costNanoUsd: null }) }, readClaudeStream);
  const { input, cacheRead, cacheWrite, output } = answer.usage;
  const outcome = OUTCOMES.get(answer.stopReason) ?? "invalid";
  const text = outcome === "complete" ? readableText(answer.text, secret) : "";
  return { text: text ?? "", outcome: text === null ? "invalid" : outcome, costNanoUsd: costOfClaudeUsage(answer.usage),
    tokens: input + cacheRead + cacheWrite + output, model: safeField(answer.model, secret) ?? CLAUDE_PRICES.model, requestId };
}

// ---------------------------------------------------------------------------

export function createClaudeKeyAccess(overrides: Partial<ClaudeKeyDeps> = {}): ClaudeKeyAccess {
  const deps: ClaudeKeyDeps = {
    secretStore: () => resolveSecretStore(),
    fetch: (input, init) => globalThis.fetch(input, init),
    now: () => new Date(),
    installationId: getChatGptHostId,
    directory: defaultAiAccessDirectory,
    writeFile: writeClaudeKeyFile,
    ...overrides,
  };

  const requireStore = () => {
    const store = deps.secretStore();
    if (!store) throw failure("AI_KEY_KEYCHAIN_UNAVAILABLE");
    return store;
  };

  /** Installation, member, tenant, provider and version: a colleague or another tenant never reaches this item. */
  async function itemOf(owner: AiAccessOwner, version: number): Promise<SecretItem> {
    const installation = (await deps.installationId()).replace(/^urn:uuid:/, "");
    return { service: PROFILE_KEY_SERVICE, account: `${installation}:${owner.userId}:${owner.tenantId}:anthropic:v${version}`, provider: "claude" };
  }

  /** The same folder may be served by an installation with another protection: it neither reads nor changes this file. */
  async function load(owner: AiAccessOwner) {
    const read = await readClaudeKeyFile(deps.directory(), owner);
    if (read.file.protection && read.file.protection !== deps.secretStore()?.profileTag) throw failure("AI_KEY_PROFILE_PROTECTION");
    return read;
  }

  /** One change at a time, on the file as it is once the member's lock is held (the lock of the OpenAI key too). */
  const change = (owner: AiAccessOwner, effect: (file: ClaudeKeyFile) => Promise<void>) =>
    withAiAccessLock(deps.directory(), owner, async () => effect((await load(owner)).file));

  /** Writes the file, once rid of the encryption keys no longer in use; one the Keychain keeps waits for the next time. */
  async function settle(store: SecretStore, owner: AiAccessOwner, file: ClaudeKeyFile) {
    const removed = new Set<number>();
    for (const version of [...file.pending, ...file.retired]) {
      await store.remove(await itemOf(owner, version)).then(() => removed.add(version), () => undefined);
    }
    const left = (versions: number[]) => versions.filter((version) => !removed.has(version));
    const settled = { ...file, pending: left(file.pending), retired: left(file.retired) };
    if (!settled.connection && !settled.pending.length && !settled.retired.length) delete settled.protection;
    await deps.writeFile(deps.directory(), owner, settled);
    return settled;
  }

  async function state(owner: AiAccessOwner): Promise<ClaudeKeyAccessState> {
    const store = deps.secretStore();
    try {
      const { file: { connection }, unreadable } = await load(owner);
      if (!store) throw failure("AI_KEY_KEYCHAIN_UNAVAILABLE");
      if (!connection) return { status: "empty", placeLabel: store.placeLabel, ...(unreadable ? { notice: UNREADABLE_FILE } : {}) };
      return { status: "saved", connection: { connectionId: connection.connection_id, version: connection.version, suffix: connection.suffix,
        placeLabel: store.placeLabel, savedAt: connection.saved_at, lastUsedAt: connection.last_used_at } };
    } catch (error) {
      if (isApiKeyError(error) && (error.code === "AI_KEY_PROFILE_PROTECTION" || error.code === "AI_KEY_KEYCHAIN_UNAVAILABLE")) {
        return { status: "unavailable", message: error.message };
      }
      throw error;
    }
  }

  /** The connection a request was prepared with, still in service. */
  async function currentConnection(owner: AiAccessOwner, expected: { id: string; version: number }) {
    const { connection } = (await load(owner)).file;
    if (!connection) throw failure("AI_KEY_MISSING");
    if (connection.connection_id !== expected.id || connection.version !== expected.version) throw failure("AI_KEY_CHANGED");
    return connection;
  }

  async function readKey(owner: AiAccessOwner, expected: { id: string; version: number }) {
    const store = requireStore();
    const connection = await currentConnection(owner, expected);
    const secret = await store.read(await itemOf(owner, connection.version), connection);
    if (secret?.suffix !== connection.suffix) throw failure("AI_KEY_PROFILE_MISMATCH");
    return secret;
  }

  /** Best effort: an answer already paid for is not lost because this date could not be written. */
  async function markUsed(owner: AiAccessOwner, connectionId: string) {
    await change(owner, async (file) => {
      if (file.connection?.connection_id !== connectionId) return;
      file.connection.last_used_at = deps.now().toISOString();
      await settle(requireStore(), owner, file);
    }).catch(() => undefined);
  }

  return {
    state: (owner) => guarded(() => state(owner)),

    /** The key is checked, encrypted and read back before one atomic write puts it in service: until then the previous one stays. */
    save: (owner, input) => guarded(async () => {
      const candidate = ApiKeySecret.parseClaude(input.key);
      const store = requireStore();
      // If another tab replaces or removes the key during the check, nothing is saved.
      const startedFrom = (await load(owner)).file.connection?.connection_id;
      await checkModel(deps, candidate);
      await change(owner, async (file) => {
        if (file.connection?.connection_id !== startedFrom) throw failure("AI_KEY_CHANGED_DURING_SAVE");
        const version = file.next_version;
        // Written before the Keychain is: an interruption leaves an item the next operation deletes.
        const started: ClaudeKeyFile = { ...file, next_version: version + 1, pending: [...file.pending, version],
          ...(store.profileTag ? { protection: store.profileTag } : {}) };
        await deps.writeFile(deps.directory(), owner, started);
        const switched: ClaudeKeyFile = { ...started, pending: file.pending, retired: file.connection ? [...file.retired, file.connection.version] : file.retired };
        try {
          const id = randomUUID();
          const sealed = await store.write(await itemOf(owner, version), candidate, id);
          switched.connection = { connection_id: id, ...(sealed ? { sealed } : {}), version, suffix: candidate.suffix,
            saved_at: deps.now().toISOString(), last_used_at: null };
          await deps.writeFile(deps.directory(), owner, switched);
        } catch (error) {
          await settle(store, owner, started).catch(() => undefined);
          throw error;
        }
        await settle(store, owner, switched).catch(() => undefined);
      });
      return state(owner);
    }),

    /** « Retirer »: first no new request can use the key, then its encryption key is deleted. */
    remove: (owner) => guarded(async () => {
      const store = requireStore();
      let deferred = false;
      await change(owner, async ({ connection, ...file }) => {
        const removed: ClaudeKeyFile = { ...file, retired: connection ? [...file.retired, connection.version] : file.retired };
        await deps.writeFile(deps.directory(), owner, removed);
        deferred = (await settle(store, owner, removed)).retired.length > 0;
      });
      const after = await state(owner);
      return deferred && after.status === "empty" ? { ...after, notice: REMOVAL_DEFERRED } : after;
    }),

    send: async (owner, connection, request, { beforeSend, signal }) => {
      const { secret, body, boundNanoUsd } = await guarded(async () => {
        signal?.throwIfAborted();
        return { secret: await readKey(owner, connection), body: requestBody(request), boundNanoUsd: boundClaudeRequest(request) };
      });
      await beforeSend();
      await guarded(async () => {
        await currentConnection(owner, connection);
        signal?.throwIfAborted();
      });
      const startedAt = Date.now();
      try {
        const reply = await ask(deps, secret, body, signal);
        const { outcome, requestId, model, tokens, costNanoUsd } = reply;
        const figures = { outcome, status: 200, requestId, model, tokens, costNanoUsd, durationMs: Date.now() - startedAt };
        if (costNanoUsd > boundNanoUsd) console.error("[ai-access] Claude cost more than its bound", { ...figures, boundNanoUsd });
        else console.info("[ai-access] Claude answered", figures);
        await markUsed(owner, connection.id);
        return reply;
      } catch (error) {
        const failed = isApiKeyError(error) ? error : failure("AI_KEY_RESPONSE_LOST", { costNanoUsd: null });
        console.error("[ai-access] Claude request failed", { code: failed.code, status: failed.providerStatus, requestId: failed.requestId,
          model: CLAUDE_PRICES.model, costNanoUsd: failed.costNanoUsd, durationMs: Date.now() - startedAt });
        // A request that reached Claude is a use, billed or not.
        if (failed.code !== "AI_KEY_UNREACHABLE") await markUsed(owner, connection.id);
        throw failed;
      }
    },
  };
}

let defaultAccess: ClaudeKeyAccess | null = null;

/** The access of this server: its own secret store (or none), the real network. */
export function claudeKeyAccess(): ClaudeKeyAccess {
  defaultAccess ??= createClaudeKeyAccess();
  return defaultAccess;
}
