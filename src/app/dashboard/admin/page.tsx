import Link from "next/link";
import { redirect } from "next/navigation";
import {
  ArrowDownUpIcon,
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
  tone?: "default" | "danger";
};

function HubCard({ href, icon, title, description, tone = "default" }: HubCardProps) {
  return (
    <Link
      href={href}
      className="flex min-w-0 items-start gap-4 rounded-card border border-border bg-surface p-4 transition-colors duration-150 hover:bg-surface-subtle active:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none"
    >
      <div
        aria-hidden="true"
        className={cn(
          "flex size-9 shrink-0 items-center justify-center rounded-control [&_svg]:size-5",
          tone === "danger" ? "bg-danger-light text-danger" : "bg-secondary text-primary"
        )}
      >
        {icon}
      </div>
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{description}</p>
      </div>
    </Link>
  );
}

function HubSection({
  id,
  title,
  tone = "default",
  children,
}: {
  id: string;
  title: string;
  tone?: "default" | "danger";
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="space-y-4">
      <h2 id={id} className={cn("typo-meta", tone === "danger" && "text-danger")}>
        {title}
      </h2>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))] gap-4">{children}</div>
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
    <div>
      <PageHeader title="Administration" />

      <div className="space-y-8">
        <HubSection id="admin-system-heading" title="Système">
          <HubCard
            href="/dashboard/tenants"
            icon={<MonitorIcon strokeWidth={1.75} />}
            title="Organisation et membres"
            description="Membres, rôles, organisation par défaut"
          />
          <HubCard
            href="/dashboard/admin/roles"
            icon={<ShieldCheckIcon strokeWidth={1.75} />}
            title="Rôles et permissions"
            description="Droits des quatre profils sur les affaires"
          />
          <HubCard
            href="/dashboard/admin/currencies"
            icon={<CoinsIcon strokeWidth={1.75} />}
            title="Taux de change"
            description="Parités des devis multidevises"
          />
          <HubCard
            href="/dashboard/admin/calc-policy"
            icon={<CalculatorIcon strokeWidth={1.75} />}
            title="Calcul des devis"
            description="Coefficients par défaut, taux de TVA autorisés"
          />
          <HubCard
            href="/dashboard/admin/nomenclature"
            icon={<TagsIcon strokeWidth={1.75} />}
            title="Nomenclature"
            description="Références, codes courts, numérotation annuelle"
          />
          <HubCard
            href="/dashboard/admin/catalogue-rights"
            icon={<BookLockIcon strokeWidth={1.75} />}
            title="Droits du catalogue"
            description="Droits des ingénieurs, format des références"
          />
          <HubCard
            href="/dashboard/profile/cgv"
            icon={<FileTextIcon strokeWidth={1.75} />}
            title="Conditions générales de vente"
            description="CGV jointes aux devis"
          />
          <HubCard
            href="/dashboard/admin/client-mail"
            icon={<MailIcon strokeWidth={1.75} />}
            title="E-mail client"
            description="Textes d’envoi d’un préchiffrage ou d’un devis"
          />
          <HubCard
            href="/dashboard/admin/consultation-message"
            icon={<MessageSquareTextIcon strokeWidth={1.75} />}
            title="Message de consultation"
            description="Modèle des demandes de prix aux fournisseurs"
          />
        </HubSection>

        <HubSection id="admin-configuration-heading" title="Configuration">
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
          <HubSection id="admin-modules-heading" title="Modules">
            <HubCard
              href="/dashboard/admin/takeoff/mapping-rules"
              icon={<ArrowDownUpIcon strokeWidth={1.75} />}
              title="Règles de métrés"
              description="Correspondances utilisées pendant l'analyse des plans"
            />
            <HubCard
              href="/dashboard/admin/takeoff/item-template"
              icon={<ListChecksIcon strokeWidth={1.75} />}
              title="Gabarit de postes"
              description="Postes de plomberie proposés aux affaires sans DPGF"
            />
            <HubCard
              href="/dashboard/admin/takeoff/metrics"
              icon={<ChartLineIcon strokeWidth={1.75} />}
              title="Suivi des métrés"
              description="Volumes, coûts et fiabilité"
            />
          </HubSection>
        ) : null}

        <HubSection id="admin-danger-heading" title="Zone sensible" tone="danger">
          <HubCard
            href="/dashboard/admin/procurement-reset"
            tone="danger"
            icon={<Trash2Icon strokeWidth={1.75} />}
            title="Nettoyage des achats"
            description="Supprime les bons de commande et les fournisseurs"
          />
        </HubSection>
      </div>
    </div>
  );
}
