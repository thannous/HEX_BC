import { useState } from "react";

import type { AffaireOverviewTab } from "@/lib/affaires/hub-panels";

import { AffaireOverview, type AffaireOverviewProps } from "./AffaireOverview";

/** A fictional affaire's overview, before any piece or line: what each test changes, it says. */
export const OVERVIEW_PROJECT = "5d0c8a51-3f2e-4b7a-9c6d-1e2f3a4b5c6d";

export function overviewProps(overrides: Partial<AffaireOverviewProps> = {}): AffaireOverviewProps {
  return {
    projectId: OVERVIEW_PROJECT, projectName: "Résidence fictive",
    intakeWorkspace: { documents: [], missingPieces: [], briefDraft: null } as never,
    dpgfSource: null, plansSummary: null, approvalSummary: null, registerSummary: null,
    currentVersion: { id: "version-1", status: "draft", versionNumber: 1 }, lineCount: 0,
    registerEntries: [], registerTimeline: [], approvalJournal: null, takeoffZone: null,
    totalHtCents: null, marginPercent: null, versionsCount: 1, acceptedVersionId: null, versions: null,
    tab: "avancement", onTabChange: () => undefined, onOpenDocuments: () => undefined,
    ...overrides,
  };
}

/** The overview with its tab held as the hub holds it, `onTabChange` told of each change. */
export function ControlledOverview({ onTabChange, tab: initial = "avancement", ...props }: AffaireOverviewProps) {
  const [tab, setTab] = useState<AffaireOverviewTab>(initial);
  return <AffaireOverview {...props} tab={tab} onTabChange={(next) => { setTab(next); onTabChange(next); }} />;
}
