import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ access: vi.fn(), estimateProject: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: mocks.access, affaireOwnerFilter: vi.fn() }));
vi.mock("./estimate-reading-server", () => ({ resolveAssistantEstimateProjectId: mocks.estimateProject }));
vi.mock("./tools", () => ({ buildAssistantTools: () => [{ name: "lire_devis" }] }));

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";

import { AssistantDocumentLedger } from "./document-citations";
import type { AssistantSessionContext } from "./session-context";
import { prepareSessionTools } from "./session-tools";

const projectId = "4c1e0f2a-5b1d-4f6a-9a51-6f0f4c1b0001";
const versionId = "4c1e0f2a-5b1d-4f6a-9a51-6f0f4c1b0002";
const member = { userId: "user-1", tenantId: "tenant-1", tenantRole: "engineer" } as AuthenticatedTenantContext;

describe("the reads of a question", () => {
  // MergeOne's help answers from every context: an affaire's pages and its estimate as well as the pages outside it.
  it.each<AssistantSessionContext>([
    { kind: "help" }, { kind: "home" }, { kind: "catalogue" }, { kind: "materials", projectId },
    { kind: "project", projectId, screen: { screen: "affaire" } }, { kind: "estimate", versionId },
  ])("offers MergeOne's help first in the context $kind", async (context) => {
    mocks.access.mockResolvedValue({ context: member, project: { id: projectId, name: "Affaire fictive", reference: null, client_name: null } });
    mocks.estimateProject.mockResolvedValue(projectId);
    const prepared = await prepareSessionTools(context, member, new AssistantDocumentLedger(), () => {}, "2026-12-06");
    expect(prepared.tools[0]?.name).toBe("aide_mergeone");
    if (context.kind === "project" || context.kind === "estimate") {
      expect(prepared.tools.map(({ name }) => name)).toContain("lire_devis");
      expect(prepared.instructions).toContain("appelle aide_mergeone");
    }
  });
});
