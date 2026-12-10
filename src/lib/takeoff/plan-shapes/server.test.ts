import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(async () => ({})) }));
// The database's reader and command are the server's: they go through the service role, never the member's session.
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => serviceClient() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { PLAN_SHAPE_EDIT_REFUSALS, planShapesViewSchema, type PlanShapeEditRefusal } from "./contracts";
import { editPlanShapes, readPlanShapes } from "./server";

// The shapes' server over a database double: what it reads and answers, the operator rule it applies before the
// command, and how the command's refusals reach the member. Fictional identifiers and plans.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const PLAN = "a0000000-0000-4000-8000-000000000001";
const FILE = "b0000000-0000-4000-8000-000000000001";
const ITEM = "d0000000-0000-4000-8000-000000000001";
const REMOVED = "d0000000-0000-4000-8000-000000000002";
const REVISION = "c0000000-0000-4000-8000-000000000001";
const SHAPE = "e0000000-0000-4000-8000-000000000001";
const DIGEST = "a".repeat(64);
const TIME = "2026-12-10T10:00:00Z";

const geometry = { version: 1 as const, view_box: [0, 0, 1190, 842] as [number, number, number, number], rotation: 0 as const,
  user_unit: 1, width: 1190, height: 842 };

let stored: unknown;
let editAnswer: { data: unknown; error: { message: string; code: string; details: string; hint: string } | null };
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];

function client() {
  const from = (table: string) => {
    const rows = table === "profiles" ? [{ id: MEMBER, full_name: " Chiffreur Fictif " }]
      : table === "takeoff_list_revisions" ? [{ id: REVISION }]
        : table === "takeoff_list_revision_entries" ? [{ item_id: ITEM, label: "Regard EU (fictif)" }] : [];
    const builder: Record<string, unknown> = {};
    for (const method of ["select", "eq", "in", "order", "range"]) builder[method] = () => builder;
    builder.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
    return builder;
  };
  // The member's session reads names only.
  const rpc = (name: string) => { throw new Error(`Unexpected call of ${name} with the member's session.`); };
  return { from, rpc };
}

function serviceClient() {
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    if (name === "read_takeoff_plan_shapes") return Promise.resolve({ data: stored, error: null });
    if (name === "edit_takeoff_plan_shapes") return Promise.resolve(editAnswer);
    throw new Error(`Unexpected call of ${name}.`);
  };
  return { rpc };
}

function member(role: "admin" | "engineer" | "director", owner = MEMBER, archived = false) {
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: client(), tenantId: TENANT, userId: MEMBER, tenantRole: role },
    project: { id: PROJECT, tenant_id: TENANT, user_id: owner, name: "Affaire fictive", reference: null, client_name: null,
      is_archived: archived },
  } as never);
}

const shape = (fields: Record<string, unknown> = {}) => ({ id: SHAPE, kind: "diamond", box: [0.3, 0.3, 0.34, 0.36],
  label: "Regard EU à créer", item_id: ITEM.toUpperCase(), created_by: MEMBER, created_at: TIME, changed_by: null,
  changed_at: null, ...fields });

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  stored = { plan_logical_id: PLAN, plan_content_sha256: DIGEST, sent_item_ids: [], removed_item_ids: [REMOVED], pages: [{
    page: 2, revision: 3, geometry, plan_file_id: FILE, plan_generation: null,
    shapes: [shape(), shape({ id: "e0000000-0000-4000-8000-000000000002", kind: "circle", label: null, item_id: null })] }] };
  editAnswer = { data: { outcome: "applied", revision: 4 }, error: null };
  member("engineer");
});

const read = () => readPlanShapes(PROJECT, { planLogicalId: PLAN.toUpperCase(), planContentSha256: DIGEST, itemId: ITEM });

const command = (gestures: unknown[]) => ({
  command_version: 1, intent_key: "f0000000-0000-4000-8000-000000000001", seen_revision: 3, gestures,
  page: { plan_logical_id: PLAN, plan_file_id: FILE, plan_generation: null, plan_content_sha256: DIGEST, page: 2, geometry },
});
const add = { type: "add", id: "e0000000-0000-4000-8000-000000000003", kind: "rectangle", box: [0.5, 0.5, 0.7, 0.6],
  label: " Zone carrelage ", item_id: null };

describe("the shapes of a copy of a plan", () => {
  it("are read with their poste, label and author, as the screen parses them", async () => {
    const view = await read();
    expect(planShapesViewSchema.parse(view)).toEqual(view);
    expect(calls).toEqual([{ name: "read_takeoff_plan_shapes", args: { p_tenant_id: TENANT, p_actor_id: MEMBER,
      p_project_id: PROJECT, p_plan_logical_id: PLAN, p_plan_content_sha256: DIGEST, p_module_default: takeoffModuleDefault() } }]);
    expect(view.pages[0]).toMatchObject({ page: 2, revision: 3, planFileId: FILE });
    expect(view.pages[0].shapes.map((entry) => [entry.kind, entry.itemId, entry.label])).toEqual([
      ["diamond", ITEM, "Regard EU à créer"], ["circle", null, null]]);
    expect(view.removedItemIds).toEqual([REMOVED]);
    expect(view.names).toEqual({ [MEMBER]: "Chiffreur Fictif" });
    expect(view.postes).toEqual({ [ITEM]: "Regard EU (fictif)" });
    expect(view.edit).toEqual({ allowed: true, reason: null });
  });

  it("say who may only look: a director, an engineer who does not own the affaire, an archived affaire", async () => {
    member("director");
    expect((await read()).edit).toEqual({ allowed: false, reason: "forbidden" });
    member("engineer", OTHER);
    expect((await read()).edit).toEqual({ allowed: false, reason: "forbidden" });
    member("admin", OTHER, true);
    expect((await read()).edit).toEqual({ allowed: false, reason: "archived" });
  });

  it("are not found when the database's reader answers nothing", async () => {
    stored = null;
    await expect(read()).rejects.toMatchObject({ status: 404, code: "TAKEOFF_SHAPES_NOT_FOUND" });
  });
});

describe("the command of the shapes", () => {
  it("goes to the database's command for the member and the tenant authenticated, its labels trimmed", async () => {
    await expect(editPlanShapes(PROJECT, command([add]))).resolves.toEqual({ outcome: "applied", revision: 4 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ name: "edit_takeoff_plan_shapes",
      args: { p_tenant_id: TENANT, p_actor_id: MEMBER, p_project_id: PROJECT, p_module_default: takeoffModuleDefault() } });
    expect((calls[0].args.p_command as { gestures: Array<{ label: string }> }).gestures[0].label).toBe("Zone carrelage");
  });

  it("answers a stale revision without an error", async () => {
    editAnswer = { data: { outcome: "stale", revision: 5 }, error: null };
    await expect(editPlanShapes(PROJECT, command([add]))).resolves.toEqual({ outcome: "stale", revision: 5 });
  });

  it("refuses an unreadable command before asking who the member is allowed to be", async () => {
    await expect(editPlanShapes(PROJECT, command([{ ...add, box: [0.7, 0.5, 0.5, 0.6] }]))).rejects.toMatchObject({ status: 422,
      code: "TAKEOFF_SHAPES_INVALID", message: "Cette forme n’a pas d’étendue sur le plan." });
    await expect(editPlanShapes(PROJECT, { ...command([add]), quantity: 1 })).rejects.toMatchObject({ status: 422,
      code: "TAKEOFF_SHAPES_INVALID" });
    expect(requireAffaireAccess).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("asks for a session first", async () => {
    const signedOut = new Error("Session requise.");
    vi.mocked(getAuthenticatedTakeoffContext).mockRejectedValueOnce(signedOut);
    await expect(editPlanShapes(PROJECT, command([add]))).rejects.toBe(signedOut);
  });

  it("refuses a member who may not operate before the command", async () => {
    member("director");
    await expect(editPlanShapes(PROJECT, command([add]))).rejects.toMatchObject({ status: 403, code: "TAKEOFF_SHAPES_FORBIDDEN" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["TAKEOFF_SHAPES_PLAN_SENT", 409],
    ["TAKEOFF_SHAPES_ITEM_REMOVED", 409],
    ["TAKEOFF_SHAPES_SHAPE_CONFLICT", 409],
    ["TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT", 409],
    ["TAKEOFF_SHAPES_INTENT_CONFLICT", 409],
    ["TAKEOFF_SHAPES_SHAPE_NOT_FOUND", 404],
    ["TAKEOFF_SHAPES_ITEM_NOT_FOUND", 404],
    ["TAKEOFF_SHAPES_PLAN_NOT_FOUND", 404],
    ["TAKEOFF_SHAPES_FORBIDDEN", 403],
    ["TAKEOFF_SHAPES_LIMIT_EXCEEDED", 400],
    ["TAKEOFF_SHAPES_INVALID", 400],
  ] as Array<[PlanShapeEditRefusal, number]>)("words the database's %s for the member", async (code, status) => {
    editAnswer = { data: null, error: { message: code, code: "P0001", details: "", hint: "" } };
    await expect(editPlanShapes(PROJECT, command([add]))).rejects.toMatchObject({ status, code,
      message: PLAN_SHAPE_EDIT_REFUSALS[code] });
  });
});
