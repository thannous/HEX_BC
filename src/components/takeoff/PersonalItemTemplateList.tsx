"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deletePersonalTemplatesAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PERSONAL_ITEM_TEMPLATE_DELETE_MAX } from "@/lib/takeoff/item-template";

const path = "/dashboard/takeoff/gabarits";

export type PersonalItemTemplateSummary = { id: string; revision: number; title: string };

const quoted = (title: string) => `« ${title} »`;

function deletionQuestion(count: number, all: boolean) {
  if (all && count > 1) return `Supprimer tous vos gabarits personnels (${count}) ?`;
  return count > 1 ? `Supprimer ${count} gabarits personnels ?` : "Supprimer 1 gabarit personnel ?";
}

const deletedCount = (count: number, suffix = "") => count === 0 ? `Aucun gabarit supprimé${suffix}.`
  : count > 1 ? `${count} gabarits supprimés${suffix}.` : `1 gabarit supprimé${suffix}.`;

function keptReport(staleTitles: readonly string[]) {
  if (!staleTitles.length) return [];
  return [staleTitles.length > 1
    ? `${staleTitles.map(quoted).join(", ")} ont été modifiés entre-temps : ils n’ont pas été supprimés.`
    : `${quoted(staleTitles[0]!)} a été modifié entre-temps : il n’a pas été supprimé.`];
}

/** The member's own templates: open one to edit it, or select several (or all) and delete them at once. */
export function PersonalItemTemplateList({ tenantId, templates }: {
  tenantId: string;
  templates: readonly PersonalItemTemplateSummary[];
}) {
  const router = useRouter();
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // A template removed elsewhere leaves the selection when the list is reloaded.
  const selected = templates.filter(template => selectedIds.has(template.id));
  const all = templates.length > 0 && selected.length === templates.length;
  const partial = selected.length > 0 && !all;
  const locked = pending || confirming;

  function toggle(id: string, checked: boolean) {
    setSelectedIds(current => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  /** One request per batch of at most PERSONAL_ITEM_TEMPLATE_DELETE_MAX templates, one after the other; a failure stops the rest. */
  function confirmDeletion() {
    const chosen = selected;
    setError(null);
    setReport(null);
    startTransition(async () => {
      const deleted: string[] = [];
      const stale: string[] = [];
      let failure: string | null = null;
      for (let start = 0; start < chosen.length && failure === null; start += PERSONAL_ITEM_TEMPLATE_DELETE_MAX) {
        const batch = chosen.slice(start, start + PERSONAL_ITEM_TEMPLATE_DELETE_MAX).map(({ id, revision }) => ({ id, revision }));
        try {
          const result = await deletePersonalTemplatesAction(tenantId, batch);
          if (result.ok) {
            deleted.push(...result.data.deleted);
            stale.push(...result.data.stale);
          } else failure = result.error.message;
        } catch {
          failure = "Impossible de joindre le serveur. Rechargez vos gabarits pour vérifier la suppression.";
        }
      }
      const titles = new Map(chosen.map(({ id, title }) => [id, title]));
      const kept = keptReport(stale.map(id => titles.get(id) ?? id));
      setConfirming(false);
      router.refresh();
      if (failure !== null) {
        // What earlier batches deleted stays deleted: say so before the error.
        setError([...(deleted.length ? [deletedCount(deleted.length, " avant l’erreur")] : []), ...kept, failure].join(" "));
        return;
      }
      setSelectedIds(new Set());
      setReport([deletedCount(deleted.length), ...kept].join(" "));
    });
  }

  return (
    <div className="space-y-4">
      {templates.length > 0 && <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control pr-2 pl-4 text-sm font-medium">
          <input type="checkbox" className="size-5 accent-primary" checked={all} disabled={locked}
            aria-checked={partial ? "mixed" : all}
            ref={input => { if (input) input.indeterminate = partial; }}
            onChange={event => setSelectedIds(new Set(event.target.checked ? templates.map(({ id }) => id) : []))} />
          Tout sélectionner
        </label>
        <Button type="button" variant="danger" className="min-h-11" disabled={locked || selected.length === 0}
          data-agent-confirm="Demande la suppression des gabarits personnels sélectionnés"
          onClick={() => { setReport(null); setError(null); setConfirming(true); }}>
          {selected.length ? `Supprimer la sélection (${selected.length})` : "Supprimer la sélection"}
        </Button>
      </div>}
      {confirming && <section aria-label="Confirmer la suppression des gabarits" className="space-y-4 rounded-control border p-4">
        <p className="font-medium">{deletionQuestion(selected.length, all)}</p>
        {!(all && selected.length > 1) && <ul className="list-disc space-y-1 pl-6 text-sm">
          {selected.map(template => <li key={template.id} className="break-words">{template.title}</li>)}
        </ul>}
        <p className="text-sm">Les listes déjà créées dans les affaires conservent leurs postes.</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="danger-solid" className="min-h-11" disabled={pending || selected.length === 0}
            data-agent-confirm="Supprime les gabarits personnels sélectionnés" onClick={confirmDeletion}>Confirmer la suppression</Button>
          <Button type="button" variant="outline" className="min-h-11" disabled={pending}
            onClick={() => setConfirming(false)}>Conserver les gabarits</Button>
        </div>
      </section>}
      {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      {report && <p role="status" className="text-sm">{report}</p>}
      {templates.length ? (
        <ul className="divide-y rounded-control border">
          {templates.map(template => (
            <li key={template.id} className="flex items-stretch">
              <label className="flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center pl-4">
                <input type="checkbox" className="size-5 accent-primary" aria-label={`Sélectionner ${quoted(template.title)}`}
                  checked={selectedIds.has(template.id)} disabled={locked}
                  onChange={event => toggle(template.id, event.target.checked)} />
              </label>
              <Link href={path + "?gabarit=" + template.id}
                className="flex min-w-0 flex-1 items-center justify-between gap-4 rounded-control px-4 py-4 hover:bg-muted focus-visible:outline-ring">
                <span className="min-w-0 break-words font-medium">{template.title}</span>
                <span aria-hidden="true" className="shrink-0 text-sm text-muted-foreground">Version {template.revision}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : <p className="rounded-control border p-4 text-sm text-muted-foreground">Vous n’avez pas encore de gabarit personnel.</p>}
    </div>
  );
}
