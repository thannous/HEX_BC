import { Disclosure } from "@/components/ui/disclosure";
import type { LabSideHint } from "@/lib/takeoff/lab/contracts";
import { formatRatio } from "./lab-api";

export function LabSideHints({ hints }: { hints: LabSideHint[] | null | undefined }) {
  if (hints === null) return <p className="m-0 text-xs text-muted-foreground">Trop de tracés pour isoler les paires de traits.</p>;
  if (!hints?.length) return null;
  return (
    <Disclosure label="Traits parallèles à vérifier" count={hints.length} contentClassName="text-xs">
      <p className="my-2 text-muted-foreground">Longueurs sur le papier. La dimension voisine reste à confirmer. Ne les ajoutez pas aux axes mesurés.</p>
      <ul className="m-0 grid list-none gap-2 p-0">
        {hints.map(hint => (
          <li key={hint.color + hint.nearby_size} className="grid gap-1">
            <span className="typo-data">
              <span className="mr-1 inline-block size-2 rounded-full border border-border-subtle" style={{ backgroundColor: hint.color }} />
              {hint.nearby_size} à proximité · {hint.pairs} {hint.pairs === 1 ? "paire" : "paires"} · {formatRatio(hint.paper_mm)} mm
            </span>
            {!!hint.linked_pairs && (
              <span className="text-muted-foreground">Dont {hint.linked_pairs} {hint.linked_pairs === 1 ? "paire reliée" : "paires reliées"} à un tronçon coté</span>
            )}
            <span className="text-muted-foreground">Exemple à {formatRatio(hint.x_pct)} % de la gauche et {formatRatio(hint.y_pct)} % du haut</span>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}
