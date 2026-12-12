import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { plural } from "@/lib/text/plural";
import type { DriveReceiptRow } from "./drive-selection";

export function DriveLinkReceipt({ results, busy, onRetry, onMore }: {
  results: DriveReceiptRow[];
  busy: boolean;
  onRetry?: () => void;
  onMore?: () => void;
}) {
  const linked = results.filter(r => r.status === "linked").length;
  const existing = results.filter(r => r.status === "already_linked").length;
  const failed = results.filter(r => r.status === "failed").length;
  const unknown = results.length - linked - existing - failed;
  const title = unknown ? "Liaison à vérifier dans le dossier"
    : failed === results.length ? "Aucune pièce liée"
    : failed && !linked ? "Aucun nouveau lien"
    : failed ? onRetry ? "Liens enregistrés avec des fichiers à reprendre" : "Certaines pièces n’ont pas pu être liées"
    : existing === results.length ? "Ces pièces sont déjà liées à l’affaire" : "Vos fichiers sont liés à l’affaire";
  return (
    <section className="space-y-4 px-6 py-4">
      <div role="status">
        <h3 className="font-semibold">{title}</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {plural(linked, "lien enregistré", "liens enregistrés")} · {existing} déjà en place · {failed} en échec
          {unknown > 0 && ` · ${unknown} à vérifier`}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {onRetry && <Button type="button" disabled={busy} onClick={onRetry}>Reprendre les fichiers en échec</Button>}
        {onMore && <Button type="button" variant="outline" disabled={busy} onClick={onMore}>Lier d’autres fichiers</Button>}
      </div>
      <ul className="divide-y divide-border-subtle">
        {results.map(result => (
          <li key={result.fileId} className="flex items-start gap-2 py-4">
            {result.status === "failed" || result.status === "unknown" ? <TriangleAlertIcon className="shrink-0 text-warning" size={17} aria-hidden="true" />
              : <CircleCheckIcon className="shrink-0 text-success" size={17} aria-hidden="true" />}
            <span className="min-w-0 break-words text-sm"><strong>{result.name}</strong> · {result.message}</span>
          </li>
        ))}
      </ul>
      {linked > 0 && <p className="text-xs text-muted-foreground">Dans le dossier, lancez le classement des nouvelles pièces. Vérifiez et confirmez le DPGF avant de créer les lignes de chiffrage.</p>}
    </section>
  );
}
