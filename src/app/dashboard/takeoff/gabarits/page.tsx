import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ItemTemplateReadTools } from "@/components/takeoff/ItemTemplateReadTools";
import { PersonalItemTemplateEditor } from "@/components/takeoff/PersonalItemTemplateEditor";
import { buttonVariants } from "@/components/ui/button";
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
      <div className="mx-auto max-w-5xl">
        <PageHeader title={current ? current.definition.title : "Nouveau gabarit personnel"}
          back={{ href: path, label: "Retour aux gabarits" }}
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
    <div className="mx-auto max-w-4xl space-y-8">
      <PageHeader title="Gabarits de postes" back={{ href: "/dashboard/profile", label: "Retour au profil" }} />
      <ItemTemplateReadTools tenantId={context.tenantId} userId={context.userId} enabled={webMcp()} />
      {uiAgent() && <UiAgentBridge />}
      <section aria-labelledby="mes-gabarits" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h2 id="mes-gabarits" className="text-lg font-semibold">Mes gabarits personnels</h2>
          <Link className={buttonVariants()} href={path + "?action=creer"}>Créer un gabarit</Link>
        </div>
        {templates.length ? (
          <ul className="divide-y rounded-control border">
            {templates.map(template => (
              <li key={template.id}>
                <Link href={path + "?gabarit=" + template.id}
                  className="flex items-center justify-between gap-4 rounded-control px-4 py-4 hover:bg-muted focus-visible:outline-ring">
                  <span className="min-w-0 break-words font-medium">{template.title}</span>
                  <span aria-hidden="true" className="shrink-0 text-sm text-muted-foreground">Version {template.revision}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : <p className="rounded-control border p-4 text-sm text-muted-foreground">Vous n’avez pas encore de gabarit personnel.</p>}
      </section>
      <section aria-labelledby="gabarit-entreprise" className="space-y-4">
        <h2 id="gabarit-entreprise" className="text-lg font-semibold">Gabarit de l’entreprise</h2>
        <div className="space-y-4 rounded-control border p-4">
          <p className="font-medium">{company.definition.title} <span className="text-sm font-normal text-muted-foreground">· Version {company.version}</span></p>
          <div className="flex flex-wrap gap-2">
            <Link href={path + "?action=dupliquer"} className={buttonVariants({ variant: "outline" })}>Dupliquer le gabarit d’entreprise</Link>
            {context.isTenantAdmin && <Link href="/dashboard/admin/takeoff/item-template"
              className={buttonVariants({ variant: "ghost" })}>Gérer la publication</Link>}
          </div>
        </div>
      </section>
    </div>
  );
}
