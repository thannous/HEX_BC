import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { StackedBar, StackedBarSwatch, type StackedBarSegment } from "@/components/ui/stacked-bar";
import { counts, decisions, formats } from "./dce-presentation";

const tones: Record<(typeof decisions)[number], StackedBarSegment["tone"]> = {
  keep: "success",
  review: "warning",
  reference: "strong",
  skip: "soft",
};

export function DceMethod({ volume, extracts }: { volume: number; extracts: number }) {
  return (
    <Disclosure
      label="Comment les pièces ont-elles été triées ?"
      contentClassName="text-sm text-muted-foreground space-y-2"
    >
      <p>
        {volume.toLocaleString("fr", { maximumFractionDigits: 1 })} Mio · {extracts} extraits lus
      </p>
      <p>
        Tri d’après les chemins et les deux premières pages de chaque PDF ; pour Excel, les feuilles visibles
        (256 lignes par feuille, 5 000 par classeur). Scans et maquettes ne sont pas lus. Rien n’est envoyé à l’IA.
      </p>
      <p>
        Fichiers identiques : un seul exemplaire est gardé dans le lot choisi. Vos classements passent avant.
      </p>
      <p>
        « Principales » : pièces retenues jugées essentielles. Le signet corrige ce choix, l’étoile ajoute un
        favori personnel. Aucune pièce n’est validée pour le devis.
      </p>
      <p>« Pour information » : à consulter, hors métré et chiffrage.</p>
      <p>
        Les originaux sont conservés. Seules les pièces retenues sont copiées pour le chiffrage, 50 Mo par pièce
        au plus.
      </p>
    </Disclosure>
  );
}

export function DceSummary({
  stats,
  lots,
  total,
  proposed,
  saved,
  open,
}: {
  stats: ReturnType<typeof counts>;
  lots: string[];
  total: number;
  proposed: boolean;
  saved?: "added" | "interrupted";
  open: () => void;
}) {
  return (
    <div className="space-y-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Dossier de consultation</h2>
        {saved === "interrupted" ? (
          <span className="font-medium text-warning">Ajout interrompu</span>
        ) : (
          <span className="flex items-center gap-1 font-medium text-success">
            <Check aria-hidden className="size-4" />{" "}
            {saved === "added" ? "Sélection ajoutée" : "Prétri terminé"}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 basis-64">
          <p className="text-sm font-semibold">
            {!lots.length
              ? "Lots à définir"
              : stats.review
                ? stats.review + (stats.review === 1 ? " pièce à vérifier" : " pièces à vérifier")
                : proposed
                  ? "Lots à confirmer"
                  : saved === "interrupted"
                    ? "Ajout à reprendre"
                    : saved === "added"
                      ? "Toutes les pièces sont classées"
                      : stats.keep
                        ? "Sélection à ajouter au dossier de travail"
                        : "Aucune pièce retenue"}
          </p>
          <p className="mt-1 wrap-anywhere text-muted-foreground">
            {lots.length > 0 && (
              <>
                <strong className="text-foreground">{lots.join(" · ")}</strong>
                {proposed && " (proposition)"} ·{" "}
              </>
            )}
            {total} {total === 1 ? "fichier conservé" : "fichiers conservés"}
          </p>
        </div>
        <Button type="button" variant="outline" onClick={open}>
          {saved === "interrupted"
            ? "Reprendre l’ajout"
            : proposed
              ? "Vérifier les lots"
              : stats.review
                ? "Vérifier les pièces"
                : "Revoir la sélection"}
          <ArrowRight aria-hidden />
        </Button>
      </div>
      {lots.length > 0 && (
        <div>
          <StackedBar label="Répartition des pièces"
            segments={decisions.map(key => ({ value: stats[key], tone: tones[key], label: formats[key] }))} />
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {decisions.map((key) => (
              <li key={key} className="flex items-center gap-2 text-muted-foreground">
                <StackedBarSwatch tone={tones[key]} />
                <strong className="tabular-nums text-foreground">{stats[key]}</strong>
                {formats[key].toLowerCase()}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
