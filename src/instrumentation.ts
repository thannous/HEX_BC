import type { Instrumentation } from "next";

export async function register() {
  // Les hooks process ne concernent que le runtime Node ; l'Edge Runtime ne
  // doit meme pas charger le module (voir error-reporter.ts).
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installProcessErrorHooks } = await import(
      "@/lib/observability/error-reporter"
    );
    installProcessErrorHooks();

    // One set of worker loops per process, even if Next registers this hook again (each extra set polls Supabase).
    const process_ = globalThis as typeof globalThis & { __mergeoneLocalWorkersStarted?: boolean };
    if (process.env.NODE_ENV === "development" && !process_.__mergeoneLocalWorkersStarted) {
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
      path: request.path,
      method: request.method,
      routerKind: context.routerKind,
      routePath: context.routePath,
      routeType: context.routeType,
    },
  });
};
