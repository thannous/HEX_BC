import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { headers } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readLocalAccounts } from "./local-accounts";
import { signInAsLocalAccount } from "./local-sign-in";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock(import("./local-accounts"), async (importOriginal) => ({
  ...await importOriginal(),
  readLocalAccounts: vi.fn(),
}));

describe("local test account sign-in", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN", "1");
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["NODE_ENV", "production"],
    ["MERGEONE_DEV_SUPABASE_TARGET", "production-full"],
  ])("never reads credentials when %s is %s", async (name, value) => {
    vi.stubEnv(name, value);
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expect(headers).not.toHaveBeenCalled();
    expect(readLocalAccounts).not.toHaveBeenCalled();
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });

  it("refuses a different origin even when the requested host is loopback", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers({
      host: "localhost:3001",
      origin: "https://example.test",
    }));
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expect(readLocalAccounts).not.toHaveBeenCalled();
    expect(createSupabaseServerClient).not.toHaveBeenCalled();
  });
});
