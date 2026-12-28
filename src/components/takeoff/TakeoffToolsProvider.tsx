"use client";

import { Suspense, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import { usePathname } from "next/navigation";

import { Button } from "@/components/ui/button";

import {
  createTakeoffToolViewStore, TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext,
} from "./takeoff-tool-view";
import type { AtelierMode } from "./TakeoffPageTools";

type Registration = typeof import("./TakeoffPageTools").default;

// The review routes publish their own tools. Keep their view store and
// browser permissions, without importing the list and detail controllers.
function PageRegistration(props: ComponentProps<Registration>) {
  const onPage = usePathname() === `/dashboard/affaires/${props.projectId}/takeoff`;
  const [Tools, setTools] = useState<Registration | null>();
  useEffect(() => {
    if (!onPage || Tools !== undefined) return;
    let active = true;
    void import("./TakeoffPageTools").then(
      module => { if (active) setTools(() => module.default); },
      () => { if (active) setTools(null); },
    );
    return () => { active = false; };
  }, [onPage, Tools]);

  if (!onPage || Tools === undefined) return null;
  if (Tools === null) return (
    <p role="status" className="mb-2 flex items-center gap-2 text-sm">
      Les outils de l&apos;assistant n&apos;ont pas pu se charger.
      <Button type="button" size="xs" variant="outline" onClick={() => setTools(undefined)}>Réessayer</Button>
    </p>
  );
  return <Tools {...props} />;
}

/**
 * The takeoff page's views (takeoff-tool-view), its WebMCP tools (`enabled`, MERGEONE_WEBMCP), the assistant's guided
 * review of the gaps, which reads the same views, and the preview of an item template's application (TI-741).
 */
export function TakeoffToolsProvider({ projectId, projectName, tenantId, userId, enabled, atelierMode, children }: {
  projectId: string; projectName?: string; tenantId: string; userId: string; enabled: boolean; atelierMode?: AtelierMode; children: ReactNode;
}) {
  const [store] = useState(createTakeoffToolViewStore);
  return (
    <TakeoffToolViewContext.Provider value={store}>
      <Suspense fallback={null}>
        <PageRegistration projectId={projectId} projectName={projectName} tenantId={tenantId} userId={userId} enabled={enabled} store={store} atelierMode={atelierMode} />
      </Suspense>
      <TakeoffBrowserToolsEnabledContext.Provider value={enabled}>{children}</TakeoffBrowserToolsEnabledContext.Provider>
    </TakeoffToolViewContext.Provider>
  );
}
