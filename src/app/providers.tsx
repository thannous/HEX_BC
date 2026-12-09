"use client";

import { SWRConfig, type SWRConfiguration } from "swr";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";
import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { ToastProvider } from "@/components/feedback/toast-provider";
import { installKeylessKeyEventGuard } from "@/lib/keyless-key-events";

// At this module's evaluation, before any component's listener: the window's capture phase sees key events first.
installKeylessKeyEventGuard();

// Disable focus-switch refetch storms globally and dedupe reads started by a
// mount, a focus or a reconnection within 4 s, leaving keepPreviousData /
// focusThrottleInterval opt-in per hook so modals never leak stale entity data
// and explicit revalidateOnFocus hooks stay responsive. A `mutate()` is never
// deduped: the takeoff screens, which read again when the affaire's takeoff
// marker moves (useFollowTakeoffActivity) rather than on an interval, send each
// read they ask for, even 1 s after the previous one (AffaireTakeoffZone.test).
export const APP_SWR_CONFIG: SWRConfiguration = {
  revalidateOnFocus: false,
  dedupingInterval: 4_000,
};

export default function AppProviders({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <UiLanguageProvider>
      <SWRConfig value={APP_SWR_CONFIG}>
        <ToastProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </ToastProvider>
      </SWRConfig>
    </UiLanguageProvider>
  );
}
