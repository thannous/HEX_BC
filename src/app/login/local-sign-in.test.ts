import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { headers } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { readLocalAccounts } from "./local-accounts";
import { signInAsLocalAccount } from "./local-sign-in";
import LoginPage from "./page";

vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock(import("./local-accounts"), async (importOriginal) => ({
  ...await importOriginal(),
  readLocalAccounts: vi.fn(),
}));

const fictionalAccount = { email: "fictional-admin@example.test", password: "fictional-password" };
const proxyOrigin = "https://mergeone.dev.test";
/** What Next sees behind the documented proxy: its name in Host and X-Forwarded-Host, HTTPS forwarded. */
const proxied = (overrides: Record<string, string> = {}) => new Headers({
  host: "mergeone.dev.test",
  "x-forwarded-host": "mergeone.dev.test",
  "x-forwarded-proto": "https",
  origin: proxyOrigin,
  ...overrides,
});
/** What Next sees when the browser reaches it directly: Next fills X-Forwarded-Host with Host. */
const loopback = (overrides: Record<string, string> = {}) => new Headers({
  host: "localhost:3001",
  "x-forwarded-host": "localhost:3001",
  "x-forwarded-proto": "http",
  origin: "http://localhost:3001",
  ...overrides,
});

function acceptSignIn() {
  const signInWithPassword = vi.fn().mockResolvedValue({ error: null });
  vi.mocked(readLocalAccounts).mockReturnValue({
    admin: fictionalAccount, engineer: fictionalAccount, director: fictionalAccount, viewer: fictionalAccount,
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(
    { auth: { signInWithPassword } } as unknown as Awaited<ReturnType<typeof createSupabaseServerClient>>,
  );
  return signInWithPassword;
}

async function showsLocalAccounts(request: Headers) {
  vi.mocked(headers).mockResolvedValue(request as Awaited<ReturnType<typeof headers>>);
  return (await LoginPage()).props.showLocalAccounts as boolean;
}

function withOrigin(request: Headers, origin: string | null) {
  if (origin === null) request.delete("origin");
  else request.set("origin", origin);
  return request as Awaited<ReturnType<typeof headers>>;
}

function expectNoCredentialsRead() {
  expect(readLocalAccounts).not.toHaveBeenCalled();
  expect(createSupabaseServerClient).not.toHaveBeenCalled();
}

describe("local test account sign-in", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN", "1");
    vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN_ORIGINS", "");
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it.each([
    ["NODE_ENV", "production"],
    ["MERGEONE_DEV_SUPABASE_TARGET", ""],
  ])("never reads credentials when %s is « %s »", async (name, value) => {
    vi.stubEnv(name, value);
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expect(headers).not.toHaveBeenCalled();
    expectNoCredentialsRead();
  });

  describe("in a production build", () => {
    beforeEach(() => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME", "1");
      vi.stubEnv("MERGEONE_LOCAL_RUNTIME", "1");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
      for (const name of ["E2E_ARMY", "CI", "VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV"]) vi.stubEnv(name, "");
    });

    it("shows the buttons and signs in on loopback when serve:local built and started it", async () => {
      const signIn = acceptSignIn();
      expect(await showsLocalAccounts(loopback())).toBe(true);
      expect(await signInAsLocalAccount("director")).toBe(true);
      expect(signIn).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["E2E_ARMY", "1"],
      ["VERCEL", "1"],
      ["MERGEONE_LOCAL_RUNTIME", ""],
      ["NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME", ""],
      ["NEXT_PUBLIC_SUPABASE_URL", "https://project-fixture.supabase.co"],
    ])("stays closed when %s is « %s »", async (name, value) => {
      vi.stubEnv(name, value);
      expect(await showsLocalAccounts(loopback())).toBe(false);
      expect(await signInAsLocalAccount("admin")).toBe(false);
      expectNoCredentialsRead();
    });
  });

  it("refuses a different origin even when the requested host is loopback", async () => {
    vi.mocked(headers).mockResolvedValue(new Headers({
      host: "localhost:3001",
      origin: "https://example.test",
    }));
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expectNoCredentialsRead();
  });

  it("shows the buttons and signs in on loopback", async () => {
    const signIn = acceptSignIn();
    expect(await showsLocalAccounts(loopback())).toBe(true);
    expect(await signInAsLocalAccount("engineer")).toBe(true);
    expect(signIn).toHaveBeenCalledWith(fictionalAccount);
  });

  it("refuses a loopback host that a tunnel forwarded under another name", async () => {
    expect(await showsLocalAccounts(loopback({ "x-forwarded-host": "tunnel.example.test" }))).toBe(false);
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expectNoCredentialsRead();
  });

  it.each([["no Origin", null], ["a null Origin", "null"]])("refuses a loopback sign-in with %s", async (_case, origin) => {
    vi.mocked(headers).mockResolvedValue(withOrigin(loopback(), origin));
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expectNoCredentialsRead();
  });

  it("refuses a loopback launch reached through a forwarded host", async () => {
    expect(await showsLocalAccounts(proxied())).toBe(false);
    expect(await signInAsLocalAccount("admin")).toBe(false);
    expectNoCredentialsRead();
  });

  describe("behind an HTTPS proxy", () => {
    beforeEach(() => {
      vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN", "0");
      vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN_ORIGINS", proxyOrigin);
    });

    it("shows the buttons and signs in on the opted-in origin", async () => {
      const signIn = acceptSignIn();
      expect(await showsLocalAccounts(proxied())).toBe(true);
      expect(await signInAsLocalAccount("viewer")).toBe(true);
      expect(signIn).toHaveBeenCalledWith(fictionalAccount);
    });

    it.each([
      ["another forwarded host", { host: "other.dev.test", "x-forwarded-host": "other.dev.test", origin: "https://other.dev.test" }],
      ["a forwarded host that differs from Host", { "x-forwarded-host": "other.dev.test" }],
      ["an http forwarded protocol", { "x-forwarded-proto": "http" }],
      ["a loopback request", { host: "localhost:3001", "x-forwarded-host": "localhost:3001", origin: "http://localhost:3001" }],
    ])("refuses %s without reading credentials", async (_case, overrides) => {
      expect(await showsLocalAccounts(proxied(overrides))).toBe(false);
      expect(await signInAsLocalAccount("admin")).toBe(false);
      expectNoCredentialsRead();
    });

    it.each([
      ["another origin", "https://other.dev.test"],
      ["no Origin", null],
      ["a null Origin", "null"],
    ])("refuses a sign-in with %s", async (_case, origin) => {
      vi.mocked(headers).mockResolvedValue(withOrigin(proxied(), origin));
      expect(await signInAsLocalAccount("admin")).toBe(false);
      expectNoCredentialsRead();
    });

    it.each([
      ["NODE_ENV", "production"],
      ["MERGEONE_DEV_SUPABASE_TARGET", "hosted"],
      ["MERGEONE_DEV_SUPABASE_TARGET", ""],
    ])("stays closed when %s is « %s », whatever the opt-in says", async (name, value) => {
      vi.stubEnv(name, value);
      expect(await showsLocalAccounts(proxied())).toBe(false);
      expect(await signInAsLocalAccount("admin")).toBe(false);
      expectNoCredentialsRead();
    });

    describe("with loopback opened by the same launch", () => {
      beforeEach(() => vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN", "1"));

      it("signs in on loopback and on the opted-in origin", async () => {
        const signIn = acceptSignIn();
        expect(await showsLocalAccounts(loopback())).toBe(true);
        expect(await signInAsLocalAccount("engineer")).toBe(true);
        expect(await showsLocalAccounts(proxied())).toBe(true);
        expect(await signInAsLocalAccount("viewer")).toBe(true);
        expect(signIn).toHaveBeenCalledTimes(2);
      });

      it.each([
        ["forwarded under another name", { "x-forwarded-host": "tunnel.example.test" }],
        ["forwarded over HTTPS by a proxy that rewrote Host", { "x-forwarded-proto": "https" }],
      ])("still refuses a loopback host %s", async (_case, overrides) => {
        expect(await showsLocalAccounts(loopback(overrides))).toBe(false);
        expect(await signInAsLocalAccount("admin")).toBe(false);
        expectNoCredentialsRead();
      });

      it.each([
        ["a loopback request carrying the proxy's Origin", loopback({ origin: proxyOrigin })],
        ["a proxied request carrying a loopback Origin", proxied({ origin: "http://localhost:3001" })],
      ])("refuses %s", async (_case, request) => {
        vi.mocked(headers).mockResolvedValue(request as Awaited<ReturnType<typeof headers>>);
        expect(await signInAsLocalAccount("admin")).toBe(false);
        expectNoCredentialsRead();
      });
    });

    it("stays closed on a proxied launch without the opt-in", async () => {
      vi.stubEnv("MERGEONE_DEV_QUICK_LOGIN_ORIGINS", "");
      expect(await signInAsLocalAccount("admin")).toBe(false);
      expect(headers).not.toHaveBeenCalled();
      expect(await showsLocalAccounts(proxied())).toBe(false);
      expectNoCredentialsRead();
    });
  });
});
