import { describe, expect, it, vi } from "vitest";

import { checkSessionWithAuth } from "./session-check";

// The real next/headers, not mocked: outside any request it throws Next's own error, which
// session-check.ts must recognise as "no request" (and ask Auth) after a Next upgrade too.
describe("the session check outside any request, with the real next/headers", () => {
  it("asks Auth instead of throwing", async () => {
    const getUser = vi.fn().mockResolvedValue({ data: { user: { id: "fictional-user" } }, error: null });

    await expect(checkSessionWithAuth({ auth: { getUser } } as never, "reuse-on-read"))
      .resolves.toEqual({ user: { id: "fictional-user" }, error: null });
    expect(getUser).toHaveBeenCalledOnce();
  });
});
