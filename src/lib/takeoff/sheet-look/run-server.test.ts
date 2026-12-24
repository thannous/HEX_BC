import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import type { ClaudeReply } from "@/lib/ai/access/claude-api";
import { readClaudeKeyFile } from "@/lib/ai/access/claude-key-store";
import { ownerKey } from "@/lib/ai/chatgpt-local-store";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { CardPlan } from "./card-request-server";
import type { SheetLookReader } from "./reader";
import { runSheetCard } from "./run-server";

// What a look writes at its end, for readers that behave worse than the one of the member's key. The whole path, with that
// one and a real database: takeoff-sheet-looks.integration.test.ts.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./card-request-server", () => ({ drawCard: async () => [{ type: "text", text: "Fictif" }] }));

const card = { pens: [{ alias: "G01", id: "c:#00a0ff|w:1.2|d:", networks: ["EF"] }], request: { effort: "medium", system: "", schema: {}, maxTokens: 10 } } as unknown as CardPlan;
const said = (pourquoi: string) => JSON.stringify({ convention: "", stylos: [{ g: "G01", reponse: "EF", statut: "à poser", sur: 0.9, pourquoi }] });
const reply = (text: string): ClaudeReply => ({ text, outcome: "complete", costNanoUsd: 7, tokens: 3, model: "fictif", requestId: null });

const written: Array<[string, Record<string, unknown>]> = [];
beforeEach(() => {
  written.length = 0;
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: async (name: string, args: Record<string, unknown>) => { written.push([name, args]); return { data: name.startsWith("send") ? "send" : true, error: null }; } } as never);
});
async function endOf(send: SheetLookReader["send"]) {
  await runSheetCard({ lookId: "look", runToken: "run", pdf: new Uint8Array(), card, isLeftOut: async () => false }, { send });
  const [name, { p_look, p_run, ...end }] = written.at(-1)!;
  expect([name, p_look, p_run]).toEqual(["finish_takeoff_sheet_look", "look", "run"]);
  return end;
}

it.each([
  ["with a null character", `${said("")}\0`, { p_failure: "INVALID" }],
  ["with half a character", said("@").replace("@", "\ud800"), { p_result: expect.objectContaining({ pens: [{ id: "c:#00a0ff|w:1.2|d:", network: "EF" }] }) }],
  ["longer than the database takes", said("é".repeat(130_000)), { p_result: expect.anything() }],
])("records an answer %s without its text: refused by the database, its cost would be lost", async (_, text, brought) => {
  expect(await endOf(async (_request, beforeSend) => { await beforeSend(); return reply(text); })).toEqual({ p_cost: 7, p_tokens: 3, ...brought });
  expect(await endOf(async (_request, beforeSend) => { await beforeSend(); return reply(said("")); })).toMatchObject({ p_answer: { text: said(""), model: "fictif" } });
});

it("counts nothing for what failed before it left, and does not say that it may have been billed; does not know after", async () => {
  const lost = new ApiKeyError("AI_KEY_RESPONSE_LOST", { provider: "claude", costNanoUsd: null }), owner = { userId: "membre", tenantId: "entreprise" };
  // The key's file as it really fails: a folder is in its place.
  const directory = await mkdtemp(path.join(tmpdir(), "mergeone-cle-"));
  await mkdir(path.join(directory, `${ownerKey(owner)}.claude.json`));
  const unreadable: unknown = await readClaudeKeyFile(directory, owner).catch((error: unknown) => error).finally(() => rm(directory, { recursive: true }));
  for (const error of [new Error("Fictif"), unreadable]) expect(await endOf(async () => { throw error; })).toEqual({ p_failure: "LAPSED", p_cost: 0 });
  expect(written).toHaveLength(2);
  // It is read a last time once the database has said yes.
  expect(await endOf(async (_, beforeSend) => { await beforeSend(); throw unreadable; })).toEqual({ p_failure: "LAPSED", p_cost: 0 });
  expect(await endOf(async (_, beforeSend) => { await beforeSend(); throw lost; })).toEqual({ p_failure: "LOST", p_cost: undefined });
  expect(await endOf(async (_, beforeSend) => { await beforeSend(); throw new Error("Fictif"); })).toEqual({ p_failure: "FAILED", p_cost: undefined });
});
