"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { deletePersonalTemplatesAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { EmptyState } from "@/components/layout/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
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
      {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      {report && <p role="status" className="text-sm">{report}</p>}
      <RegisterCard flush title="Mes gabarits personnels" fact={templates.length || undefined}
        actions={selected.length > 0 ? (
          <Button type="button" variant="danger" size="sm" disabled={pending}
            data-agent-confirm="Demande la suppression des gabarits personnels sélectionnés"
            onClick={() => { setReport(null); setError(null); setConfirming(true); }}>
            Supprimer la sélection ({selected.length})
          </Button>
        ) : undefined}>
        {templates.length ? (
          <table className="register-table" data-register="synthese" data-rows="airy" aria-label="Mes gabarits personnels">
            <thead>
              <tr>
                <th scope="col">
                  <label className="-ms-4 flex size-11 cursor-pointer items-center justify-center">
                    <input type="checkbox" aria-label="Tout sélectionner" checked={all} disabled={pending}
                      aria-checked={partial ? "mixed" : all}
                      ref={input => { if (input) input.indeterminate = partial; }}
                      onChange={event => setSelectedIds(new Set(event.target.checked ? templates.map(({ id }) => id) : []))} />
                  </label>
                </th>
                <th scope="col">Gabarit</th>
                <th scope="col" data-figure>Version</th>
              </tr>
            </thead>
            <tbody>
              {templates.map(template => (
                <tr key={template.id} data-selected={selectedIds.has(template.id) ? "" : undefined}>
                  <td>
                    <label className="-ms-4 flex size-11 cursor-pointer items-center justify-center">
                      <input type="checkbox" aria-label={`Sélectionner ${quoted(template.title)}`}
                        checked={selectedIds.has(template.id)} disabled={pending}
                        onChange={event => toggle(template.id, event.target.checked)} />
                    </label>
                  </td>
                  <th scope="row" className="w-full max-w-0">
                    <Link href={path + "?gabarit=" + template.id} title={template.title}
                      className="flex min-h-11 items-center rounded-control font-medium hover:underline focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="min-w-0 truncate">{template.title}</span>
                    </Link>
                  </th>
                  <td data-figure>{template.revision}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <EmptyState variant="plain" title="Aucun gabarit personnel" />}
      </RegisterCard>
      <AlertDialog open={confirming} onOpenChange={open => { if (!pending) setConfirming(open); }}>
        <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>{deletionQuestion(selected.length, all)}</AlertDialogTitle>
            <AlertDialogDescription>Les listes déjà créées dans les affaires conservent leurs postes.</AlertDialogDescription>
          </AlertDialogHeader>
          {!(all && selected.length > 1) && <ul className="max-h-60 list-disc space-y-1 overflow-auto pl-6 text-sm">
            {selected.map(template => <li key={template.id} className="break-words">{template.title}</li>)}
          </ul>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Conserver les gabarits</AlertDialogCancel>
            <AlertDialogAction variant="danger-solid" disabled={pending || selected.length === 0} loading={pending}
              data-agent-confirm="Supprime les gabarits personnels sélectionnés" onClick={confirmDeletion}>Confirmer la suppression</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
