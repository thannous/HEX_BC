import { useSyncExternalStore } from "react";

const noSubscription = () => () => undefined;
const isApplePlatform = () => /mac|iphone|ipad|ipod/i.test(navigator.userAgent);

/** Whether shortcuts read « ⌘ » rather than « Ctrl ». False on the server and until hydration, then the device's. */
export function useIsApplePlatform(): boolean {
  return useSyncExternalStore(noSubscription, isApplePlatform, () => false);
}
