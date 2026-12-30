"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { SaveIcon, UsersIcon } from "lucide-react";

import { useUserContext } from "@/lib/auth/user-context";
import { AiAccessCard } from "@/components/ai/AiAccessCard";
import {GoogleDriveConnectionCard} from "@/components/affaires/GoogleDriveConnectionCard";
import { DecisionsCapabilityCard } from "@/components/ai/DecisionsCapabilityCard";
import { ConsultationTemplateSettings } from "@/components/material-requests/ConsultationTemplateSettings";
import { Disclosure } from "@/components/ui/disclosure";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageSection } from "@/components/layout/page-section";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { loadActionClient, SESSION_CHANGED } from "@/lib/supabase/action-client";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { ProfileExport } from "./ProfileExport";

// Below the first screen and read when it mounts: its editor stays out of the profile's first JavaScript.
const ClientMailTemplateSettings = dynamic(
  () => import("@/components/estimates/client-mail/ClientMailTemplateSettings").then((module) => ({ default: module.ClientMailTemplateSettings })),
  { ssr: false, loading: () => null },
);

type Profile = {
  id: string;
  full_name: string;
  phone: string | null;
  job_title: string | null;
  work_email: string | null;
  role: "buyer" | "site_manager" | "admin";
};

const ROLE_LABELS: Record<Profile["role"], string> = {
  buyer: "Acheteur",
  site_manager: "Chef de chantier",
  admin: "Administrateur",
};

const PAGE_TITLE = "Mon profil";

export default function ProfilePageClient({ takeoffEnabled = false, claudeKey = false, children }: {
  /** The company has the takeoff: the header leads to the member's own item templates. */
  takeoffEnabled?: boolean;
  /** The company reads with Claude, or the member still has a Claude key here: « Accès IA » shows it. */
  claudeKey?: boolean;
  children?: ReactNode;
}) {
  const {
    userEmail,
    profile: contextProfile,
    setProfile: setContextProfile,
  } = useUserContext();

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const [authEmail, setAuthEmail] = useState<string>(userEmail);
  const [profile, setProfile] = useState<Profile | null>(contextProfile);
  const [initialized, setInitialized] = useState(false);

  const [fullName, setFullName] = useState("");
  const [phone, setPhone] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [workEmail, setWorkEmail] = useState("");
  const canManageMemberships = contextProfile?.tenant_role === "admin";

  useEffect(() => {
    if (initialized) return;

    queueMicrotask(() => {
      setIsLoading(true);
      setError(null);

      if (!contextProfile) {
        setError("Profil introuvable.");
        setIsLoading(false);
        return;
      }

      setProfile(contextProfile);
      setAuthEmail(userEmail);
      setFullName(contextProfile.full_name);
      setPhone(contextProfile.phone ?? "");
      setJobTitle(contextProfile.job_title ?? "");
      setWorkEmail(contextProfile.work_email ?? userEmail ?? "");
      setIsLoading(false);
      setInitialized(true);
    });
  }, [contextProfile, initialized, userEmail]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!profile) return;

    setIsSaving(true);
    setError(null);
    setSuccess(false);

    try {
      const supabase = await loadActionClient(profile.id);
      if (!supabase) {
        setError(SESSION_CHANGED);
        return;
      }
      const { data, error: updateError } = await supabase
        .from("profiles")
        .update({
          full_name: fullName.trim(),
          phone: phone.trim() || null,
          job_title: jobTitle.trim() || null,
          work_email: workEmail.trim() || null,
        })
        .eq("id", profile.id)
        .select("id")
        .maybeSingle();

      if (updateError) {
        setError(userErrorMessage(updateError, "Le profil n'a pas pu être enregistré. Réessayez."));
        return;
      }
      if (data?.id !== profile.id) {
        setError("Le profil n'a pas été modifié. Rechargez la page avant de réessayer.");
        return;
      }
    } catch {
      setError("Impossible de confirmer l'enregistrement. Rechargez la page pour vérifier votre profil.");
      return;
    } finally {
      setIsSaving(false);
    }

    setSuccess(true);
    setProfile((prev) =>
      prev
        ? {
            ...prev,
            full_name: fullName.trim(),
            phone: phone.trim() || null,
            job_title: jobTitle.trim() || null,
            work_email: workEmail.trim() || null,
          }
        : null,
    );
    setContextProfile((prev) =>
      prev
        ? {
            ...prev,
            full_name: fullName.trim(),
            phone: phone.trim() || null,
            job_title: jobTitle.trim() || null,
            work_email: workEmail.trim() || null,
          }
        : null,
    );

    setTimeout(() => setSuccess(false), 3000);
  }

  if (isLoading) {
    return (
      <div className="min-h-svh">
        <PageHeader title={PAGE_TITLE} />
        <LoadingState label="Chargement du profil…" className="min-h-[300px]" />
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title={PAGE_TITLE}
        actions={
          takeoffEnabled || canManageMemberships ? (
            <>
              {takeoffEnabled ? (
                <Link className={buttonVariants({ variant: "outline" })} href="/dashboard/takeoff/gabarits">
                  Mes gabarits de postes
                </Link>
              ) : null}
              {canManageMemberships ? (
                <Link className={buttonVariants({ variant: "outline" })} href="/dashboard/memberships">
                  <UsersIcon aria-hidden="true" />
                  Gérer les membres
                </Link>
              ) : null}
            </>
          ) : null
        }
      />

      {contextProfile?.tenant_id && contextProfile.tenant_role ? (
        <ProfileExport
          key={`${contextProfile.id}:${contextProfile.tenant_id}:${contextProfile.tenant_role}:${takeoffEnabled}`}
          userId={contextProfile.id}
          tenantId={contextProfile.tenant_id}
          role={contextProfile.tenant_role}
          takeoffEnabled={takeoffEnabled}
        />
      ) : null}
      <div className="@container">
      <div className="grid items-start gap-4 @3xl:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <PageSection
            title="Informations professionnelles"
            actions={
              <InfoPopover
                label="À quoi servent mes informations ?"
                title="Votre profil sur les documents"
              >
                <p>
                  Votre nom, votre fonction et vos coordonnées apparaissent sur
                  les devis et les bons de commande que vous émettez.
                </p>
                <p>
                  L&apos;e-mail de connexion et votre rôle sont gérés par votre
                  organisation.
                </p>
              </InfoPopover>
            }
          >
            <form onSubmit={onSubmit}>
              <dl className="mb-4 flex flex-wrap items-start justify-between gap-x-6 gap-y-4 border-b border-border-subtle pb-6">
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">
                    E-mail de connexion
                  </dt>
                  <dd className="mt-1 break-all text-sm font-medium text-foreground">
                    {authEmail || "-"}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-xs text-muted-foreground">Rôle système</dt>
                  <dd className="mt-1">
                    {profile ? (
                      <Badge variant="info" size="sm">
                        {ROLE_LABELS[profile.role]}
                      </Badge>
                    ) : (
                      "-"
                    )}
                  </dd>
                </div>
              </dl>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
                  <FieldLabel htmlFor="profile-name">
                    Nom complet
                    <span aria-hidden="true" className="text-danger">
                      *
                    </span>
                  </FieldLabel>
                  <Input
                    id="profile-name"
                    name="name"
                    autoComplete="name"
                    placeholder="Prénom Nom"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="profile-job">Fonction</FieldLabel>
                  <Input
                    id="profile-job"
                    name="job-title"
                    autoComplete="organization-title"
                    placeholder="Chargé d'affaires"
                    value={jobTitle}
                    onChange={(e) => setJobTitle(e.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="profile-phone">Téléphone</FieldLabel>
                  <Input
                    id="profile-phone"
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    placeholder="06 00 00 00 00"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2 sm:col-span-2">
                  <FieldLabel htmlFor="profile-work-email">
                    E-mail professionnel
                  </FieldLabel>
                  <Input
                    id="profile-work-email"
                    name="work-email"
                    type="email"
                    autoComplete="email"
                    placeholder="prenom.nom@entreprise.fr"
                    value={workEmail}
                    onChange={(e) => setWorkEmail(e.target.value)}
                  />
                </div>
              </div>

              <Disclosure
                label={<span id="profile-preview-title">Aperçu sur les bons de commande</span>}
                className="mt-4 border-t border-border-subtle pt-2"
              >
                <section
                  aria-labelledby="profile-preview-title"
                  className="min-w-0 text-sm"
                >
                  <p className="break-words text-base font-semibold text-foreground">
                    {fullName || "Votre nom"}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {jobTitle || "Votre fonction"}
                  </p>
                  {phone ? (
                    <p className="mt-2 text-muted-foreground">{phone}</p>
                  ) : null}
                  {workEmail ? (
                    <p className="break-all text-muted-foreground">{workEmail}</p>
                  ) : null}
                </section>
              </Disclosure>

              {error ? (
                <Alert variant="danger" className="mt-4">
                  {error}
                </Alert>
              ) : null}

              {success ? (
                <Alert variant="success" className="mt-4">
                  Profil mis à jour.
                </Alert>
              ) : null}

              <div className="mt-4 flex justify-end">
                <Button
                  type="submit"
                  className="w-full sm:w-auto"
                  loading={isSaving}
                  leftIcon={<SaveIcon aria-hidden="true" />}
                >
                  Enregistrer
                </Button>
              </div>
            </form>
          </PageSection>
          <PageSection title="Entreprise">
            <ul className="divide-y divide-border-subtle">
              {canManageMemberships && (
                <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pb-4">
                  <span className="text-sm font-medium">Logo et coordonnées</span>
                  <Link className={buttonVariants({ variant: "outline", size: "sm" })} href="/dashboard/orders/templates?identite=1#identite" aria-label="Modifier l'identité et le logo">
                    Modifier
                  </Link>
                </li>
              )}
              <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 not-first:pt-4">
                <span className="text-sm font-medium">Conditions générales de vente</span>
                <Link className={buttonVariants({ variant: "outline", size: "sm" })} href="/dashboard/profile/cgv" aria-label={canManageMemberships ? "Gérer les CGV" : "Consulter les CGV"}>
                  {canManageMemberships ? "Gérer" : "Consulter"}
                </Link>
              </li>
            </ul>
          </PageSection>
          <GoogleDriveConnectionCard key={`${contextProfile?.id}:${contextProfile?.tenant_id}`} />
        </div>
        <div className="grid min-w-0 gap-4">
          <AiAccessCard claudeKey={claudeKey} />
          <DecisionsCapabilityCard />
        </div>
      </div>
      </div>
      <div className="mt-4">{children}</div>
      <div className="mt-4">
        <ClientMailTemplateSettings key={`${contextProfile?.id}:${contextProfile?.tenant_id}`} />
      </div>
      <div className="mt-4">
        <ConsultationTemplateSettings />
      </div>
    </div>
  );
}
