"use client";

import { SWRConfig, type SWRConfiguration } from "swr";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToastProvider } from "@/components/feedback/toast-provider";

// Disable focus-switch refetch storms globally while keeping SWR's deduping
// window below the 5 s live-polling interval (useTakeoffRequestActivity) and
// leaving keepPreviousData / focusThrottleInterval opt-in per hook so modals
// never leak stale entity data and explicit revalidateOnFocus hooks stay responsive.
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
    <SWRConfig value={APP_SWR_CONFIG}>
      <ToastProvider>
        <TooltipProvider>
          <ConfirmProvider>{children}</ConfirmProvider>
        </TooltipProvider>
      </ToastProvider>
    </SWRConfig>
  );
}
