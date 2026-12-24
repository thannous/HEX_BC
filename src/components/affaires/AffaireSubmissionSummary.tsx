"use client";

import { isConsultationRule, savedCategory } from "@/lib/affaires/document-triage";
import { describeSubmissionCheck } from "./AffairePilotagePanel.logic";
import { AffaireAssignment } from "./AffaireAssignment";
import { formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { Button } from "@/components/ui/button";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import { RegisterCard } from "@/components/ui/register-card";
import { useOptionalUserContext } from "@/lib/auth/user-context";

type Props = {
  projectId: string;
  deadline?: string | null;
  pendingChecks?: readonly { key: string; label: string; count: number }[];
  documents?: AffaireIntakeWorkspace["documents"];
  onOpenDossier: () => void;
};

/** A pricing schedule is a clue, not proof of what the client wants back. */
export function AffaireSubmissionSummary({ projectId, deadline, documents, onOpenDossier, pendingChecks }: Props) {
  const member = useOptionalUserContext()?.profile?.tenant_role;
  const sources = documents?.filter((item) => !item.isBeingDeleted && (!item.uploadStatus || item.uploadStatus === "uploaded"));
  const schedules = sources?.filter((item) => item.detectedCategory === "dpgf" || item.detectedCategory === "bpu_dqe");
  const regulation = sources?.find(isConsultationRule);
  const items: DefinitionItem[] = [
    { term: "Date de remise · heure de Paris", value: deadline ? formatSubmissionDeadline(deadline) : "À renseigner" },
    { term: "Livrables à confirmer dans le règlement", mono: false, value: <span className="break-words">
      {schedules?.length
        ? `Bordereaux reçus · ${schedules.map((item) => item.fileName).slice(0, 2).join(", ")}${schedules.length > 2 ? ` (+${schedules.length - 2})` : ""}`
        : "À vérifier dans le règlement"}
      {regulation ? <span className="block text-muted-foreground">{savedCategory(regulation) === "reglement" ? "Règlement" : "Règlement possible"} · {regulation.fileName}</span> : null}
    </span> },
    ...(pendingChecks?.length ? [{ term: "Avant envoi", mono: false, value: <ul>
      {pendingChecks.map((flag) => <li key={flag.key}>{describeSubmissionCheck(flag)}</li>)}
    </ul> }] : []),
    ...(member ? [{ term: "Chargé d’affaires", mono: false, value: <AffaireAssignment projectId={projectId} asValue /> }] : []),
  ];
  return (
    <RegisterCard title="Préparation de l’offre client" className="mb-4"
      actions={<Button size="sm" variant="outline" onClick={onOpenDossier}>Vérifier le dossier</Button>}>
      <DefinitionList items={items} />
    </RegisterCard>
  );
}
