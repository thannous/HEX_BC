"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCwIcon, UserMinusIcon, UserPlusIcon } from "lucide-react";

import { useUserContext } from "@/lib/auth/user-context";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageSection } from "@/components/layout/page-section";
import {
  fetchMembershipApi,
  formatMembershipDate,
  MemberIdentity,
  TenantRoleSelect,
  type TenantRole,
} from "@/components/memberships/membership-shared";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NotFilled } from "@/components/ui/not-filled";
import { registerColumnTells } from "@/components/ui/register-columns";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { membershipCandidateEmailSchema } from "@/lib/memberships/schemas";
import { useToast } from "@/components/feedback/toast-provider";

type MembershipRecord = {
  id: string;
  user_id: string;
  role: TenantRole;
  is_default: boolean;
  created_at: string;
  updated_at: string;
  user_full_name: string;
  user_work_email: string | null;
  user_job_title: string | null;
};

type CandidateRecord = {
  id: string;
  email: string;
};

type MembershipsResponse = {
  tenant: {
    id: string;
    name: string;
    slug: string;
    is_active: boolean;
  };
  current_user_id: string;
  memberships: MembershipRecord[];
};

const PAGE_TITLE = "Organisation et membres";
const SEARCH_DEBOUNCE_MS = 250;
const ERROR_TOAST_MS = 8000;

export function MembershipsManager() {
  const { profile, tenantId } = useUserContext();
  const confirm = useConfirm();
  const toast = useToast();

  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [updatingMembershipId, setUpdatingMembershipId] = useState<string | null>(null);
  const [deletingMembershipId, setDeletingMembershipId] = useState<string | null>(null);

  const [tenantName, setTenantName] = useState("");
  const [memberships, setMemberships] = useState<MembershipRecord[]>([]);
  const [isSettingDefault, setIsSettingDefault] = useState(false);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [lookup, setLookup] = useState<{ email: string; member?: CandidateRecord; failed?: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [selectedRole, setSelectedRole] = useState<TenantRole>("engineer");

  const [error, setError] = useState<string | null>(null);
  const latestRequestRef = useRef(0);

  const canManageMemberships = profile?.tenant_role === "admin";

  const ownMembership = memberships.find((membership) => membership.user_id === currentUserId);
  const email = search.trim().toLowerCase();
  const exactEmail = membershipCandidateEmailSchema.safeParse(email).success;
  const result = lookup?.email === email ? lookup : undefined;

  useEffect(() => {
    if (!canManageMemberships || !tenantId || !exactEmail) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void fetchMembershipApi<{ candidates: CandidateRecord[] }>(`/api/memberships?search=${encodeURIComponent(email)}`)
        .then(({ candidates }) => {
          if (active) setLookup({ email, member: candidates.find((candidate) => candidate.email.toLowerCase() === email) });
        })
        .catch(() => { if (active) setLookup({ email, failed: true }); });
    }, SEARCH_DEBOUNCE_MS);
    return () => { active = false; window.clearTimeout(timer); };
  }, [canManageMemberships, tenantId, email, exactEmail, attempt]);

  const loadMemberships = useCallback(
    async () => {
      if (!canManageMemberships || !tenantId) {
        setIsLoading(false);
        return;
      }

      const requestId = latestRequestRef.current + 1;
      latestRequestRef.current = requestId;
      setIsRefreshing(true);
      setError(null);

      try {
        const data = await fetchMembershipApi<MembershipsResponse>("/api/tenants/memberships");
        if (requestId !== latestRequestRef.current) return;

        if (data.tenant.id !== tenantId) {
          setMemberships([]);
          setCurrentUserId(null);
          setTenantName("");
          setLookup(undefined);
          throw new Error("L’organisation active a changé. Rechargez la page.");
        }
        setTenantName(data.tenant.name);
        setMemberships(data.memberships);
        setCurrentUserId(data.current_user_id);
      } catch (loadError) {
        if (requestId !== latestRequestRef.current) return;
        setError(userErrorMessage(loadError, "Impossible de charger les membres de l’organisation."));
      } finally {
        if (requestId === latestRequestRef.current) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    },
    [canManageMemberships, tenantId]
  );

  useEffect(() => {
    void loadMemberships();
  }, [loadMemberships]);

  async function handleSetDefault() {
    if (!ownMembership) return;
    setIsSettingDefault(true);
    try {
      await fetchMembershipApi("/api/tenants/memberships", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set-default", membership_id: ownMembership.id }),
      });
      toast.success({ title: "Organisation par défaut mise à jour." });
      await loadMemberships();
    } catch {
      toast.error({ title: "Impossible de définir cette organisation par défaut." });
    } finally {
      setIsSettingDefault(false);
    }
  }

  async function handleAddMembership(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (!tenantId || !result?.member || isSubmitting) return;

    setIsSubmitting(true);

    try {
      await fetchMembershipApi("/api/memberships", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          expected_tenant_id: tenantId,
          user_id: result.member.id,
          role: selectedRole,
        }),
      });

      setLookup(undefined);
      setSearch("");
      setSelectedRole("engineer");
      toast.success({ title: "Membre ajouté." });
      await loadMemberships();
    } catch (submitError) {
      toast.error({
        title: "Impossible d’ajouter le membre",
        description: userErrorMessage(submitError, "Réessayez dans un instant."),
        durationMs: ERROR_TOAST_MS,
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleChangeRole(membership: MembershipRecord, role: TenantRole) {
    if (!tenantId || membership.role === role) return;

    setUpdatingMembershipId(membership.id);

    try {
      await fetchMembershipApi(`/api/memberships/${membership.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ role, expected_tenant_id: tenantId }),
      });

      toast.success({ title: "Rôle mis à jour." });
      await loadMemberships();
    } catch (updateError) {
      toast.error({
        title: "Impossible de modifier le rôle",
        description: userErrorMessage(updateError, "Réessayez dans un instant."),
        durationMs: ERROR_TOAST_MS,
      });
    } finally {
      setUpdatingMembershipId(null);
    }
  }

  async function handleDeleteMembership(membership: MembershipRecord) {
    const confirmed = await confirm({
      title: `Retirer ${membership.user_full_name} de l’organisation ?`,
      description:
        "Cette personne n’aura plus accès aux affaires ni aux devis de l’organisation. Vous pourrez l’ajouter de nouveau plus tard.",
      confirmLabel: "Retirer",
      tone: "danger",
    });
    if (!confirmed) return;

    setDeletingMembershipId(membership.id);

    try {
      await fetchMembershipApi(`/api/memberships/${membership.id}`, {
        method: "DELETE",
      });

      toast.success({ title: "Membre retiré de l’organisation." });
      await loadMemberships();
    } catch (deleteError) {
      toast.error({
        title: "Impossible de retirer le membre",
        description: userErrorMessage(deleteError, "Réessayez dans un instant."),
        durationMs: ERROR_TOAST_MS,
      });
    } finally {
      setDeletingMembershipId(null);
    }
  }

  if (!tenantId) {
    return (
      <div>
        <PageHeader title={PAGE_TITLE} />
        <Alert variant="info">Aucune organisation active détectée.</Alert>
      </div>
    );
  }

  if (!canManageMemberships) {
    return (
      <div>
        <PageHeader title={PAGE_TITLE} />
        <Alert variant="info">
          Vous n’avez pas les droits administrateur pour gérer les membres.
        </Alert>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div>
        <PageHeader title={PAGE_TITLE} />
        <LoadingState label="Chargement des membres…" className="min-h-[300px]" />
      </div>
    );
  }

  const showsJobTitle = registerColumnTells(memberships.map((membership) => membership.user_job_title));
  const searchHint = !exactEmail ? "Le compte doit déjà exister."
    : !result ? "Recherche du compte…" : result.failed ? "Recherche indisponible."
      : result.member ? "Compte trouvé." : "Aucun compte disponible à cette adresse.";

  return (
    <div>
      <PageHeader
        title={PAGE_TITLE}
        description={tenantName}
        actions={<>
          <Link className={buttonVariants({ variant: "outline" })} href="/dashboard/admin/roles">
            Rôles et permissions
          </Link>
          {ownMembership && !ownMembership.is_default &&
            <Button variant="outline" loading={isSettingDefault} onClick={() => void handleSetDefault()}>
              Définir par défaut
            </Button>}
          <IconButton
            label="Actualiser"
            icon={<RefreshCwIcon aria-hidden="true" />}
            variant="outline"
            size="icon"
            loading={isRefreshing}
            onClick={() => void loadMemberships()}
          />
        </>}
      />

      {error ? (
        <Alert variant="danger" className="mb-6">
          {error}
        </Alert>
      ) : null}

      <PageSection title="Ajouter à l’organisation" className="mb-6">
        <form className="grid items-end gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_12rem_auto]" onSubmit={handleAddMembership}>
          <div className="flex min-w-0 flex-col gap-2">
            <FieldLabel htmlFor="membership-search">E-mail de connexion</FieldLabel>
            <Input
              id="membership-search"
              type="email"
              autoComplete="off"
              placeholder="prenom.nom@entreprise.fr"
              aria-describedby="membership-search-hint"
              value={search}
              disabled={isSubmitting}
              onChange={(event) => {
                if (event.target.value.trim().toLowerCase() !== email) setLookup(undefined);
                setSearch(event.target.value);
              }}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <FieldLabel htmlFor="membership-role">Rôle</FieldLabel>
            <TenantRoleSelect
              id="membership-role"
              value={selectedRole}
              disabled={isSubmitting}
              onValueChange={setSelectedRole}
            />
          </div>

          <Button
            type="submit"
            size="lg"
            leftIcon={<UserPlusIcon aria-hidden="true" />}
            loading={isSubmitting}
            disabled={!result?.member}
          >
            Ajouter le membre
          </Button>

          <p
            id="membership-search-hint"
            className="text-xs text-muted-foreground sm:col-span-3"
            aria-live="polite"
          >
            {searchHint}
            {result?.failed && <Button variant="ghost" size="sm" type="button"
              onClick={() => { setLookup(undefined); setAttempt((n) => n + 1); }}>Réessayer</Button>}
          </p>
        </form>
      </PageSection>

      <PageSection title="Membres existants" flush
        actions={<span className="typo-meta">{memberships.length} {memberships.length === 1 ? "membre" : "membres"}</span>}>
        <div
          role="region"
          aria-label="Liste des membres de l’organisation"
          tabIndex={0}
          className="relative overflow-x-auto focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        >
          <table className="data-table min-w-[37rem]">
            <thead>
              <tr>
                <th scope="col">Membre</th>
                {showsJobTitle ? <th scope="col">Fonction</th> : null}
                <th scope="col">Rôle</th>
                <th scope="col">Depuis</th>
                <th scope="col">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {memberships.length === 0 ? (
                <EmptyTableRow colSpan={showsJobTitle ? 5 : 4} title="Aucun membre" />
              ) : (
                memberships.map((membership) => {
                  const isSelf = membership.user_id === currentUserId;
                  const isUpdating = updatingMembershipId === membership.id;

                  return (
                    <tr key={membership.id}>
                      <td>
                        <MemberIdentity
                          fullName={membership.user_full_name}
                          email={membership.user_work_email}
                          isSelf={isSelf}
                          isDefault={membership.is_default}
                        />
                      </td>
                      {showsJobTitle ? <td>{membership.user_job_title || <NotFilled />}</td> : null}
                      <td>
                        <TenantRoleSelect
                          size="sm"
                          wrapperClassName="w-40"
                          aria-label={`Rôle de ${membership.user_full_name}`}
                          value={membership.role}
                          disabled={isUpdating}
                          aria-busy={isUpdating || undefined}
                          onValueChange={(role) => void handleChangeRole(membership, role)}
                        />
                      </td>
                      <td className="whitespace-nowrap text-sm text-muted-foreground">
                        {formatMembershipDate(membership.created_at)}
                      </td>
                      <td className="text-right">
                        <RowActionsMenu
                          name={membership.user_full_name}
                          disabled={deletingMembershipId === membership.id}
                          actions={[!isSelf && {
                            label: "Retirer de l’organisation",
                            icon: <UserMinusIcon />,
                            destructive: true,
                            onSelect: () => void handleDeleteMembership(membership),
                          }]}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </PageSection>
    </div>
  );
}
