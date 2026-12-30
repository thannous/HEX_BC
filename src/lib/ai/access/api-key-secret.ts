import "server-only";

import { timingSafeEqual } from "node:crypto";

import { ApiKeyError, type ApiKeyProvider } from "@/lib/ai/access/api-key-errors";
import { REDACTED } from "@/lib/observability/redaction";

// An API key in server memory. Its value leaves only through `reveal`, called
// by its provider's adapter for the header of a request to that provider's fixed
// origin, and for authenticated encryption of the profile field. Printing it (string, JSON,
// util.inspect, an error report) shows a placeholder.

// The narrow alphabet also keeps any value out of the shell-like syntax of `security -i`.
const KEY: Record<ApiKeyProvider, RegExp> = {
  // « sk- », « sk-proj- », « sk-svcacct- »… A Claude key typed in this field must not leave for OpenAI.
  openai: /^sk-(?!ant-)[A-Za-z0-9_-]{20,500}$/,
  // A key of the administration API rules a whole organization: refused.
  claude: /^sk-ant-(?!admin)[A-Za-z0-9_-]{20,500}$/,
};
const PLACEHOLDER = "[clé API masquée]";

export type ApiKeySecretUse = "openai-request" | "claude-request" | "profile-encryption";

export class ApiKeySecret {
  readonly #value: string;

  private constructor(value: string) {
    this.#value = value;
  }

  /** A key as a person pasted it: surrounding blanks removed, nothing else. */
  static parseOpenAi(input: unknown): ApiKeySecret {
    return ApiKeySecret.#parse(input, "openai");
  }

  static parseClaude(input: unknown): ApiKeySecret {
    return ApiKeySecret.#parse(input, "claude");
  }

  static #parse(input: unknown, provider: ApiKeyProvider) {
    const secret = ApiKeySecret.fromStore(typeof input === "string" ? input.trim() : "", provider);
    if (!secret) throw new ApiKeyError("AI_KEY_FORMAT", { provider });
    return secret;
  }

  /** Only after successful authentication of the encrypted field. */
  static fromStore(value: string, provider: ApiKeyProvider = "openai"): ApiKeySecret | null {
    return KEY[provider].test(value) ? new ApiKeySecret(value) : null;
  }

  /** The last four characters, as the provider shows them. */
  get suffix() {
    return this.#value.slice(-4);
  }

  reveal(use: ApiKeySecretUse): string {
    void use;
    return this.#value;
  }

  /** The text with every occurrence of this key replaced: provider text that echoes it never leaves the adapter. */
  maskIn(text: string, mask: string): string {
    return text.split(this.#value).join(mask);
  }

  equals(other: ApiKeySecret) {
    const left = Buffer.from(this.#value);
    const right = Buffer.from(other.#value);
    return left.length === right.length && timingSafeEqual(left, right);
  }

  toString() {
    return PLACEHOLDER;
  }

  toJSON() {
    return PLACEHOLDER;
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return PLACEHOLDER;
  }
}

/** A real key's shape, OpenAI's or Claude's: « sk- » then at least 20 key characters. Plan text such as « Bearer bracket » is not one. */
const KEY_SHAPE = /\bsk-[A-Za-z0-9_-]{20,}/g;

export function maskAnswerString(value: string, secret: ApiKeySecret) {
  return secret.maskIn(value, REDACTED).replace(KEY_SHAPE, REDACTED);
}

export function maskAnswerValue(value: unknown, secret: ApiKeySecret, depth = 0): unknown {
  if (typeof value === "string") return maskAnswerString(value, secret);
  if (depth > 32 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => maskAnswerValue(entry, secret, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => [maskAnswerString(name, secret), maskAnswerValue(entry, secret, depth + 1)]));
}
