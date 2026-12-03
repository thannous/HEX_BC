import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
  }),
}));
vi.mock("@/components/estimates/editor/EstimateEditorPage", () => ({ EstimateEditorPage: () => null }));

import { EstimateEditorAgentBridge } from "@/components/estimates/editor/EstimateEditorAgentBridge";
import EditEstimateRoutePage from "./page";

// The UI SDK tools of the editor are declared for every member; their own flag turns them off, whatever WebMCP's says.
const page = async () => {
  const element = await EditEstimateRoutePage({ params: Promise.resolve({ versionId: "7c1e0000-0000-4000-8000-000000000020" }) });
  return Children.toArray((element as ReactElement<{ children: ReactNode }>).props.children)
    .filter(isValidElement).map((child) => child.type);
};

afterEach(() => vi.unstubAllEnvs());

describe("the quote editor's route", () => {
  it("declares the agent bridge unless MERGEONE_UI_AGENT=0 turns it off", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "");
    vi.stubEnv("MERGEONE_UI_AGENT", "");
    expect(await page()).toContain(EstimateEditorAgentBridge);
    vi.stubEnv("MERGEONE_WEBMCP", "1");
    vi.stubEnv("MERGEONE_UI_AGENT", "0");
    expect(await page()).not.toContain(EstimateEditorAgentBridge);
  });
});
