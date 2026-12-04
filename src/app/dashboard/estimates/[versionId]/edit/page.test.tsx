import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const access = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/estimates/request-version-access", () => ({ readEditorVersionAccess: access }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
  }),
}));
vi.mock("@/components/estimates/editor/EstimateEditorPage", () => ({ EstimateEditorPage: () => null }));

import { EstimateEditorAgentBridge } from "@/components/estimates/editor/EstimateEditorAgentBridge";
import EditEstimateRoutePage from "./page";

// The UI SDK tools of the editor are declared for every member; their own flag turns them off, whatever WebMCP's says.
const pageChildren = async () => {
  const element = await EditEstimateRoutePage({ params: Promise.resolve({ versionId: "7c1e0000-0000-4000-8000-000000000020" }) });
  return Children.toArray((element as ReactElement<{ children: ReactNode }>).props.children)
    .filter(isValidElement);
};

afterEach(() => vi.unstubAllEnvs());

describe("the quote editor's route", () => {
  it("active les outils métier seulement sous leur propre paramètre serveur", async () => {
    vi.stubEnv("MERGEONE_UI_AGENT", "1");
    vi.stubEnv("MERGEONE_WEBMCP", "");
    const enabled = async () => (await pageChildren()).some(child =>
      (child.props as { webMcpEnabled?: boolean }).webMcpEnabled === true);
    expect(await enabled()).toBe(false);
    vi.stubEnv("MERGEONE_UI_AGENT", "");
    vi.stubEnv("MERGEONE_WEBMCP", "1");
    expect(await enabled()).toBe(true);
  });

  it("transmet le droit du serveur lorsque seul l’assistant est actif", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "0");
    vi.stubEnv("MERGEONE_ASSISTANT", "1");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    const allowed = async () => (await pageChildren()).some(child =>
      (child.props as { canReadSendControl?: boolean }).canReadSendControl === true);
    expect(await allowed()).toBe(true);
    access.mockRejectedValueOnce(new Error("Accès refusé"));
    expect(await allowed()).toBe(false);
  });

  it("évite la lecture des droits avec les deux fonctions désactivées", async () => {
    access.mockClear();
    vi.stubEnv("MERGEONE_WEBMCP", "0");
    vi.stubEnv("MERGEONE_ASSISTANT", "0");
    await pageChildren();
    expect(access).not.toHaveBeenCalled();
  });

  it("declares the agent bridge unless MERGEONE_UI_AGENT=0 turns it off", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "");
    vi.stubEnv("MERGEONE_UI_AGENT", "");
    expect((await pageChildren()).map(child => child.type)).toContain(EstimateEditorAgentBridge);
    vi.stubEnv("MERGEONE_WEBMCP", "1");
    vi.stubEnv("MERGEONE_UI_AGENT", "0");
    expect((await pageChildren()).map(child => child.type)).not.toContain(EstimateEditorAgentBridge);
  });
});
