import type { Instrumentation } from "next";

export async function register() {
  // Les hooks process ne concernent que le runtime Node ; l'Edge Runtime ne
  // doit meme pas charger le module (voir error-reporter.ts).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installProcessErrorHooks } = await import(
      "@/lib/observability/error-reporter"
    );
    installProcessErrorHooks();

    // MergeOne local (next dev or the local production build) runs its workers itself; the hosted application has none.
    // The first test is inlined at build time (next.config.ts always defines the opt-in), so every other build drops
    // the workers' imports and their traced files; isLocalRuntime() then decides at run time.
    // One set of worker loops per process, even if Next registers this hook again (each extra set polls Supabase).
    const process_ = globalThis as typeof globalThis & { __mergeoneLocalWorkersStarted?: boolean };
    if ((process.env.NODE_ENV === "development" || process.env.NEXT_PUBLIC_MERGEONE_LOCAL_RUNTIME === "1") &&
      (await import("@/lib/local-runtime")).isLocalRuntime() && !process_.__mergeoneLocalWorkersStarted) {
      process_.__mergeoneLocalWorkersStarted = true;
      const { startLocalIntakeRecovery } = await import("@/lib/workflows/intake-launch-recovery");
      startLocalIntakeRecovery();
      const { startLocalTakeoffRetryRecovery } = await import("@/lib/takeoff/local-retry-recovery");
      startLocalTakeoffRetryRecovery();
      const { startLocalTakeoffLaunchConsumer } = await import("@/lib/takeoff/launch-request-consumer");
      startLocalTakeoffLaunchConsumer();
    }
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context
) => {
  const { reportErrorAndWait } = await import(
    "@/lib/observability/error-reporter"
  );
  await reportErrorAndWait({
    error,
    source: "instrumentation.onRequestError",
    context: {
      // Never request.path: it holds the search terms, and the token of the customer portal.
      method: request.method,
      routerKind: context.routerKind,
      routePath: context.routePath,
      routeType: context.routeType,
    },
  });
};
