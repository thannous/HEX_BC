import { createHash } from "node:crypto";

/** The SHA-256 of a text (UTF-8) or of bytes, as lower-case hex. */
export function sha256Hex(value: string | Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

/** A name-based UUID (version 5 layout) from the first 16 bytes of the SHA-256 of a text: the same text, the same UUID. */
export function sha256Uuid(text: string) {
  const bytes = Uint8Array.from(createHash("sha256").update(text).digest().subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
