import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WebVitalsReporterLoader } from "@/components/performance/WebVitalsReporterLoader";
import type { WebVitalMetricInput } from "@/lib/performance/web-vitals";

// Only the browser-metric libraries are replaced: the test reads the beacons sent once the
// reporter has loaded behind the loader.
const metricSources = vi.hoisted(() => ({
  plain: null as ((metric: WebVitalMetricInput) => void) | null,
}));

vi.mock("next/web-vitals", () => ({
  useReportWebVitals: (callback: (metric: WebVitalMetricInput) => void) => {
    metricSources.plain = callback;
  },
}));

vi.mock("next/dist/compiled/web-vitals-attribution", () => ({ onINP: vi.fn() }));

const sendBeacon = vi.fn<(endpoint: string, body: string) => boolean>(() => true);

describe("WebVitalsReporterLoader", () => {
  beforeEach(() => {
    metricSources.plain = null;
    vi.stubEnv("NEXT_PUBLIC_WEB_VITALS_ENDPOINT", "https://vitals.example.test/collect");
    vi.stubEnv("NEXT_PUBLIC_WEB_VITALS_SAMPLE_RATE", "1");
    Object.defineProperty(navigator, "sendBeacon", { value: sendBeacon, configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("reports the page's metrics with the build id once the reporter has loaded", async () => {
    render(<WebVitalsReporterLoader buildId="build-1" />);
    await waitFor(() => expect(metricSources.plain).not.toBeNull());

    metricSources.plain?.({
      id: "v6-lcp",
      name: "LCP",
      value: 1200,
      delta: 1200,
      rating: "good",
      navigationType: "navigate",
    });

    expect(sendBeacon).toHaveBeenCalledWith("https://vitals.example.test/collect", expect.any(String));
    expect(JSON.parse(sendBeacon.mock.calls[0]![1])).toEqual(
      expect.objectContaining({ name: "LCP", value: 1200, buildId: "build-1" })
    );
  });
});
