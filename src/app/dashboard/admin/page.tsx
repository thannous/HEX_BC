import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowDownUpIcon,
  ArrowRightIcon,
  BookLockIcon,
  CalculatorIcon,
  ChartLineIcon,
  CoinsIcon,
  FileTextIcon,
  FlagIcon,
  ListChecksIcon,
  MailIcon,
  MessageSquareTextIcon,
  MonitorIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  TagsIcon,
  Trash2Icon,
} from "lucide-react";

import { PageHeader } from "@/components/layout/page-header";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { cn } from "@/lib/utils";

type HubCardProps = {
  href: string;
  icon: React.ReactNode;
  title: string;
  description: string;
  className?: string;
};

function HubCard({ href, icon, title, description, className }: HubCardProps) {
  return (
    <Link
      href={href}
      className={cn(
        "group flex min-w-0 flex-col rounded-card border border-border bg-surface p-card shadow-card transition-[box-shadow,border-color,transform] duration-200 hover:-translate-y-px hover:border-primary/20 hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0",
        className
      )}
    >
      <div
        aria-hidden="true"
        className="flex size-10 items-center justify-center rounded-control bg-secondary text-primary [&_svg]:size-5"
      >
        {icon}
      </div>
      <h3 className="mt-4 font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </Link>
  );
}

function HubSection({
  id,
  title,
  className,
  children,
}: {
  id: string;
  title: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={cn("space-y-4", className)}>
      <h2 id={id} className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </h2>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">{children}</div>
    </section>
  );
}

export default async function AdminHubPage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  const takeoffEnabled = await isTakeoffEnabled(tenantId);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        className="animate-slide-in stagger-1"
        title="Administration"
      />

      <div className="space-y-12">
        <HubSection id="admin-system-heading" title="Système" className="animate-slide-in stagger-2">
          <HubCard
            href="/dashboard/tenants"
            icon={<MonitorIcon strokeWidth={1.75} />}
            title="Organisation et membres"
            description="Ajouter un membre, gérer les rôles et l’organisation par défaut"
          />
          <HubCard
            href="/dashboard/admin/roles"
            icon={<ShieldCheckIcon strokeWidth={1.75} />}
            title="Rôles et permissions"
            description="Nommer les quatre profils et choisir leurs droits sur les affaires"
          />
          <HubCard
            href="/dashboard/admin/currencies"
            icon={<CoinsIcon strokeWidth={1.75} />}
            title="Devises"
            description="Taux de change"
          />
          <HubCard
            href="/dashboard/admin/calc-policy"
            icon={<CalculatorIcon strokeWidth={1.75} />}
            title="Calcul des devis"
            description="Coefficients de vente par défaut et taux de TVA autorisés"
          />
          <HubCard
            href="/dashboard/admin/nomenclature"
            icon={<TagsIcon strokeWidth={1.75} />}
            title="Nomenclature"
            description="Références des devis et des commandes, codes courts et numérotation annuelle"
          />
          <HubCard
            href="/dashboard/admin/catalogue-rights"
            icon={<BookLockIcon strokeWidth={1.75} />}
            title="Droits du catalogue"
            description="Ce que les ingénieurs modifient parmi les fournisseurs et les articles"
          />
          <HubCard
            href="/dashboard/profile/cgv"
            icon={<FileTextIcon strokeWidth={1.75} />}
            title="Conditions générales de vente"
            description="Consulter, prévisualiser et activer les CGV jointes aux devis de l'entreprise"
          />
          <HubCard
            href="/dashboard/admin/client-mail"
            icon={<MailIcon strokeWidth={1.75} />}
            title="Mail client"
            description="Les textes qui accompagnent un préchiffrage ou un devis"
          />
          <HubCard
            href="/dashboard/admin/consultation-message"
            icon={<MessageSquareTextIcon strokeWidth={1.75} />}
            title="Message fournisseur"
            description="Le modèle du message de consultation des membres qui n’ont pas le leur"
          />
        </HubSection>

        <HubSection
          id="admin-configuration-heading"
          title="Configuration"
          className="animate-slide-in stagger-3"
        >
          <HubCard
            href="/dashboard/admin/suggestion-learning"
            icon={<SparklesIcon strokeWidth={1.75} />}
            title="Apprentissage des suggestions"
            description="Corrections retenues et seuils"
          />
          <HubCard
            href="/dashboard/admin/anomaly-history"
            icon={<ShieldAlertIcon strokeWidth={1.75} />}
            title="Historique des anomalies"
            description="Devis concernés et résolution"
          />
          <HubCard
            href="/dashboard/admin/rules"
            icon={<SlidersHorizontalIcon strokeWidth={1.75} />}
            title="Règles de contrôle"
            description="Garde-fous de marge, de remise et seuils d'approbation"
          />
          <HubCard
            href="/dashboard/admin/flags"
            icon={<FlagIcon strokeWidth={1.75} />}
            title="Fonctionnalités"
            description="Modules actifs et réglages"
          />
        </HubSection>

        {takeoffEnabled ? (
          <HubSection id="admin-modules-heading" title="Modules" className="animate-slide-in stagger-4">
            <HubCard
              href="/dashboard/admin/takeoff/mapping-rules"
              className="lg:col-span-2"
              icon={<ArrowDownUpIcon strokeWidth={1.75} />}
              title="Règles de métrés"
              description="Correspondances utilisées pendant l'analyse des plans"
            />
            <HubCard
              href="/dashboard/admin/takeoff/item-template"
              className="lg:col-span-2"
              icon={<ListChecksIcon strokeWidth={1.75} />}
              title="Gabarit de postes"
              description="Postes de plomberie proposés aux affaires sans DPGF"
            />
            <HubCard
              href="/dashboard/admin/takeoff/metrics"
              className="lg:col-span-2"
              icon={<ChartLineIcon strokeWidth={1.75} />}
              title="Suivi des métrés"
              description="Analyse des volumes, des coûts et des performances"
            />
          </HubSection>
        ) : null}

        <section aria-labelledby="admin-danger-heading" className="space-y-4 animate-slide-in stagger-5">
          <h2
            id="admin-danger-heading"
            className="text-xs font-semibold uppercase tracking-wider text-danger"
          >
            Zone sensible
          </h2>
          <Link
            href="/dashboard/admin/procurement-reset"
            className="group flex flex-col gap-4 rounded-card border border-danger-border bg-danger-subtle p-card transition-shadow hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-danger sm:flex-row sm:items-center sm:gap-4"
          >
            <div
              aria-hidden="true"
              className="flex size-10 shrink-0 items-center justify-center rounded-control bg-danger-light text-danger"
            >
              <Trash2Icon strokeWidth={1.75} className="size-5" />
            </div>
            <div className="min-w-0 flex-1">
              <h3 className="font-semibold text-foreground">Nettoyage des achats</h3>
              <p className="mt-1 text-sm text-foreground-secondary">
                Suppression contrôlée des fournisseurs et des bons de commande
              </p>
            </div>
            <span className="inline-flex items-center gap-1 text-sm font-semibold text-danger">
              Ouvrir
              <ArrowRightIcon
                aria-hidden="true"
                className="size-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none"
              />
            </span>
          </Link>
        </section>
      </div>
    </div>
  );
}
