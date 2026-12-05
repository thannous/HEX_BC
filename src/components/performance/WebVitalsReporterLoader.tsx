"use client";

import dynamic from "next/dynamic";

// The reporter renders nothing, so it leaves the first-load JS of every dashboard page and
// subscribes once its chunk arrives after hydration. Its observers are buffered: FCP, LCP,
// CLS and TTFB come out the same, and so does an INP made of interactions of 104 ms or more
// or of the first input. What the later subscription can miss: a shorter interaction after
// the first one that happens before the chunk arrives, and a visit closed before then.
const WebVitalsReporter = dynamic(
  () => import("@/components/performance/WebVitalsReporter").then((m) => m.WebVitalsReporter),
  { ssr: false }
);

export function WebVitalsReporterLoader({ buildId }: Readonly<{ buildId?: string | null }>) {
  return <WebVitalsReporter buildId={buildId} />;
}
