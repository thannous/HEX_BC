"use client";

import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

const PlanReader = dynamic(() => import("@/components/takeoff/TakeoffPlanChooserPreview").then(mod => mod.TakeoffPlanChooserPreview), {
  loading: () => <p role="status">Ouverture du plan…</p>,
});

/** Keep the browser's PDF viewer for text selection and search. A sandboxed or native frame
 * owns its gestures, so switch to our canvas when the reader wants plan navigation. */
export function PdfNavigation({ url, name, page, children, initialPlan = false }: {
  url: string; name: string; page?: number | null; children: ReactNode; initialPlan?: boolean;
}) {
  const [plan, setPlan] = useState(initialPlan);
  return (
    <div className="w-full min-w-0 space-y-2">
      <Button type="button" size="sm" variant="outline" aria-pressed={plan} onClick={() => setPlan(!plan)}>
        {plan ? "Revenir au lecteur PDF" : "Mode plan"}
      </Button>
      {plan ? <PlanReader href={url.split("#")[0]} name={name} firstPage={page ?? 1} /> : children}
    </div>
  );
}
