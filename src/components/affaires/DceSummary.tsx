import { ArrowRight, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { counts, decisions, formats } from "./dce-presentation";

const colors = {
  keep: "bg-success",
  review: "bg-warning",
  reference: "bg-primary/60",
  skip: "bg-muted-foreground",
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
        Les propositions reposent sur les chemins des fichiers et les extraits lisibles, dans la limite des
        deux premières pages de chaque PDF. Pour Excel, la lecture porte sur les valeurs enregistrées des
        feuilles visibles, jusqu’à 256 lignes par feuille et 5 000 lignes par classeur de 16 Mio maximum.
        Les macros et les formules ne sont pas exécutées. Les scans et maquettes ne sont pas interprétés. Aucun envoi à l’IA
        à cette étape.
      </p>
      <p>
        Pour des fichiers de taille et d’empreintes SHA-256 identiques, le tri privilégie un exemplaire
        exploitable du lot choisi et écarte les copies. Vos classements manuels sont prioritaires.
      </p>
      <p>
        « Principales » regroupe les pièces retenues jugées essentielles d’après les titres, les cartouches,
        les vues et les tableaux repérés, sans limite de nombre. Les feuilles de détail restent dans les
        retenues. Le signet permet de corriger cette sélection. L’étoile ajoute un
        favori personnel, quel que soit le classement. Ces choix et la lecture ne valident aucune pièce pour le devis.
      </p>
      <p>
        « Pour information » regroupe les pièces à consulter pour comprendre le projet et les liens
        entre lots. Elles restent hors métré et chiffrage.
      </p>
      <p>
        Les originaux sont conservés, même pour les pièces écartées. Seules les pièces retenues et
        exploitables sont copiées pour le chiffrage, jusqu’à 50 Mo par pièce. Les ajouts précédents sont
        conservés.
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
          <p className="text-xl font-semibold">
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
        <Button type="button" onClick={open}>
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
          <div aria-hidden className="flex h-2 gap-1 overflow-hidden rounded-full">
            {decisions.map(
              (key) =>
                stats[key] > 0 && <span key={key} className={colors[key]} style={{ flex: stats[key] }} />,
            )}
          </div>
          <ul className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
            {decisions.map((key) => (
              <li key={key} className="flex items-center gap-2 text-muted-foreground">
                <span aria-hidden className={"size-2 rounded-tag " + colors[key]} />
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
