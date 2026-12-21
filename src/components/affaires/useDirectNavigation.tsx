"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useToast } from "@/components/feedback/toast-provider";
import { useAffaireTakeoffZoneRead } from "./useAffaireTakeoffZoneRead";
import { useSearchParams } from "next/navigation";
import { useFeedbackRouter } from "@/components/navigation/NavigationFeedback";
import type { DirectSelection } from "@/components/takeoff/direct-choices";
import { AFFAIRE_TAKEOFF_ZONE_ID, affaireTakeoffZoneHref, type AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";
import { DirectNavigation } from "./DirectNavigation";

type Input = {
  projectId: string;
  activeSection: AffaireWorkbenchSection;
  takeoffEnabled: boolean;
  liveDossier: boolean;
  isReadOnlyReview: boolean;
  showImportFlow: boolean;
  detailsOpen: boolean;
  takeoffDetails: boolean;
  takeoffZoneFocusRequest: number;
  hasContent: boolean;
  takeoffZone: AffaireTakeoffZoneData | null;
  selectGuardedSection: (section: AffaireWorkbenchSection) => void;
  briefOutdated: boolean;
  hasWaitingPieces: boolean;
  hasPlans: boolean;
};

/** Keep Direct, deep links, and the workbench panel on the same address and save guard. */
export function useDirectNavigation({ projectId, activeSection, takeoffEnabled, liveDossier, isReadOnlyReview,
  showImportFlow, detailsOpen, takeoffDetails, hasContent, takeoffZone, selectGuardedSection, briefOutdated,
  hasWaitingPieces, hasPlans, takeoffZoneFocusRequest }: Input) {
  const router = useFeedbackRouter();
  const documentSearchParams = useSearchParams();
  const [tracking, setTracking] = useState(false);
  const [selection, rememberSelection] = useState<DirectSelection>();
  const directChoices = useMemo(() => ({ selection, rememberSelection }), [selection]);
  const takeoffTabRequested = documentSearchParams.get("view") === "takeoff";
  const takeoffDetailsRequested = documentSearchParams.get("metreDetails") === "1";
  const takeoffOptionsRequested = takeoffEnabled && liveDossier && !isReadOnlyReview && documentSearchParams.get("metreOptions") === "1";
  const requestedPlanSet = documentSearchParams.get("launchPlanSet");
  const takeoffOptionsPlanSetId = requestedPlanSet && /^[0-9a-f-]{36}$/i.test(requestedPlanSet) ? requestedPlanSet.toLowerCase() : null;
  const showTakeoffZone = activeSection === "estimate" || (activeSection === "takeoff" && (takeoffZoneFocusRequest > 0 || takeoffOptionsRequested));
  // One condition for the zone and for what the section's content knows of it: the gesture of a request that waits is
  // the zone's when it is on the page, the reading card's otherwise.
  const takeoffZoneOnPage = takeoffEnabled && liveDossier && showTakeoffZone && !showImportFlow;
  const needsTakeoffContent = !hasContent || takeoffDetailsRequested !== takeoffDetails;
  // A refresh streams the requested Métrés content into the workbench after its local tab change.
  useEffect(() => {
    if (takeoffTabRequested && takeoffEnabled && !takeoffOptionsRequested && needsTakeoffContent) router.refresh();
  }, [router, takeoffTabRequested, takeoffEnabled, takeoffOptionsRequested, needsTakeoffContent]);
  const openTakeoffPreparation = useCallback(() => {
    router.push(affaireTakeoffZoneHref(projectId, { openOptions: true }));
  }, [router, projectId]);
  useEffect(() => {
    if (!showTakeoffZone || takeoffZoneFocusRequest === 0 || takeoffOptionsRequested) return;
    const zone = document.getElementById(AFFAIRE_TAKEOFF_ZONE_ID);
    zone?.scrollIntoView({ block: "start", behavior: "smooth" });
    zone?.focus({ preventScroll: true });
  }, [showTakeoffZone, takeoffZoneFocusRequest, takeoffOptionsRequested]);

  const directNavigation = takeoffEnabled && liveDossier && !isReadOnlyReview && !showImportFlow &&
    (activeSection === "dossier" || activeSection === "takeoff") && (
      <DirectHubNavigation projectId={projectId} initialData={takeoffZone}
        current={activeSection === "dossier" ? "dossier" : takeoffOptionsRequested && !tracking ? "preparation" : "suivi"}
        onDossier={activeSection !== "dossier" || detailsOpen ? () => selectGuardedSection("dossier") : undefined}
        onPreparation={takeoffOptionsRequested ? undefined : openTakeoffPreparation}
        onSuivi={activeSection !== "takeoff" || takeoffOptionsRequested ? () => selectGuardedSection("takeoff") : undefined}
        hint={activeSection !== "dossier" ? undefined
          : briefOutdated ? "Brief à actualiser"
          : hasWaitingPieces ? "Classement à terminer"
          : hasPlans ? "Choisissez les plans à lire dans Préparation."
          : "Ajoutez des plans au dossier ou à un jeu de plans."}
      />
    );
  return { directNavigation, directChoices, setTracking, takeoffOptionsRequested,
    takeoffOptionsPlanSetId, showTakeoffZone, takeoffZoneOnPage, needsTakeoffContent, openTakeoffPreparation };
}

// As with the status panel, check an ongoing reading before freezing the options for this member.
function DirectHubNavigation({ projectId, initialData, onPreparation, ...props }:
  Parameters<typeof DirectNavigation>[0] & { projectId: string; initialData: AffaireTakeoffZoneData | null }) {
  const toast = useToast();
  const [checking, setChecking] = useState(false);
  const { shown, refreshForOptions } = useAffaireTakeoffZoneRead({ projectId, initialData, hold: true });
  async function prepare() {
    if (!onPreparation || checking) return;
    if (shown && !shown.latestJob && !shown.request && !shown.unrequestedRunning) return onPreparation();
    const from = window.location.href;
    setChecking(true);
    try {
      const current = await refreshForOptions();
      if (window.location.href !== from) return;
      if (current?.canOperate) onPreparation();
      else toast.error({ title: "Préparation indisponible. Actualisez l’affaire." });
    } catch {
      if (window.location.href === from) toast.error({ title: "État du métré indisponible. Réessayez." });
    } finally { setChecking(false); }
  }
  return <DirectNavigation {...props} hint={checking ? "Vérification du métré…" : props.hint}
    onPreparation={onPreparation && !checking ? prepare : undefined} />;
}
