import { isValidElement, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/assistant/model", () => ({ isAssistantEnabled: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/affaires/server", () => ({ fetchAffaireProjectBasic: vi.fn() }));

import { TakeoffToolsProvider } from "@/components/takeoff/TakeoffToolsProvider";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { isAssistantEnabled } from "@/lib/assistant/model";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

import AffaireTakeoffLayout from "./layout";

// TI-745: the takeoff page's views serve the assistant's guided review without WebMCP; WebMCP's tools stay behind their
// own flag. Ways it could mislead: the review gone with WebMCP off, WebMCP's tools declared by the assistant alone.
const projectId = "7c1e0000-0000-4000-8000-000000000010";
const userId = "7c1e0000-0000-4000-8000-000000000012";
const children = <p>Métrés</p>;
const layout = () => AffaireTakeoffLayout({ children, params: Promise.resolve({ projectId }) });

beforeEach(() => {
  vi.mocked(getUserContext).mockResolvedValue({ tenantId: "7c1e0000-0000-4000-8000-000000000011", profile: { id: userId } } as never);
  vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
  vi.mocked(fetchAffaireProjectBasic).mockResolvedValue({ id: projectId } as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe("the takeoff page's layout", () => {
  it("gives the assistant alone the page's views, without WebMCP's tools", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "");
    vi.mocked(isAssistantEnabled).mockReturnValue(true);
    const element = await layout() as ReactElement<{ enabled: boolean; projectId: string }>;
    expect(isValidElement(element) && element.type).toBe(TakeoffToolsProvider);
    expect(element.props).toMatchObject({ enabled: false, projectId, userId });
  });

  it("declares WebMCP's tools under their flag, and nothing without the assistant nor WebMCP", async () => {
    vi.stubEnv("MERGEONE_WEBMCP", "1");
    vi.mocked(isAssistantEnabled).mockReturnValue(false);
    expect((await layout() as ReactElement<{ enabled: boolean }>).props).toMatchObject({ enabled: true, userId });
    vi.stubEnv("MERGEONE_WEBMCP", "");
    expect(await layout()).toBe(children);
  });
});
