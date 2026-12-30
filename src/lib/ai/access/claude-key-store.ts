import "server-only";

import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import type { AiAccessOwner } from "@/lib/ai/access/api-key-store";
import { ownerKey, writePrivateJson } from "@/lib/ai/chatgpt-local-store";

// The private file of a member's Claude key: the encrypted key and what a screen may show of it. It stands beside the
// OpenAI key's file, never inside it: that one is read strictly, and an older MergeOne would take an unknown field for
// a damaged file and write over the OpenAI key.
// `pending` and `retired` are the versions whose encryption key, in the Keychain, is still to delete: a save that was
// interrupted, a key replaced or removed (as in api-key-store.ts).

const version = z.number().int().positive();
const fileSchema = z.object({
  schema_version: z.literal(1),
  next_version: version,
  /** The installation that encrypted the key: another one can neither read nor replace it. */
  protection: z.string().max(100).optional(),
  connection: z.object({
    /** Random, new at every save: what a page or a request carries back. */
    connection_id: z.uuid(),
    sealed: z.string().max(1_000).optional(),
    version,
    suffix: z.string().regex(/^[A-Za-z0-9_-]{4}$/),
    saved_at: z.string(),
    last_used_at: z.string().nullable(),
  }).strict().optional(),
  pending: z.array(version).max(100).default([]),
  retired: z.array(version).max(100).default([]),
}).strict();

export type ClaudeKeyFile = z.infer<typeof fileSchema>;

const filePath = (directory: string, owner: AiAccessOwner) =>
  path.join(/* turbopackIgnore: true */ directory, `${ownerKey(owner)}.claude.json`);

/** The member's file. One that cannot be understood counts as no key saved, so it never locks the member out. */
export async function readClaudeKeyFile(directory: string, owner: AiAccessOwner): Promise<{ file: ClaudeKeyFile; unreadable: boolean }> {
  const empty: ClaudeKeyFile = { schema_version: 1, next_version: 1, pending: [], retired: [] };
  let text: string;
  try {
    text = await readFile(filePath(directory, owner), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { file: empty, unreadable: false };
    throw new ApiKeyError("AI_KEY_UNEXPECTED", { provider: "claude", costNanoUsd: 0 });
  }
  try {
    return { file: fileSchema.parse(JSON.parse(text)), unreadable: false };
  } catch {
    return { file: empty, unreadable: true };
  }
}

/** Atomic: a temporary file renamed over the previous one. */
export async function writeClaudeKeyFile(directory: string, owner: AiAccessOwner, file: ClaudeKeyFile) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writePrivateJson(filePath(directory, owner), fileSchema.parse(file));
}
