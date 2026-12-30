import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import type { EstimateStructureDraft } from "@/lib/estimates/structure-drafts-client";
import {
  isAssemblyOnlyWeakSignalMode,
  sourceKindLabel,
} from "@/lib/estimates/estimate-structure-draft";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";

type SourcesStepProps = {
  draft: EstimateStructureDraft | null;
  isLoadingDraft: boolean;
  draftError: string | null;
  sourceCoverageSummary: string | null;
};

export function SourcesStep({
  draft,
  isLoadingDraft,
  draftError,
  sourceCoverageSummary,
}: SourcesStepProps) {
  const isAssemblyOnlyWeakMode = draft
    ? isAssemblyOnlyWeakSignalMode(draft.sources)
    : false;

  return (
    <div className="space-y-4">
      {isLoadingDraft ? (
        <Alert variant="info">
          Préparation des lots proposés…
        </Alert>
      ) : null}
      {draftError ? <Alert variant="danger">{draftError}</Alert> : null}
      {draft ? (
        <>
          {draft.generationKind === "fallback" && draft.nodes.length > 0 ? (
            <Alert variant="info">Lots tirés des sources, sans réponse de l&apos;IA.</Alert>
          ) : null}
          <KeyFigureGrid framed label="Résumé de la proposition">
            <KeyFigure label="Lots proposés" value={draft.summary.rootCount} />
            <KeyFigure label="Nouveaux" value={draft.summary.newCount} />
            <KeyFigure label="Fusions" value={draft.summary.mergeCount} />
            <KeyFigure label="Doublons" value={draft.summary.duplicateCount} />
            <KeyFigure
              label="Confiance faible"
              value={draft.summary.lowConfidenceCount}
            />
          </KeyFigureGrid>

          <section
            aria-labelledby="estimate-structure-draft-sources-title"
            className="rounded-control border border-border p-6"
          >
            <div>
              <h3
                id="estimate-structure-draft-sources-title"
                className="text-sm font-semibold text-foreground"
              >
                Provenance utilisée
              </h3>
              {sourceCoverageSummary ? (
                <p className="mt-1 text-sm text-muted-foreground">
                  {sourceCoverageSummary}
                </p>
              ) : null}
            </div>
            {isAssemblyOnlyWeakMode && draft.nodes.length > 0 ? (
              <Alert variant="warning" className="mt-4">
                Peu de sources : les lots tirés des seuls ouvrages ne sont pas cochés.
              </Alert>
            ) : null}
            {draft.nodes.length === 0 ? (
              <Alert variant="danger" role="status" className="mt-4">
                <AlertTitle>Aucun lot proposé</AlertTitle>
                <AlertDescription className="mt-1">
                  {isAssemblyOnlyWeakMode
                    ? "Les ouvrages seuls ne suffisent pas."
                    : "Pas assez de sources dans l'affaire."}
                </AlertDescription>
              </Alert>
            ) : null}
            <ul className="mt-4 grid gap-4 md:grid-cols-2">
              {draft.sources.map((source) => (
                <li
                  key={source.kind}
                  className="rounded-control border border-border bg-surface p-4"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {sourceKindLabel(source.kind)}
                    </span>
                    <Badge
                      size="sm"
                      variant={
                        source.used
                          ? "success"
                          : source.available
                            ? "warning"
                            : "neutral"
                      }
                    >
                      {source.used
                        ? "Utilisée"
                        : source.available
                          ? "Disponible"
                          : "Absente"}
                    </Badge>
                  </div>
                  {source.detail ? (
                    <p className="mt-2 text-sm text-muted-foreground">
                      {source.detail}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}
    </div>
  );
}
