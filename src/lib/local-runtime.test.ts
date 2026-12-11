import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isLocalRuntime, isLocalRuntimeBuild, isLocalSupabaseOrigin } from "@/lib/local-runtime";
import { getDevHttpsOrigins, getSupabaseCookieOptions } from "@/lib/supabase/public-env";

/** What `npm run serve:local` gives the build and the server. */
const localBuild = {
  NODE_ENV: "production",
  NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1",
  MERGEONE_LOCAL_RUNTIME: "1",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
};
const markers = ["E2E_ARMY", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV",
  "NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME", "MERGEONE_LOCAL_RUNTIME", "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS"];

function stub(environment: Record<string, string>) {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
}

beforeEach(() => {
  // The runner's own CI or Vercel variables must not decide these cases.
  for (const name of markers) vi.stubEnv(name, "");
});
afterEach(() => vi.unstubAllEnvs());

describe("MergeOne local", () => {
  it.each(["http://127.0.0.1:54321", "http://localhost:54321", "http://[::1]:54321"])(
    "is every development server on a loopback Supabase (%s), TesterArmy's included", (url) => {
      stub({ NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: url });
      expect(isLocalRuntime()).toBe(true);
      stub({ E2E_ARMY: "1", CI: "true" });
      expect(isLocalRuntime()).toBe(true);
      expect(isLocalRuntimeBuild()).toBe(true);
    });

  it.each(["https://project-fixture.supabase.co", "http://192.168.1.5:54321", ""])(
    "is not a plain next dev on %s, such as .env.local's hosted project", (url) => {
      stub({ NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: url });
      expect(isLocalRuntimeBuild()).toBe(false);
      expect(isLocalRuntime()).toBe(false);
    });

  it("is a production build only when serve:local built and started it", () => {
    stub(localBuild);
    expect(isLocalRuntimeBuild()).toBe(true);
    expect(isLocalRuntime()).toBe(true);
  });

  it("is never a test run, nor a production build without the opt-in", () => {
    stub({ NODE_ENV: "test", MERGEONE_LOCAL_RUNTIME: "1", NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "1", NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321" });
    expect(isLocalRuntime()).toBe(false);
    stub({ NODE_ENV: "production", MERGEONE_LOCAL_RUNTIME: "", NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "" });
    expect(isLocalRuntimeBuild()).toBe(false);
    expect(isLocalRuntime()).toBe(false);
  });

  it.each([
    ["the server's opt-in", { MERGEONE_LOCAL_RUNTIME: "" }],
    ["the build's opt-in", { NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME: "" }],
    ["the local stack", { NEXT_PUBLIC_SUPABASE_URL: "https://project-fixture.supabase.co" }],
  ])("needs %s: one variable leaking into the hosted application is not enough", (_case, missing) => {
    stub({ ...localBuild, ...missing });
    expect(isLocalRuntime()).toBe(false);
  });

  it.each([
    ["a TesterArmy campaign", { E2E_ARMY: "1" }],
    ["CI", { CI: "true" }],
    ["Vercel", { VERCEL: "1" }],
    ["a Vercel environment", { VERCEL_ENV: "production" }],
    ["a Vercel URL", { VERCEL_URL: "mergeone.vercel.app" }],
    ["a Vercel target", { VERCEL_TARGET_ENV: "preview" }],
  ])("refuses a production build under %s", (_case, marker) => {
    stub({ ...localBuild, ...marker });
    expect(isLocalRuntime()).toBe(false);
  });

  it("refuses a build Vercel made, in the browser too", () => {
    stub({ ...localBuild, NEXT_PUBLIC_VERCEL_ENV: "production" });
    expect(isLocalRuntimeBuild()).toBe(false);
    expect(isLocalRuntime()).toBe(false);
  });

  it.each(["0", "false"])("keeps a production build local when CI is « %s »", (ci) => {
    stub({ ...localBuild, CI: ci });
    expect(isLocalRuntime()).toBe(true);
  });

  it.each([
    ["http://127.0.0.1:54321", true],
    ["http://127.0.0.1:54321/", true],
    ["http://localhost:54321", false],
    ["http://[::1]:54321", false],
    ["http://127.0.0.1", false],
    ["https://127.0.0.1:54321", false],
    ["http://127.0.0.1:54321/rest/v1", false],
    ["http://user@127.0.0.1:54321", false],
    ["https://project-fixture.supabase.co", false],
    ["", false],
  ])("takes %s as the local stack: %s", (url, local) => {
    expect(isLocalSupabaseOrigin(url)).toBe(local);
  });
});

describe("the HTTPS proxy origin and the session cookie", () => {
  const origin = "https://poste.exemple.ts.net:8443";

  it("follow the build: declared origins and the proxy's cookie in MergeOne local", () => {
    stub({ ...localBuild, NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: origin });
    expect(getDevHttpsOrigins()).toEqual([origin]);
    expect(getSupabaseCookieOptions()).toEqual({ name: "mergeone-dev-https-auth", secure: true });
  });

  it("serve plain http on loopback without a proxy, as next dev does", () => {
    stub(localBuild);
    expect(getSupabaseCookieOptions()).toEqual({ secure: false });
  });

  it("are ignored by any other production build, which keeps a secure cookie", () => {
    stub({ NODE_ENV: "production", NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS: origin, NEXT_PUBLIC_SUPABASE_URL: "https://project-fixture.supabase.co" });
    expect(getDevHttpsOrigins()).toEqual([]);
    expect(getSupabaseCookieOptions()).toEqual({ secure: true });
  });
});
