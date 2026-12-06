"use client";

import type { ReactNode } from "react";

import type { PageNavigation } from "@/components/shell/page-navigation";
import { AffaireSectionRow } from "./AffaireSectionRow";

export { affaireSectionFromLocation, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";

/** The hub's frame: the affaire's sections, then what the current one shows. */
export function AffaireWorkbench({ navigation, children }: {
  navigation: PageNavigation;
  children: ReactNode;
}) {
  return (
    <div className="affaire-workbench-frame">
      <div className="affaire-workbench-layout">
        <AffaireSectionRow navigation={navigation} />
        <div className="affaire-workbench-content" id="affaire-workbench-content">{children}</div>
      </div>
    </div>
  );
}
