import { afterEach, describe, expect, it, vi } from "vitest";

import { atelierPilotMode } from "./atelier-sdk-pilot";

vi.mock("server-only", () => ({}));

afterEach(() => vi.unstubAllEnvs());

describe("atelierPilotMode", () => {
  function requestSdk() {
    vi.stubEnv("MERGEONE_ATELIER_UI_SDK", "1");
    vi.stubEnv("VERCEL_GIT_COMMIT_REF", "main");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  }

  it("keeps the local opt-in and enables the SDK by default in production", () => {
    requestSdk();
    vi.stubEnv("VERCEL", undefined);
    expect(atelierPilotMode()).toBe("sdk");

    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("MERGEONE_ATELIER_UI_SDK", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic-project.supabase.co");
    expect(atelierPilotMode()).toBe("sdk");

    vi.stubEnv("VERCEL_ENV", "preview");
    expect(atelierPilotMode()).toBeUndefined();
  });

  it("keeps a remote Supabase target inactive even when the SDK is requested", () => {
    requestSdk();
    vi.stubEnv("VERCEL", undefined);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic-project.supabase.co");
    expect(atelierPilotMode()).toBeUndefined();
  });
});
