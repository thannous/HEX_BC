import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ItemTemplateReadTools } from "@/components/takeoff/ItemTemplateReadTools";
import { PersonalItemTemplateEditor } from "@/components/takeoff/PersonalItemTemplateEditor";
import { PersonalItemTemplateList } from "@/components/takeoff/PersonalItemTemplateList";
import { buttonVariants } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { UiAgentBridge } from "@/components/webmcp/UiAgentBridge";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readPublishedItemTemplate } from "@/lib/takeoff/item-template-server";
import { listPersonalItemTemplates, readPersonalItemTemplate } from "@/lib/takeoff/personal-item-template-server";

const path = "/dashboard/takeoff/gabarits";
// The browser's agent (TI-741): the page's WebMCP tools with MERGEONE_WEBMCP=1, the UI SDK bridge unless MERGEONE_UI_AGENT=0.
const webMcp = () => process.env.MERGEONE_WEBMCP === "1";
const uiAgent = () => process.env.MERGEONE_UI_AGENT !== "0";

export default async function PersonalItemTemplatesPage({ searchParams }: {
  searchParams: Promise<{ action?: string; gabarit?: string }>;
}) {
  const context = await getAuthenticatedContext();
  if (!await isTakeoffEnabled(context.tenantId, { supabase: context.supabase })) notFound();
  const { action, gabarit } = await searchParams;
  if (gabarit || action === "creer" || action === "dupliquer") {
    const current = gabarit ? await readPersonalItemTemplate(context, gabarit) : null;
    if (gabarit && !current) notFound();
    const published = !gabarit && action === "dupliquer"
      ? await readPublishedItemTemplate(context.supabase, context.tenantId, "plomberie") : null;
    return (
      <div className="max-w-5xl">
        <PageHeader title={current ? current.definition.title : "Nouveau gabarit personnel"}
          breadcrumbs={[{ label: "Mon profil", href: "/dashboard/profile" }, { label: "Gabarits de postes", href: path }]}
          description={published ? `Copie de « ${published.definition.title} », version ${published.version}.` : undefined} />
        {uiAgent() && <UiAgentBridge />}
        <PersonalItemTemplateEditor key={`${context.tenantId}:${context.userId}:${gabarit ?? action}:${current?.revision ?? published?.version ?? 0}`} webMcp={webMcp()}
          tenantId={context.tenantId} userId={context.userId} target={current ? { id: current.id, revision: current.revision } : null}
          initialDefinition={current?.definition ?? (published ? { ...published.definition,
            title: `Copie de ${published.definition.title}`.slice(0, 120) } : {
            contract: 1, title: "", families: [{ id: "postes", title: "Postes", lines: [] }],
          })} />
      </div>
    );
  }
  const [templates, company] = await Promise.all([
    listPersonalItemTemplates(context),
    readPublishedItemTemplate(context.supabase, context.tenantId, "plomberie"),
  ]);
  return (
    <div className="journey-page">
      <PageHeader title="Gabarits de postes" breadcrumbs={[{ label: "Mon profil", href: "/dashboard/profile" }]}
        actions={<Link className={buttonVariants()} href={path + "?action=creer"}>Créer un gabarit</Link>} />
      <ItemTemplateReadTools tenantId={context.tenantId} userId={context.userId} enabled={webMcp()} />
      {uiAgent() && <UiAgentBridge />}
      <PersonalItemTemplateList tenantId={context.tenantId} templates={templates} />
      <RegisterCard title="Gabarit de l'entreprise" fact={`${company.definition.title} - version ${company.version}`}>
        <div className="flex flex-wrap gap-2">
          <Link href={path + "?action=dupliquer"} className={buttonVariants({ variant: "outline", size: "sm" })}>Dupliquer<span className="sr-only"> le gabarit d&apos;entreprise</span></Link>
          {context.isTenantAdmin && <Link href="/dashboard/admin/takeoff/item-template"
            className={buttonVariants({ variant: "outline", size: "sm" })}>Gérer la publication</Link>}
        </div>
      </RegisterCard>
    </div>
  );
}
