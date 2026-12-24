import Link from "next/link";
import { notFound } from "next/navigation";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { Disclosure } from "@/components/ui/disclosure";
import { EmptyState } from "@/components/layout/empty-state";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { RegisterCard } from "@/components/ui/register-card";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { planComparisonSelectionSchema } from "@/lib/affaires/plan-set-comparison";
import { listPlanComparisonChoices, loadPlanComparison } from "@/lib/affaires/plan-set-comparison-server";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { ApiError } from "@/lib/http/api-error";
import { labelledPlanFile } from "@/lib/takeoff/plan-index-label";

import { ProjectPlanComparison } from "./Comparison";

export default async function AffairePlanComparisonPage({ params, searchParams }: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  if (!isAffaireId(projectId)) notFound();
  const parsed = planComparisonSelectionSchema.safeParse({
    estimateId: search.devis, referenceId: search.reference, revisedId: search.revision,
    referenceFileId: search.feuilleReference, revisedFileId: search.feuilleRevision,
  });
  const choosingSet = search.mode === "indices";
  const indexSet = choosingSet && typeof search.jeu === "string" ? search.jeu
    : typeof search.reference === "string" && search.reference === search.revision ? search.reference : undefined;
  const comparisonRead = parsed.success && !choosingSet ? loadPlanComparison(projectId, parsed.data).catch(error => {
    if (error instanceof ApiError && error.status < 500) return { error: error.message };
    throw error;
  }) : null;
  // Read beside the choices, whose refusal (not found) is answered first: the comparison's failure is then not awaited.
  comparisonRead?.catch(() => undefined);
  const choices = await listPlanComparisonChoices(projectId, indexSet).catch(error => {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) notFound();
    throw error;
  });
  const plansHref = `/dashboard/affaires/${projectId}/plans`;
  const { estimates, sets, indices } = choices;
  const selectedEstimate = estimates.find(estimate => estimate.id === search.devis) ?? estimates[0];
  const selectedReference = sets.find(set => set.id === search.reference)
    ?? sets.find(set => set.estimateId === selectedEstimate?.id && selectedEstimate);
  const comparison = await comparisonRead;
  const context = comparison && !("error" in comparison) ? comparison.labels : null;
  const comparingIndices = Boolean(indices && indices.files.length >= 2);
  const ready = estimates.length > 0 && (sets.length >= 2 || comparingIndices);
  const indexChoices = sets.filter(set => set.fileCount >= 2);
  const sameFile = typeof search.feuilleReference === "string" && search.feuilleReference === search.feuilleRevision;
  const estimateField = <label className="grid gap-1 text-sm font-medium">Devis accepté
    <NativeSelect name="devis" required defaultValue={selectedEstimate?.id}>
      {estimates.map(estimate => <option key={estimate.id} value={estimate.id}>{estimate.label}</option>)}
    </NativeSelect>
  </label>;
  return (
    <div className="journey-page">
      <AffairePageHead projectId={projectId} projectName={choices.project.name} title="Comparer les jeux de plans"
        parents={[{ label: "Dossier", href: affaireSectionHref(projectId, "dossier") }, { label: "Plans", href: plansHref }]} />
      {ready ? <Disclosure key={comparison && "sourceKey" in comparison ? comparison.sourceKey : "select"} folds={!!context}
        label={context && <span className="break-words">
          <span className="font-medium text-foreground">{context.reference} → {context.revised}</span>
          {" · "}{context.estimate} · Modifier la sélection
        </span>}>
        <RegisterCard title="Jeux à comparer"><form action={`${plansHref}/comparer`} className="grid gap-4 md:grid-cols-3">
          {estimateField}
          {!comparingIndices && sets.length >= 2 && <>
          <label className="grid gap-1 text-sm font-medium">Jeu de référence
          <NativeSelect name="reference" required defaultValue={selectedReference?.id ?? ""}>
            <option value="">Choisir un jeu</option>
            {sets.map(set => <option key={set.id} value={set.id}>{set.name} · {set.fileCount} PDF</option>)}
          </NativeSelect>
        </label>
        <label className="grid gap-1 text-sm font-medium">Jeu à comparer
          <NativeSelect name="revision" required defaultValue={typeof search.revision === "string" ? search.revision : ""}>
            <option value="">Choisir un jeu</option>
            {sets.map(set => <option key={set.id} value={set.id}>{set.name} · {set.fileCount} PDF</option>)}
          </NativeSelect>
        </label>
          {indexSet && <Alert variant="warning" role="alert" className="md:col-span-3">Choisissez deux jeux différents ou un jeu contenant au moins deux PDF.</Alert>}
        </>}
        {comparingIndices && indices && <>
          <input type="hidden" name="reference" value={indices.setId} />
          <input type="hidden" name="revision" value={indices.setId} />
          <label className="grid min-w-0 gap-1 text-sm font-medium">PDF de référence
            <NativeSelect name="feuilleReference" required defaultValue={typeof search.feuilleReference === "string" ? search.feuilleReference : ""}>
              <option value="">Choisir le PDF qui a servi au devis</option>
              {indices.files.map(file => <option key={file.id} value={file.id}>{labelledPlanFile(file.name)}</option>)}
            </NativeSelect>
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-medium">PDF révisé
            <NativeSelect name="feuilleRevision" required defaultValue={typeof search.feuilleRevision === "string" ? search.feuilleRevision : ""}>
              <option value="">Choisir le PDF d’exécution</option>
              {indices.files.map(file => <option key={file.id} value={file.id}>{labelledPlanFile(file.name)}</option>)}
            </NativeSelect>
          </label>
          {sameFile && <Alert variant="warning" role="alert" className="md:col-span-3">Choisissez deux PDF distincts.</Alert>}
        </>}
        <Button type="submit" className="justify-self-start md:col-span-3">Afficher la comparaison</Button>
        {indexChoices.length > 0 && sets.length > 1 && <div className="flex flex-wrap items-end gap-2 border-t pt-2 md:col-span-3">
          <label className="grid gap-1 text-sm font-medium">Jeu contenant les deux indices
            <NativeSelect name="jeu" defaultValue={indices?.setId ?? indexChoices[0]?.id}>
              {indexChoices.map(set => <option key={set.id} value={set.id}>{set.name}</option>)}
            </NativeSelect>
          </label>
          <Button type="submit" name="mode" value="indices" formNoValidate variant="outline">Choisir deux indices</Button>
          {comparingIndices && <Link className="self-center text-sm underline"
            href={`${plansHref}/comparer?devis=${selectedEstimate?.id}`}>Comparer deux jeux</Link>}
        </div>}
      </form></RegisterCard></Disclosure> : <EmptyState headingLevel={2}
        title={!estimates.length ? "Un devis accepté est nécessaire pour chiffrer les écarts." : "Ajoutez au moins deux PDF dans un même jeu ou dans deux jeux de plans."}
        action={!estimates.length && sets.length > 0 ? (
          <Link className={buttonVariants({ variant: "outline" })} href={plansHref + "#plans-par-contenu"}>Comparer les dessins sans chiffrage</Link>
        ) : <Link className={buttonVariants({ variant: "outline" })} href={plansHref}>Gérer les jeux de plans</Link>} />}
      {!estimates.length && choices.canEdit && <p className="text-sm text-muted-foreground">Vendu ailleurs : classez la pièce en « Devis accepté » dans le{" "}
        <Link className="underline" href={affaireSectionHref(projectId, "dossier")}>dossier</Link>, puis reprenez ses postes.</p>}
      {selectedEstimate?.documentId && <Link className="text-sm text-primary underline"
        href={`/dashboard/affaires/${projectId}/devis-accepte/${selectedEstimate.documentId}`}>
        Consulter la référence figée · {selectedEstimate.label}
      </Link>}
      {comparison && "error" in comparison ? <Alert variant="danger">{comparison.error}</Alert> : null}
      {parsed.success && comparison && !("error" in comparison) ? (
        <ProjectPlanComparison key={comparison.sourceKey} projectId={projectId} selection={parsed.data}
          data={comparison} canEdit={choices.canEdit} />
      ) : null}
    </div>
  );
}
