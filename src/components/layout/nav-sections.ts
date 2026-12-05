"use client";

import { useOptionalUserContext } from "@/lib/auth/user-context";
import { buildNavGroups } from "@/lib/navigation/build-nav-groups";
import { normalizeUiMode } from "@/lib/ui-mode";

/**
 * Whether the user's navigation holds this section (a sidebar item's nav id). It reads the same role and mode as the
 * shell, from the user context the server gives, so it never changes after hydration. Outside that context nothing is
 * hidden.
 */
export function useHasNavSection(section: string | undefined) {
  const user = useOptionalUserContext();
  if (!section || !user) return true;
  const profile = user.profile;
  const groups = buildNavGroups({
    role: profile?.tenant_role ?? null,
    uiMode: normalizeUiMode(profile?.ui_mode),
    featureFlags: { takeoffEnabled: true },
  });
  return groups.some(group => group.items.some(item => item.navId === section));
}
