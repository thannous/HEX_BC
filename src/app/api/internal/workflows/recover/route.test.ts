import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", async (original) => ({ ...(await original<typeof import("next/server")>()), after }));

vi.mock("@/lib/workflows/durable-recovery", () => ({
  recoverDurableWorkflows: vi.fn(),
}));

import { GET } from "@/app/api/internal/workflows/recover/route";
import { recoverDurableWorkflows } from "@/lib/workflows/durable-recovery";

describe("GET /api/internal/workflows/recover", () => {
  const previousSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = "cron-test-secret";
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (previousSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = previousSecret;
    }
  });

  it("rejects requests without the cron bearer secret", async () => {
    const response = await GET(
      new Request("http://localhost/api/internal/workflows/recover")
    );

    expect(response.status).toBe(401);
    expect(recoverDurableWorkflows).not.toHaveBeenCalled();
  });

  it("keeps the intake work the answer did not wait for alive after it", async () => {
    vi.mocked(recoverDurableWorkflows).mockResolvedValue({ failedSteps: ["intake-analyses-over-time"] } as never);
    const response = await GET(new Request("http://localhost/api/internal/workflows/recover", {
      headers: { Authorization: "Bearer cron-test-secret" },
    }));
    expect(await response.json()).toEqual({ failedSteps: ["intake-analyses-over-time"] });

    const work = Promise.resolve();
    vi.mocked(recoverDurableWorkflows).mock.calls[0][0]!.keepAlive!(work);
    expect(after.mock.calls[0][0]()).toBe(work);
  });
});
