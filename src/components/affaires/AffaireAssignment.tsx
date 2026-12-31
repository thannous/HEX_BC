"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Check, ChevronDown, X } from "lucide-react";
import { allows, inScope, policyOf, ROLES, type Role } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { NativeSelect } from "@/components/ui/native-select";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import type { readDirectionProjectOwnerAction } from "@/app/dashboard/_actions/direction";

type Assignment = Awaited<ReturnType<typeof readDirectionProjectOwnerAction>>;
type Props = { projectId: string };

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
  const profile = useOptionalUserContext()?.profile;
  const admin = profile?.tenant_role === "admin";
  const policy = policyOf(profile);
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
    message={assignment ? `${assignment.projectName} - Responsable actuel - ${assignment.current.label}`
      : assignment === null ? "Impossible de charger le responsable." : "Chargement de l'équipe…"}
    confirmLabel={pending ? "Affectation…" : "Confirmer l'affectation"} confirmDisabled={!next || pending || !!failure}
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
            <option key={member.userId} value={member.userId}>{member.label} - {policy[member.role].name}</option>)}
        </NativeSelect>
        <p role="status" className="text-sm leading-reading">
          {next && current ? <>{next.label} deviendra responsable de cette affaire.
            {current.role && policy[current.role].open === "own" ? ` ${current.label} perdra l'accès à cette affaire.` : null}
          </> : "L'affectation remplace le responsable actuel, sans changer les rôles."}
        </p>
        {next?.role === "engineer" && <p className="text-sm text-muted-foreground">
          Le brief pourra demander une actualisation. L&apos;historique des imports d&apos;un autre utilisateur reste privé.
        </p>}
      </div> :
      <p className="text-sm">Aucun autre responsable disponible.{" "}
        {admin ? <Link className="underline" href="/dashboard/memberships">Gérer les membres</Link>
          : "Contactez un administrateur pour ajouter un collègue."}</p>)}
  </AffaireConfirmDialog>;
}

/** Opened on demand from a row in the register or portfolio. No list of members is read per row. */
export function AffaireAssignmentDialog({ projectId, onClose }: Props & { onClose: () => void }) {
  const state = useAssignment(projectId);
  return <AssignmentDialog projectId={projectId} {...state} onClose={onClose} />;
}

function Permission({ allowed }: { allowed: boolean }) {
  return <td className="py-2 text-center">
    {allowed
      ? <Check aria-hidden="true" className="mx-auto size-4 text-success" strokeWidth={3} />
      : <X aria-hidden="true" className="mx-auto size-4 text-muted-foreground" />}
    <span className="sr-only">{allowed ? "Oui" : "Non"}</span>
  </td>;
}

function AccessTable({ ownerRole }: { ownerRole: Role | null }) {
  const policy = policyOf(useOptionalUserContext()?.profile);
  return <table className="w-full text-xs">
    <caption className="sr-only">Accès à cette affaire par profil</caption>
    <thead className="text-muted-foreground">
      <tr>
        <th scope="col" className="py-2 text-left font-medium">Profil</th>
        <th scope="col" className="font-medium">Ouvrir</th>
        <th scope="col" className="font-medium">Modifier<span className="sr-only"> la fiche</span></th>
        <th scope="col" className="font-medium">Affecter<span className="sr-only"> le chiffrage</span></th>
      </tr>
    </thead>
    <tbody>
      {ROLES.map((role) => {
        const row = policy[role];
        const possibleOwner = !ownerRole || ownerRole === role;
        return <tr key={role} className="border-t border-border">
          <th scope="row" className="max-w-36 wrap-anywhere py-2 text-left font-medium">
            {row.name}
            {possibleOwner && row.open === "own" &&
              <span className="block font-normal text-muted-foreground">Si responsable</span>}
          </th>
          <Permission allowed={inScope(row.open, possibleOwner)} />
          {row.open === "all" && row.edit === "own" && possibleOwner
            ? <td className="text-center text-xs">Si responsable</td>
            : <Permission allowed={inScope(row.edit, possibleOwner)} />}
          <Permission allowed={row.assign} />
        </tr>;
      })}
    </tbody>
  </table>;
}

function AssignmentOptions({ label, self, ownerRole, asValue = false, onAssign, onRetry }: {
  /** The value of a « Chargé d’affaires » term: its label is then said by the term, and read out only. */
  asValue?: boolean;
  label: string;
  self: boolean;
  ownerRole: Role | null;
  onAssign?: () => void;
  onRetry?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const admin = useOptionalUserContext()?.profile?.tenant_role === "admin";
  useEffect(() => {
    // The command palette links directly to the assignment options.
    const show = () => { if (window.location.hash === "#affectation") setOpen(true); };
    show();
    window.addEventListener("hashchange", show);
    return () => window.removeEventListener("hashchange", show);
  }, []);
  const name = label.trim() || "Nom non renseigné";
  const shortName = name.includes("@") && self ? "Vous" : name;
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger id="affectation" render={<Button type="button" size="xs" variant="ghost" />}
      className={cn("-mx-2 max-w-[min(21rem,calc(100vw-4rem))] gap-1 font-normal", asValue ? "ms-0 text-sm" : "text-xs")}>
      <span className={asValue ? "sr-only" : undefined}>Chargé d&apos;affaires :</span>
      <span className="min-w-0 truncate font-medium" title={name}>{shortName}</span>
      <ChevronDown aria-hidden="true" className="size-3" />
      <span className="sr-only">Accès à l&apos;affaire</span>
    </PopoverTrigger>
    <PopoverContent align="start" className="max-h-[80dvh] w-96 max-w-[calc(100vw-1.5rem)] gap-2 overflow-y-auto p-4">
      <PopoverTitle>Qui peut ouvrir cette affaire ?</PopoverTitle>
      {/* Only the account its button shortens: a name is already read there. */}
      {shortName !== name && <p className="wrap-anywhere text-xs text-muted-foreground">{name}</p>}
      <AccessTable ownerRole={ownerRole} />
      {admin && <Link className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
        href="/dashboard/admin/roles">Gérer les rôles et permissions</Link>}
      {!ownerRole && <p className="text-xs text-muted-foreground">
        Les droits personnels dépendent du profil du responsable.
      </p>}
      {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}>Actualiser le responsable</Button>}
      {onAssign && <Button type="button" size="sm" variant="outline" onClick={() => {
        setOpen(false);
        onAssign();
      }}>Affecter le chiffrage</Button>}
    </PopoverContent>
  </Popover>;
}

function ManagerAssignment({ projectId, asValue }: Props & { asValue?: boolean }) {
  const state = useAssignment(projectId);
  const profile = useOptionalUserContext()?.profile;
  const canAssign = allows(profile, "assign");
  const [open, setOpen] = useState(false);
  const label = state.assignment?.current.label ?? (state.assignment === null ? "Indisponible" : "Chargement…");
  return <>
    <AssignmentOptions label={label} asValue={asValue} self={!!profile?.id && state.assignment?.current.userId === profile.id}
      ownerRole={state.assignment?.current.role ?? (profile?.id && state.assignment?.current.userId === profile.id ? profile.tenant_role : null)}
      onAssign={canAssign ? () => setOpen(true) : undefined}
      onRetry={state.assignment === null ? state.reload : undefined} />
    {canAssign && open && <AssignmentDialog projectId={projectId} {...state} onClose={() => setOpen(false)} />}
  </>;
}

export function AffaireAssignment({ projectId, asValue }: Props & { asValue?: boolean }) {
  const profile = useOptionalUserContext()?.profile;
  if (!profile?.tenant_role) return null;
  const manager = policyOf(profile)[profile.tenant_role].open === "all";
  return manager
    ? <ManagerAssignment key={projectId} projectId={projectId} asValue={asValue} />
    : <AssignmentOptions key={projectId} label={profile.full_name} ownerRole={profile.tenant_role} asValue={asValue} self />;
}
