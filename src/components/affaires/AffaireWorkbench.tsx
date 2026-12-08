"use client";

import type { ReactNode } from "react";

export { affaireSectionFromLocation, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";

/** What the hub's current section shows; its sections stand under the page's head (AffaireHubHeader). */
export function AffaireWorkbench({ children }: { children: ReactNode }) {
  return (
    <div className="affaire-workbench-frame">
      <div className="affaire-workbench-layout">
        <div className="affaire-workbench-content" id="affaire-workbench-content">{children}</div>
      </div>
    </div>
  );
}
