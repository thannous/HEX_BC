import { createClient, type User } from "@supabase/supabase-js";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, expect, it, vi } from "vitest";

import { createBatch } from "@/lib/estimates/consultation/drafts";
import { docxMime, type Contents } from "@/lib/profile-export/document/contents";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { SENT_ESTIMATE_IDS } from "@/test/fixtures/sent-estimate";
import type { Database } from "@/types/database";
import { POST } from "./route";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

const base = "https://example.test";
const { user: userId, tenant: tenantId } = SENT_ESTIMATE_IDS;
const owner = { tenantId, userId, role: "engineer" };
const personal = { message_template: "Bonjour {fournisseur}\n{lignes}\nA & B <à vérifier>", line_template: "- {quantité} × {désignation}" };
const company = { message_template: "Bonjour entreprise\n{lignes}", line_template: "{désignation} [{quantité}]" };
beforeEach(() => vi.clearAllMocks());

function setup(tables: Record<string, unknown[]> = {}, role = owner.role) {
  const reads: URL[] = [];
  const client = createClient<Database>(base, "fixture", {
    auth: { persistSession: false },
    global: { fetch: async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const table = url.pathname.split("/").at(-1)!;
      if (table === "tenant_memberships") return Response.json([{ tenant_id: tenantId, user_id: userId, role, tenants: { name: "Démo" } }]);
      reads.push(url);
      if (table === "read_order_template_bank") return Response.json({ tenantId, revision: 1, tenantName: "Atelier Boréal", hydro: false, bank: null });
      if (init?.method !== "GET") throw new Error("Écriture inattendue");
      if (table === "profiles") return Response.json({ full_name: "Camille", work_email: "pro@example.test", email: "EXCLUDED" });
      const data = tables[table] ?? [];
      return Response.json(data, { headers: { "content-range": "0-" + (data.length - 1) + "/" + data.length } });
    } },
  });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: userId } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
  return reads;
}

function request(mode: string, values: Record<string, unknown> = {}, site = "same-origin") {
  return POST(new Request(base + "/dashboard/profile/document", {
    method: "POST", headers: { "Content-Type": "application/json", "Sec-Fetch-Site": site },
    body: JSON.stringify({ ...owner, mode, ...values }),
  }));
}

async function list(mode = "models"): Promise<Contents> {
  const response = await request(mode);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  return response.json();
}

async function word(ids: string[]) {
  const response = await request("download", { ids });
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toBe(docxMime);
  expect(response.headers.get("Content-Disposition")).toMatch(/^attachment; filename="MG1_.*(Trames-|Brouillons-).+\.docx"$/);
  const parts = unzipSync(new Uint8Array(await response.arrayBuffer()));
  expect(strFromU8(parts["[Content_Types].xml"])).toContain("wordprocessingml.document.main+xml");
  expect(strFromU8(parts["word/_rels/document.xml.rels"])).not.toContain("External");
  return strFromU8(parts["word/document.xml"]);
}

it("exports only the requested templates and keeps company and personal source texts distinct", async () => {
  const reads = setup({
    material_request_message_templates: [personal], tenant_consultation_message_templates: [company],
    client_mail_personal_templates: [{ quote_subject: "Objet privé", signature: "Signature privée" }],
    tenant_client_mail_templates: [{ quote_subject: "Objet entreprise", quote_body: "Message partagé" }],
  });
  const { sheets } = await list();
  const supplier = sheets.filter(s => s.chapter === "suppliers");
  expect(supplier).toHaveLength(2);
  expect(sheets.filter(s => s.chapter === "orders")).toHaveLength(3);
  expect(sheets.filter(s => s.chapter === "clients")).toHaveLength(3);
  const single = await word([supplier[0].id]);
  expect(single).toContain("A &amp; B &lt;à vérifier&gt;");
  expect(single).toContain(personal.line_template);
  expect(single).not.toMatch(/Sommaire|pageBreakBefore|Bonjour entreprise|Signature privée|Objet privé|EXCLUDED|Atelier Boréal/);
  const multi = await word(sheets.map(s => s.id));
  expect(multi).toContain("Bonjour entreprise");
  expect(multi).toContain("Objet privé");
  expect(multi).toContain("Objet entreprise");
  expect(multi).toContain("Signature privée");
  expect(multi).not.toContain("EXCLUDED");
  expect(multi.match(/w:anchor="Fiche\d+"/g)).toHaveLength(sheets.length);
  expect(multi.match(/w:anchor="Sommaire"/g)).toHaveLength(sheets.length);
  expect(reads.every(url => !url.pathname.includes("workspaces"))).toBe(true);
});

it("refuses stale, ambiguous, empty, cross-site and wrong-account requests", async () => {
  const rows = [{ ...personal }];
  setup({ material_request_message_templates: rows });
  const sheet = (await list()).sheets.find(s => s.chapter === "suppliers")!;
  rows[0].message_template = "Modifié\n{lignes}";
  expect((await request("download", { ids: [sheet.id] })).status).toBe(409);
  expect((await request("download", { ids: [sheet.id, sheet.id] })).status).toBe(400);
  expect((await request("download", { ids: [] })).status).toBe(400);
  expect((await request("download", { ids: ["../../document.xml"] })).status).toBe(400);
  expect((await request("models", {}, "cross-site")).status).toBe(400);
  for (const mismatch of [{ userId: tenantId }, { tenantId: userId }, { role: "admin" }]) {
    expect((await request("models", mismatch)).status).toBe(403);
  }
  const viewer = setup({}, "viewer");
  expect((await request("drafts", { role: "viewer" })).status).toBe(403);
  expect(viewer).toHaveLength(0);
});

it("only exports unsent personal supplier mail on eligible versions, without workspace metadata or private fields", async () => {
  const batch = createBatch([{ title: "Coude DN 40", basis: "base", key: "A", quantity: 3, unit: "u", details: "",
    measured: null, estimate: null, lines: [], indices: [], sources: [] }],
  ["Valmont", "Déjà envoyé", "Offre reçue", "À corriger"], "2027-01-15", "EUR", []);
  const [first, sent, answered, invalid] = batch.recipients;
  first.internalNote = "EXCLUDED";
  first.signature = "Signature du brouillon";
  sent.requested = true;
  answered.articles[0].price = "789,54";
  invalid.deadline = "";
  const reads = setup({ supplier_consultation_workspaces: [{
    version_id: "version", project_id: "project", estimate_projects: { id: "project", name: "Les Ormes" },
    estimate_versions: { project_id: "project", version_number: 3 },
    workspace: { choices: {}, whole: [], manual: [], batches: [batch] },
  }] });
  const contents = await list("drafts");
  expect(contents.notice).toContain("(1)");
  expect(contents.sheets).toHaveLength(1);
  const xml = await word([contents.sheets[0].id]);
  expect(xml).toContain("Les Ormes · Valmont");
  expect(xml).toContain("Signature du brouillon");
  expect(xml).toContain("Coude DN40");
  for (const text of [JSON.stringify(contents), xml]) {
    expect(text).not.toMatch(/EXCLUDED|Déjà envoyé|Offre reçue|789,54|À corriger/);
    expect(text).not.toContain(first.token!);
  }
  expect(reads).toHaveLength(2);
  for (const url of reads) {
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      tenant_id: "eq." + tenantId, user_id: "eq." + userId, "estimate_projects.user_id": "eq." + userId,
      "estimate_versions.status": "eq.draft", "estimate_projects.is_archived": "eq.false",
      "estimate_versions.calc_engine_version": "eq.3",
    });
  }
});
