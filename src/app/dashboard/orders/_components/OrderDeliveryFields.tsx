import Link from "next/link";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Disclosure } from "@/components/ui/disclosure";
import type { DeliverySiteCreateResult } from "@/components/DeliverySiteCreateModal";
import type { AffaireSiteContact } from "@/lib/affaires/site-contacts";
import { affaireHref } from "@/lib/purchase-orders/order-lines";
import { emptyDelivery, pickupDelivery, type ManualDelivery } from "@/lib/purchase-orders/delivery";
import type { readOrderProjects } from "./order-pickers";

type Project = Awaited<ReturnType<typeof readOrderProjects>>[number];

const label = "block text-xs font-semibold uppercase tracking-wide text-muted-foreground";
const field = "mt-1 text-sm";
const action = "h-auto px-0 py-1 text-xs whitespace-normal";

export function siteDelivery(site: DeliverySiteCreateResult): ManualDelivery {
  return {
    address: [site.address, [site.postal_code, site.city].filter(Boolean).join(" ")].filter(Boolean).join("\n") || site.name,
    contactName: site.contact_name ?? "", contactPhone: site.contact_phone ?? "",
  };
}

function contactFields(contact?: AffaireSiteContact) {
  return { contactName: contact?.name ?? "", contactPhone: contact?.phone ?? "" };
}

function projectDelivery(project?: Project): ManualDelivery {
  return project ? { address: project.address, ...contactFields(project.contacts[0]) } : emptyDelivery;
}

type Assignment = {
  value: string;
  projects: Project[];
  canEditProject: boolean;
  change: (value: string) => void;
};

function ProjectDeliveryActions({ project, value, change, canEdit }: {
  project: Project;
  value: ManualDelivery;
  change: (next: ManualDelivery) => void;
  canEdit: boolean;
}) {
  const address = project.address.trim();
  const contacts = project.contacts.filter(c => c.name.trim());
  // Prefer the selected person, and don't offer to replace a manually supplied phone with a blank.
  const contact = contacts.find(c => c.name === value.contactName && c.phone === value.contactPhone)
    ?? contacts.find(c => c.name === value.contactName) ?? contacts[0];
  const restoreAddress = address && address !== value.address;
  const restoreContact = contact && (contact.name !== value.contactName || (contact.phone && contact.phone !== value.contactPhone));
  const missing = !address && !contact ? "Aucune adresse ni aucun contact sur la fiche chantier."
    : !contact ? "Aucun contact sur la fiche chantier." : !address ? "Adresse du chantier non renseignée." : null;

  return (
    <div className="space-y-1 text-xs">
      {missing && <p className="text-muted-foreground">{missing}</p>}
      <div className="flex flex-wrap items-center gap-x-4">
        {restoreAddress && (
          <Button type="button" variant="link" size="sm" className={action} onClick={() => change({ ...value, address })}>
            Reprendre l’adresse du chantier
          </Button>
        )}
        {restoreContact && (
          <Button type="button" variant="link" size="sm" className={action} onClick={() => change({ ...value, ...contactFields(contact) })}>
            Reprendre le contact du chantier
          </Button>
        )}
        {canEdit && (
          <Link className="py-1 font-semibold text-primary hover:underline" prefetch={false}
            href={`${affaireHref(project.id)}?view=overview#details-site-address`} target="_blank" rel="noopener noreferrer">
            {missing ? "Compléter la fiche chantier" : "Modifier la fiche chantier"} <span aria-hidden="true">↗</span>
          </Link>
        )}
      </div>
    </div>
  );
}

export function OrderDeliveryFields({ value, change, assignment, sites, addSite }: {
  value: ManualDelivery;
  change: (next: ManualDelivery) => void;
  assignment?: Assignment;
  sites: DeliverySiteCreateResult[];
  addSite?: () => void;
}) {
  const project = assignment?.projects.find(p => p.id === assignment.value);
  const contacts = project?.contacts ?? [];
  return (
    <div className="space-y-4">
      {assignment && <div>
        <label className={label} htmlFor="order-assignment">Rattachement</label>
        <NativeSelect id="order-assignment" className={field} required value={assignment.value}
          onChange={event => {
            const id = event.target.value;
            assignment.change(id);
            change(projectDelivery(assignment.projects.find(p => p.id === id)));
          }}>
          <option value="">Choisir une affaire ou les frais généraux</option>
          <option value="overhead">Frais généraux</option>
          <optgroup label="Affaires">
            {assignment.projects.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </optgroup>
        </NativeSelect>
        <p className="mt-1 text-xs text-muted-foreground">Le rattachement sera définitif à la création du bon.</p>
      </div>}
      {(!assignment || assignment.value) && <>
        <div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <label htmlFor="order-address" className={label}>Adresse de livraison</label>
            <Button type="button" variant="link" size="sm" className={action} onClick={() => change(pickupDelivery)}>Retrait comptoir</Button>
          </div>
          <Textarea id="order-address" className="mt-1 min-h-16 px-2 py-2 text-sm" rows={2} maxLength={1000} required
            placeholder="Adresse ou lieu de retrait" value={value.address}
            onChange={e => change({ ...value, address: e.target.value })} />
        </div>
        {contacts.length > 1 && <NativeSelect aria-label="Contacts du chantier" className={field} value=""
          onChange={e => { if (e.target.value) change({ ...value, ...contactFields(contacts[Number(e.target.value)]) }); }}>
          <option value="">Choisir un contact du chantier</option>
          {contacts.map((c,i) => <option key={i} value={i}>{[c.name, c.role, c.phone].filter(Boolean).join(" · ")}</option>)}
        </NativeSelect>}
        <div className="grid grid-cols-2 gap-2">
          <div><label className={label} htmlFor="order-contact">Contact</label>
            <Input id="order-contact" className={field} maxLength={120} value={value.contactName}
              onChange={e => change({ ...value, contactName: e.target.value })} /></div>
          <div><label className={label} htmlFor="order-phone">Téléphone</label>
            <Input id="order-phone" className={field} type="tel" maxLength={40} value={value.contactPhone}
              onChange={e => change({ ...value, contactPhone: e.target.value })} /></div>
        </div>
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">Les modifications ici ne valent que pour ce bon.</p>
          {project && assignment && <ProjectDeliveryActions project={project} value={value} change={change}
            canEdit={assignment.canEditProject} />}
        </div>
        {(sites.length > 0 || addSite) && <Disclosure label="Utiliser un autre chantier">
          {sites.length > 0 && <NativeSelect className={field} aria-label="Chantier de livraison" value=""
            onChange={e => {
              const site = sites.find(s => s.id === e.target.value);
              if (site) change(siteDelivery(site));
            }}>
            <option value="">Copier les coordonnées d’un chantier</option>
            {sites.map(s => <option key={s.id} value={s.id}>{[s.project_code,s.name].filter(Boolean).join(" · ")}</option>)}
          </NativeSelect>}
          {addSite && <Button type="button" variant="link" size="sm" className={action + " mt-2"} onClick={addSite}>+ Ajouter un chantier</Button>}
        </Disclosure>}
      </>}
    </div>
  );
}
