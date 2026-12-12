"use client";

import { lazy, Suspense, useState, type ComponentProps, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import {
  createTakeoffToolViewStore, TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext,
} from "./takeoff-tool-view";
import type { AtelierMode } from "./TakeoffPageTools";

const TakeoffPageTools = lazy(() => import("./TakeoffPageTools"));

// The review routes publish their own tools. Keep their view store and
// browser permissions, without importing the list and detail controllers.
function PageRegistration(props: ComponentProps<typeof TakeoffPageTools>) {
  const pathname = usePathname();
  return pathname === `/dashboard/affaires/${props.projectId}/takeoff` ? <TakeoffPageTools {...props} /> : null;
}

/**
 * The takeoff page's views (takeoff-tool-view), its WebMCP tools (`enabled`, MERGEONE_WEBMCP), the assistant's guided
 * review of the gaps, which reads the same views, and the preview of an item template's application (TI-741).
 */
export function TakeoffToolsProvider({ projectId, tenantId, userId, enabled, atelierMode, children }: {
  projectId: string; tenantId: string; userId: string; enabled: boolean; atelierMode?: AtelierMode; children: ReactNode;
}) {
  const [store] = useState(createTakeoffToolViewStore);
  return (
    <TakeoffToolViewContext.Provider value={store}>
      <Suspense fallback={null}>
        <PageRegistration projectId={projectId} tenantId={tenantId} userId={userId} enabled={enabled} store={store} atelierMode={atelierMode} />
      </Suspense>
      <TakeoffBrowserToolsEnabledContext.Provider value={enabled}>{children}</TakeoffBrowserToolsEnabledContext.Provider>
    </TakeoffToolViewContext.Provider>
  );
}
