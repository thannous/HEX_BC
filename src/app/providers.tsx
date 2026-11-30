"use client";

import { SWRConfig, type SWRConfiguration } from "swr";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ToastProvider } from "@/components/feedback/toast-provider";

export const APP_SWR_CONFIG: SWRConfiguration = {
  revalidateOnFocus: false,
  dedupingInterval: 30_000,
  focusThrottleInterval: 60_000,
  keepPreviousData: true,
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
