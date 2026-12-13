"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NativeSelect } from "@/components/ui/native-select";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import type { readDirectionProjectOwnerAction } from "@/app/dashboard/_actions/direction";

type Assignment = Awaited<ReturnType<typeof readDirectionProjectOwnerAction>>;
type Props = { projectId: string };
const roles = { admin: "Administrateur", engineer: "Ingénieur", director: "Directeur", viewer: "Lecteur" };

function useAssignment(projectId: string) {
  const [record, setRecord] = useState<{ id: string; data: Assignment | null }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void import("@/app/dashboard/_actions/direction")
      .then(({ readDirectionProjectOwnerAction }) => readDirectionProjectOwnerAction(projectId))
      .then((data) => { if (active) setRecord({ id: projectId, data }); })
      .catch(() => { if (active) setRecord({ id: projectId, data: null }); });
    return () => { active = false; };
  }, [projectId, attempt]);
  return {
    assignment: record?.id === projectId ? record.data : undefined,
    reload() { setRecord(undefined); setAttempt((n) => n + 1); },
  };
}

function AssignmentDialog({ projectId, assignment, reload, onClose }: Props &
  ReturnType<typeof useAssignment> & { onClose: () => void }) {
  const router = useRouter();
  const selectId = useId();
  const [selectedId, setSelectedId] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const next = assignment?.candidates.find((member) => member.userId === selectedId);
  const current = assignment?.current;
  const admin = useOptionalUserContext()?.profile?.tenant_role === "admin";
  async function confirm() {
    if (!current || !next || pending || failure) return;
    setPending(true);
    try {
      const { assignDirectionProjectOwnerAction } = await import("@/app/dashboard/_actions/direction");
      const result = await assignDirectionProjectOwnerAction({
        projectId, ownerUserId: next.userId, expectedOwnerUserId: current.userId,
      });
      if (!result.ok) {
        setPending(false);
        setFailure(result.message);
        return;
      }
    } catch {
      setPending(false);
      setFailure("Affectation non confirmée. Vérifiez le responsable avant de réessayer.");
      return;
    }
    onClose();
    reload();
    router.refresh();
  }
  return <AffaireConfirmDialog open title="Affecter le chiffrage"
    message={assignment ? `${assignment.projectName} · Responsable actuel — ${assignment.current.label}`
      : assignment === null ? "Impossible de charger le responsable." : "Chargement de l’équipe…"}
    confirmLabel={pending ? "Affectation…" : "Confirmer l’affectation"} confirmDisabled={!next || pending || !!failure}
    cancelDisabled={pending} onCancel={onClose} onConfirm={() => void confirm()}
    errorMessage={failure}>
    {(assignment === null || failure) ? <Button variant="outline" onClick={() => {
      setFailure(null); setSelectedId(""); reload();
    }}>Actualiser le responsable</Button> : null}
    {assignment && !failure && (assignment.candidates.length ?
      <div className="space-y-2">
        <label className="text-sm font-medium" htmlFor={selectId}>Nouveau responsable</label>
        <NativeSelect id={selectId} value={selectedId} disabled={pending}
          onChange={(event) => setSelectedId(event.target.value)}>
          <option value="">Choisir un membre…</option>
          {assignment.candidates.map((member) =>
            <option key={member.userId} value={member.userId}>{member.label} · {roles[member.role]}</option>)}
        </NativeSelect>
        <p role="status" className="text-sm leading-reading">
          {next && current ? <>{next.label} pourra ouvrir et modifier l’affaire, ses pièces et son chiffrage.{" "}
            {current.role === "engineer" ? `${current.label} perdra l’accès à cette affaire.`
              : current.role === "admin" ? `${current.label} gardera ses droits d’administration.`
              : current.role === "director" ? `${current.label} gardera un accès en lecture.`
              : "L’ancien responsable ne conservera que les droits de son rôle."}
          </> : "Cette affaire a un seul responsable. L’affectation le remplace, sans changer les rôles dans l’organisation."}
        </p>
        {next?.role === "engineer" && <p className="text-sm text-muted-foreground">
          Les lignes restent accessibles. L’historique des imports d’un autre utilisateur reste privé. Le brief peut nécessiter une actualisation après le transfert.
        </p>}
      </div> :
      <p className="text-sm">Aucun autre ingénieur ou administrateur disponible.{" "}
        {admin ? <Link className="underline" href="/dashboard/memberships">Gérer les membres</Link>
          : "Contactez un administrateur pour ajouter un collègue."}</p>)}
  </AffaireConfirmDialog>;
}

/** Opened on demand from a row in the register or portfolio. No list of members is read per row. */
export function AffaireAssignmentDialog({ projectId, onClose }: Props & { onClose: () => void }) {
  const state = useAssignment(projectId);
  return <AssignmentDialog projectId={projectId} {...state} onClose={onClose} />;
}

function ManagerAssignment({ projectId, compact }: Props & { compact?: boolean }) {
  const state = useAssignment(projectId);
  const admin = useOptionalUserContext()?.profile?.tenant_role === "admin";
  const [open, setOpen] = useState(false);
  const label = state.assignment?.current.label ?? (state.assignment === null ? "Indisponible" : "Chargement…");
  if (compact) return <>{label}</>;
  return <>
    <strong>{label}</strong>
    {admin && <Button size="sm" variant="outline" onClick={() => setOpen(true)}>Affecter le chiffrage</Button>}
    {admin && open && <AssignmentDialog projectId={projectId} {...state} onClose={() => setOpen(false)} />}
  </>;
}

export function AffaireAssignment({ projectId, compact }: Props & { compact?: boolean }) {
  const profile = useOptionalUserContext()?.profile;
  if (!profile?.tenant_role) return null;
  const manager = profile.tenant_role === "admin" || profile.tenant_role === "director";
  const name = manager ? <ManagerAssignment key={projectId} projectId={projectId} compact={compact} /> : <strong>{profile.full_name} (vous)</strong>;
  if (compact) return name;
  return <div id="affectation" className="flex flex-wrap items-center gap-x-2 gap-y-2 py-2 text-sm">
    <span className="text-muted-foreground">Responsable actuel</span>
    {name}
    <Disclosure className="text-muted-foreground" label="Qui peut ouvrir cette affaire ?">
      <p className="mt-1 max-w-prose">Le responsable et les administrateurs ont accès au dossier.
        La direction peut le consulter. Les autres ingénieurs de l’organisation n’y ont pas accès.</p>
    </Disclosure>
  </div>;
}
