import { afterEach, describe, expect, it, vi } from "vitest";

const headers = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ headers }));

afterEach(() => {
  vi.resetModules();
  vi.unstubAllEnvs();
  headers.mockReset();
});

const signedUrl = "http://127.0.0.1:54321/storage/v1/object/upload/sign/plans/plan%20A.pdf?token=fake%2Btoken#page=2";
const trustedHost = "mergeone.dev.test";

async function browserStorageUrl() {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", `https://${trustedHost}`);
  return (await import("./browser-storage-url")).browserStorageUrl;
}

describe("browser-facing signed Storage URL", () => {
  it("uses the authorized HTTPS origin and preserves the exact path, token and fragment", async () => {
    headers.mockResolvedValue(new Headers({
      host: trustedHost, "x-forwarded-host": trustedHost, "x-forwarded-proto": "https",
    }));
    const toBrowserUrl = await browserStorageUrl();
    expect(await toBrowserUrl(signedUrl)).toBe(
      "https://mergeone.dev.test/storage/v1/object/upload/sign/plans/plan%20A.pdf?token=fake%2Btoken#page=2",
    );
    expect(await toBrowserUrl(signedUrl.replace("127.0.0.1", "external.test"))).toContain("external.test");
    const administrativeUrl = "http://127.0.0.1:54321/auth/v1/admin/users";
    expect(await toBrowserUrl(administrativeUrl)).toBe(administrativeUrl);
  });

  it("keeps the original link for a background job without request headers", async () => {
    headers.mockImplementation(() => { throw new Error("outside a request"); });
    const toBrowserUrl = await browserStorageUrl();
    expect(await toBrowserUrl(signedUrl)).toBe(signedUrl);
  });

  it.each([
    ["untrusted.test", "untrusted.test", "https"],
    [trustedHost, "untrusted.test", "https"],
    [trustedHost, trustedHost, "http"],
  ])("keeps the original address for host=%s, forwarded host=%s and protocol=%s", async (host, forwardedHost, proto) => {
    headers.mockResolvedValue(new Headers({ host, "x-forwarded-host": forwardedHost, "x-forwarded-proto": proto }));
    const toBrowserUrl = await browserStorageUrl();
    expect(await toBrowserUrl(signedUrl)).toBe(signedUrl);
  });
});
