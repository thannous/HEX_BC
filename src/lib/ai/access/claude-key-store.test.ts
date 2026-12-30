import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

import { readClaudeKeyFile, writeClaudeKeyFile, type ClaudeKeyFile } from "@/lib/ai/access/claude-key-store";
import { ownerKey } from "@/lib/ai/chatgpt-local-store";

// The private file of a Claude key. Failure modes: a file other accounts of the machine can read; one written by another
// format that locks the member out, or is half understood; a colleague's file read for the member's.

const OWNER = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" };
const file: ClaudeKeyFile = { schema_version: 1, next_version: 4, protection: "test1", pending: [], retired: [2], connection: {
  connection_id: "33333333-3333-4333-8333-333333333333", sealed: "test1.AAAA", version: 3, suffix: "7K2F",
  saved_at: "2026-12-24T09:00:00.000Z", last_used_at: null } };
const empty = { schema_version: 1, next_version: 1, pending: [], retired: [] };

let directory: string;
beforeEach(async () => { directory = path.join(await mkdtemp(path.join(tmpdir(), "claude-key-store-")), "ai-access"); });
afterEach(async () => { await rm(path.dirname(directory), { recursive: true, force: true }); });
const filePath = () => path.join(directory, `${ownerKey(OWNER)}.claude.json`);

it("gives back what it wrote, for this member of this company only, in a file no one else reads", async () => {
  expect(await readClaudeKeyFile(directory, OWNER)).toEqual({ file: empty, unreadable: false });
  await writeClaudeKeyFile(directory, OWNER, file);
  expect(await readClaudeKeyFile(directory, OWNER)).toEqual({ file, unreadable: false });
  expect(await readClaudeKeyFile(directory, { ...OWNER, tenantId: "44444444-4444-4444-8444-444444444444" })).toEqual({ file: empty, unreadable: false });
  expect(await readdir(directory)).toEqual([path.basename(filePath())]);
  expect((await stat(filePath())).mode & 0o777).toBe(0o600);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
});

it("counts a damaged file, or one of another format, as no key saved", async () => {
  await writeClaudeKeyFile(directory, OWNER, file);
  for (const content of ["{", "[]", JSON.stringify({ ...file, schema_version: 2 }), JSON.stringify({ ...file, apart: true })]) {
    await writeFile(filePath(), content);
    expect(await readClaudeKeyFile(directory, OWNER)).toEqual({ file: empty, unreadable: true });
  }
});

it("never writes a file it could not read back", async () => {
  await writeClaudeKeyFile(directory, OWNER, file);
  await expect(writeClaudeKeyFile(directory, OWNER, { ...file, next_version: 0 })).rejects.toThrow();
  expect(JSON.parse(await readFile(filePath(), "utf8"))).toEqual(file);
});
