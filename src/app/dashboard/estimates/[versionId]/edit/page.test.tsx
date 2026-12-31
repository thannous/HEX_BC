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

import { InitialEstimateBoundary } from "@/components/navigation/DashboardPageBoundary";
import { EstimateEditorAgentBridge } from "@/components/estimates/editor/EstimateEditorAgentBridge";
import EditEstimateRoutePage from "./page";

// The UI SDK tools of the editor are declared for every member; their own flag turns them off, whatever WebMCP's says.
const pageChildren = async () => {
  const element = await EditEstimateRoutePage({ params: Promise.resolve({ versionId: "7c1e0000-0000-4000-8000-000000000020" }) });
  expect(element.type).toBe(InitialEstimateBoundary);
  expect(element.props.stream).toBe(false);
  const content = await element.props.children as ReactElement<{ children: ReactNode }>;
  return Children.toArray(content.props.children)
    .filter(isValidElement);
};

afterEach(() => vi.unstubAllEnvs());

describe("the quote editor's route", () => {
  it("answers a malformed address with a 404, before any read", async () => {
    access.mockClear();
    await expect(EditEstimateRoutePage({ params: Promise.resolve({ versionId: "3f2a" }) })).rejects.toThrow("404");
    expect(access).not.toHaveBeenCalled();
  });

  it("renders a shell after 200 ms without mounting the editor before the access read finishes", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "1");
    vi.useFakeTimers();
    const pending = Promise.withResolvers<object>();
    access.mockImplementationOnce(() => pending.promise);
    try {
      const ready = vi.fn();
      const page = EditEstimateRoutePage({ params: Promise.resolve({ versionId: "7c1e0000-0000-4000-8000-000000000020" }) });
      void page.then(ready);
      await vi.advanceTimersByTimeAsync(199);
      expect(ready).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(ready).toHaveBeenCalledOnce();
      const opening = await page;
      expect(opening.type).toBe(InitialEstimateBoundary);
      expect(opening.props.stream).toBe(true);
      expect(opening.props.children).toBeInstanceOf(Promise);
      pending.reject(new Error("Accès refusé"));
      const content = await opening.props.children as ReactElement<{ children: ReactNode }>;
      const editor = Children.toArray(content.props.children).find(child =>
        isValidElement(child) && "canReadSendControl" in (child.props as object));
      expect(editor).toMatchObject({ props: { canReadSendControl: false } });
    } finally {
      pending.resolve({});
      vi.useRealTimers();
    }
  });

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

  it("vérifie le droit à la revue classique sans activer les outils d’assistance", async () => {
    access.mockClear();
    vi.stubEnv("MERGEONE_WEBMCP", "0");
    vi.stubEnv("MERGEONE_ASSISTANT", "0");
    const editor = async () => (await pageChildren()).find(child => "canReviewStudy" in (child.props as object));
    expect(await editor()).toMatchObject({ props: { canReviewStudy: true, canReadSendControl: false, webMcpEnabled: false } });
    expect(access).toHaveBeenCalledOnce();
    access.mockRejectedValueOnce(new Error("Accès refusé"));
    expect(await editor()).toMatchObject({ props: { canReviewStudy: false, canReadSendControl: false, webMcpEnabled: false } });
    expect(access).toHaveBeenCalledTimes(2);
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
