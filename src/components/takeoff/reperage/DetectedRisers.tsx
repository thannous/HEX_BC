import { Input } from "@/components/ui/input";
import { heightSource, riserMetres, riserSpec, type RiserChain } from "@/lib/takeoff/reperage/chain-risers";
import type { RiserEntry } from "@/lib/takeoff/reperage/riser-register";
import { frenchMetres } from "@/lib/takeoff/vertical-register";

export type DetectedRiser = { key: number; riser: RiserChain; entry: RiserEntry; checked: boolean };
type Props = {
  rows: DetectedRiser[];
  /** The proposal that already stands at the spot of another. */
  spots: ReadonlyMap<object, { name: string }>;
  busy: boolean;
  onCheck: (key: number, checked: boolean) => void;
  onNumber: (key: number, number: string | null) => void;
};

/** What adding it does to a vertical the rubric already holds, or why it cannot be added. */
function stateOf(riser: RiserChain, { name, vertical, runs, blocked }: RiserEntry) {
  if (blocked || !vertical) return blocked;
  if (runs.length) return "S’ajoute à " + name + " de la rubrique";
  return riser.runs.length ? "Déjà dans la rubrique : ajoute les repères de " + name : "Ajoute un repère à " + name;
}

export function DetectedRisers({ rows, spots, busy, onCheck, onNumber }: Props) {
  return (
    <ul className="max-h-[60vh] divide-y overflow-y-auto">
      {rows.map(({ key, riser, entry, checked }) => {
        const { name, runs, levels, blocked, questions } = entry;
        const spot = spots.get(entry), state = stateOf(riser, entry), { material, diameter } = riserSpec(riser);
        return (
          <li key={key} className="flex items-start gap-2 py-2">
            <input
              type="checkbox"
              className="mt-1"
              aria-label={"Sélectionner " + name}
              checked={checked}
              disabled={busy || !!blocked}
              onChange={(e) => onCheck(key, e.target.checked)}
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 font-semibold">
                {riser.nature}.
                <Input
                  size="sm"
                  className="w-16"
                  aria-label={"Numéro de " + name + ", " + levels}
                  value={riser.number ?? ""}
                  placeholder="n°"
                  maxLength={6}
                  disabled={busy}
                  onChange={(e) => onNumber(key, e.target.value.toUpperCase().replace(/\s+/gu, "") || null)}
                />
                {runs.length > 0 && (
                  <span className="ml-auto whitespace-nowrap tabular-nums">{frenchMetres(riserMetres(runs))} m</span>
                )}
              </div>
              <div>{[levels, [material, diameter].filter(Boolean).join(" ")].filter(Boolean).join(" · ")}</div>
              {runs.length > 0 && <div className="text-muted-foreground">Hauteur : {heightSource(runs)}</div>}
              {!riser.runs.length && <div className="text-muted-foreground">Hauteur à saisir dans la rubrique</div>}
              {!blocked &&
                [...questions, ...(spot ? ["Au même endroit que " + spot.name + " : une seule des deux."] : [])].map((question) => (
                  <div key={question} className="text-warning">
                    {question}
                  </div>
                ))}
              {state && <div>{state}</div>}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
