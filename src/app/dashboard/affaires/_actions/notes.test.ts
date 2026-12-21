import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_ROLES } from "@/lib/auth/role-policy";
import { readAffaireNotesAction, saveAffaireNotesAction } from "./notes";

const access = vi.hoisted(() => vi.fn());
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: access }));

const input = { viewerId: "a1b00000-0000-4000-8000-000000000001", projectId: "b1b00000-0000-4000-8000-000000000002" };
const revision = "a2b00000-0000-4000-8000-000000000001";
const query = { insert: vi.fn(), update: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
const supabase = { from: vi.fn() };
const context = { tenantId: "tenant", userId: input.viewerId, tenantRole: "engineer", supabase };
const project = { id: input.projectId, user_id: input.viewerId };

beforeEach(() => {
  vi.resetAllMocks();
  access.mockResolvedValue({ project, context });
  for (const method of [supabase.from, query.insert, query.update, query.select, query.eq]) method.mockReturnValue(query);
});

it("reads only this project's shared notes and starts empty without creating a row", async () => {
  query.maybeSingle.mockResolvedValue({ data: null, error: null });
  expect(await readAffaireNotesAction(input)).toEqual({ status: "ok", notes: { body: "", revision: null } });
  expect(access).toHaveBeenCalledWith(input.projectId, "read");
  expect(supabase.from).toHaveBeenCalledWith("affaire_notes");
  expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant");
  expect(query.eq).toHaveBeenCalledWith("project_id", project.id);
  expect(query.insert).not.toHaveBeenCalled();
});

it("preserves line breaks, checks the revision and writes only the note body", async () => {
  const body = "Visite mardi\n  Prévoir les clés.";
  query.maybeSingle.mockResolvedValue({ data: { body, revision: "next" }, error: null });
  expect(await saveAffaireNotesAction({ ...input, body, revision })).toEqual({ status: "ok", notes: { body, revision: "next" } });
  expect(query.update).toHaveBeenCalledWith({ body });
  expect(query.eq).toHaveBeenCalledWith("revision", revision);
  expect(query.eq).toHaveBeenCalledWith("tenant_id", "tenant");
  expect(query.eq).toHaveBeenCalledWith("project_id", project.id);
});

it("handles a concurrent first save without overwriting it", async () => {
  const latest = { body: "Déjà saisi", revision };
  query.maybeSingle.mockResolvedValueOnce({ error: { code: "23505" }, data: null })
    .mockResolvedValueOnce({ data: latest, error: null });
  expect(await saveAffaireNotesAction({ ...input, body: "Autre texte", revision: null })).toEqual({ status: "conflict", notes: latest });
  expect(query.insert).toHaveBeenCalledWith({ tenant_id: "tenant", project_id: project.id, body: "Autre texte" });
  expect(query.update).not.toHaveBeenCalled();
});

it("recognises a repeated save when the previous acknowledgement was lost", async () => {
  query.maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce({ data: { body: "", revision: "next" }, error: null });
  expect(await saveAffaireNotesAction({ ...input, body: "", revision })).toMatchObject({ status: "ok", notes: { revision: "next" } });
  expect(query.update).toHaveBeenCalledTimes(1);
});

it("rejects a changed account, a withdrawn edit right and a denied project", async () => {
  const patch = { ...input, body: "Rappel", revision };
  access.mockResolvedValueOnce({ context: { ...context, userId: "other" }, project })
    .mockResolvedValueOnce({ context: { ...context, rolePolicy: { ...DEFAULT_ROLES, engineer: { edit: "none" } } }, project })
    .mockRejectedValueOnce(new Error("denied"));
  for (let i = 0; i < 3; i++) expect(await saveAffaireNotesAction(patch)).toMatchObject({ status: "error" });
  expect(supabase.from).not.toHaveBeenCalled();
});

it("isolates pricing reads, writes and conflict resolution from the internal table", async () => {
  const latest = { body: "Zone B", revision };
  const pricing = { ...input, kind: "pricing" as const };
  query.maybeSingle.mockResolvedValueOnce({ data: latest, error: null })
    .mockResolvedValueOnce({ error: { code: "23505" }, data: null })
    .mockResolvedValueOnce({ data: latest, error: null });
  expect(await readAffaireNotesAction(pricing)).toEqual({ status: "ok", notes: latest });
  expect(await saveAffaireNotesAction({ ...pricing, body: "Zone C", revision: null }))
    .toEqual({ status: "conflict", notes: latest });
  expect(supabase.from.mock.calls).toEqual(Array(3).fill(["affaire_pricing_notes"]));
  expect(query.update).not.toHaveBeenCalled();
});

it("rejects unknown kinds before reading or writing", async () => {
  const invalid = { ...input, kind: "other", body: "A", revision: null } as never;
  expect(await readAffaireNotesAction(invalid)).toMatchObject({ status: "error" });
  expect(await saveAffaireNotesAction(invalid)).toMatchObject({ status: "error" });
  expect(supabase.from).not.toHaveBeenCalled();
});
