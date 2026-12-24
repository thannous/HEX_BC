import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Alert } from "@/components/ui/alert";
import { buttonVariants } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { formatTakeoffCompletionDate } from "@/lib/takeoff/completion-outcome";
import { readLinkedListAnalysis } from "@/lib/takeoff/earlier-analysis-server";
import { readItemTableAddress } from "@/lib/takeoff/item-table-query";
import { ITEM_TABLE_PARAM_PREFIX } from "@/lib/takeoff/item-detail-address";
import { readTakeoffLinkNotice, withoutTakeoffLinkNotice } from "@/lib/takeoff/review-link";
import { plural } from "@/lib/text/plural";

/**
 * Why the table of items opened as it did, after a link to the review of an analysis read against the list (lot 4,
 * review-link.ts): which analysis, what the table shows of it, and the warnings its reading kept (its review showed
 * them; the table does not). Shown only for a job of this affaire read against the list; « Masquer » removes it from
 * the address, the table's own parameters kept.
 */
export async function TakeoffLinkNotice({ projectId, query, pathname = `/dashboard/affaires/${projectId}/takeoff` }: {
  projectId: string; query: URLSearchParams; pathname?: string;
}) {
  const notice = readTakeoffLinkNotice(query);
  if (!notice) return null;
  // A read that fails shows no explanation: the table below reads (and refuses) on its own.
  const analysis = await readLinkedListAnalysis(projectId, notice.jobId).catch(() => null);
  if (!analysis) return null;
  const address = readItemTableAddress(query, ITEM_TABLE_PARAM_PREFIX);
  const onPlan = address.scope.kind === "plan";
  const analysisName = `analyse « ${analysis.fileName ?? "sans nom"} » du ${formatTakeoffCompletionDate(analysis.at)}`;
  const sentence = notice.kind === "analyse"
    ? onPlan ? `Les réponses de l’${analysisName} se revoient maintenant dans le tableau des postes, filtré sur son plan.`
      : `L’${analysisName} n’a publié aucune réponse : le tableau montre les postes de l’affaire.`
    : notice.kind === "ecarts"
      ? `Les écarts à trancher de l’${analysisName} sont dans le tableau des postes, filtré sur `
        + (onPlan ? "son plan et sur les postes « À décider »." : "les postes « À décider ».")
      : notice.kind === "retire"
        // The table and the detail read the latest list: the item withdrawn since its send is in neither.
        ? "Le poste de cette ligne a été retiré de la liste. Sa lecture est conservée, mais n’apparaît plus dans le tableau."
        : address.focusItemId
          ? "Cette analyse n’a pas lu le poste de cette ligne : il est affiché avec ceux de l’affaire."
          : `Cette ligne n’est rattachée à aucun poste. Le tableau montre ${onPlan ? "le plan de cette analyse" : "toute l’affaire"}.`;
  const hidden = withoutTakeoffLinkNotice(query).toString();
  const count = analysis.warnings.length + analysis.unreadableWarnings;
  return (
    <Alert variant="info" role="note" aria-labelledby="metre-lien-explication" className="mb-4" action={
      <Link href={`${pathname}${hidden ? `?${hidden}` : ""}`} replace scroll={false} className={buttonVariants({ variant: "ghost", size: "sm" })}>
        Masquer
      </Link>
    }>
      <p id="metre-lien-explication">{sentence}</p>
      {count > 0 ? (
        <Disclosure label="Avertissements de cette lecture" count={count}>
          <ul className="list-disc space-y-1 pl-6">
            {analysis.warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}
            {analysis.unreadableWarnings > 0 ? (
              <li>{plural(analysis.unreadableWarnings, "avertissement conservé", "avertissements conservés")} dans un format que cette version ne lit pas.</li>
            ) : null}
          </ul>
        </Disclosure>
      ) : null}
    </Alert>
  );
}
