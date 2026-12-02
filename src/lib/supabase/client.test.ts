import { afterEach, describe, expect, it, vi } from "vitest";

const createBrowserClient = vi.hoisted(() => vi.fn());
vi.mock("@supabase/ssr", () => ({ createBrowserClient }));

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  createBrowserClient.mockClear();
});

async function openBrowserClient(origin: string, environment = "development") {
  vi.stubEnv("NODE_ENV", environment);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "example-public-key");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://mergeone.dev.test");
  vi.stubGlobal("window", { location: { origin } });
  const { createSupabaseBrowserClient } = await import("./client");
  createSupabaseBrowserClient();
}

describe("Supabase browser client behind a development TLS proxy", () => {
  it("uses the current HTTPS origin and shares the secure cookie configuration with the server", async () => {
    await openBrowserClient("https://mergeone.dev.test");
    const { getSupabaseCookieOptions } = await import("./public-env");
    const supabaseCookieOptions = getSupabaseCookieOptions();
    expect(supabaseCookieOptions).toMatchObject({ name: expect.any(String), secure: true });
    expect(createBrowserClient).toHaveBeenCalledWith(
      "https://mergeone.dev.test", "example-public-key", { cookieOptions: supabaseCookieOptions },
    );
  });

  it.each([
    ["https://mergeone.dev.test.other.test", "development"],
    ["https://mergeone.dev.test:8443", "development"],
    ["http://mergeone.dev.test", "development"],
    ["https://mergeone.dev.test", "production"],
  ])("keeps the configured backend for %s in %s", async (origin, environment) => {
    await openBrowserClient(origin, environment);
    expect(createBrowserClient).toHaveBeenCalledWith(
      "http://127.0.0.1:54321", "example-public-key", expect.any(Object),
    );
  });
});
