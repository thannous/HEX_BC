import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { endpoint, type Dossier, type Selection } from "@/lib/affaires/dce-client";
import { buildTriage, labels, propose, type Decision } from "@/lib/affaires/dce-triage";
import { usable } from "@/lib/affaires/dce";

const states = Object.keys(labels) as Decision[];
const formats = { keep: "Retenues", review: "À vérifier", reference: "En référence", skip: "Écartées" };
const readings = { empty: "Lecture impossible", path: "Chemin seul", excerpt: "Extrait lu" };
export function DceSelection({
  project,
  dossier,
  disabled,
  submit,
}: {
  project: string;
  dossier: Dossier;
  disabled: boolean;
  submit: (v: Selection) => void;
}) {
  const { files, signals, choice, id } = dossier;
  const { rows, lots } = useMemo(() => buildTriage(files, signals), [files, signals]);
  const [selected, setSelected] = useState(
    () => choice?.lots ?? lots.filter((l) => l.suggested).map((l) => l.name),
  );
  const [extra, setExtra] = useState(
    () => choice?.lots.filter((name) => !lots.some((l) => l.name === name)).join(", ") ?? "",
  );
  const [decisions, setDecisions] = useState<Decision[] | null>(null);
  const [filter, setFilter] = useState<Decision | "all">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const active = [
    ...new Set([
      ...selected.filter((name) => lots.some((l) => l.name === name)),
      ...extra
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  ];
  const relevant = rows.filter(
    (row) =>
      (filter === "all" || decisions?.[row.index] === filter) &&
      row.file.path.toLowerCase().includes(search.toLowerCase()),
  );
  const start = Math.min(page, Math.max(0, Math.ceil(relevant.length / 20) - 1)) * 20;
  const count = (d: Decision) => decisions?.filter((v) => v === d).length ?? 0;
  const pending = count("review");
  const volume = files.reduce((sum, f) => sum + f.size, 0) / 1024 ** 2;
  function change(indices: number[], state: Decision) {
    const checked = new Set(indices);
    setDecisions(
      (prev) => prev?.map((v, i) => (checked.has(i) && (state !== "keep" || usable(files[i])) ? state : v)) ?? null,
    );
  }
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-4">
      <legend className="mb-2 font-semibold">
        {files.length} fichiers · {volume.toLocaleString("fr", { maximumFractionDigits: 1 })} Mio ·{" "}
        {signals.filter((s) => s.reading === "excerpt").length} extraits lus
      </legend>
      <p className="text-xs text-muted-foreground">
        Propositions selon les chemins et les extraits lisibles (deux premières pages PDF au plus). Les scans et
        maquettes ne sont pas interprétés. Aucun envoi à l’IA à cette étape.
      </p>
      {!decisions ? (
        <>
          <h3 className="font-semibold">Quels lots souhaitez-vous chiffrer ?</h3>
          <p>Les lots numérotés sont proposés en priorité. À défaut, les pièces écrites orientent la sélection.</p>
          {choice && (
            <p role="status">
              {choice.done.length < choice.decisions.filter((v) => v === "keep").length
                ? "Ajout interrompu. Validez la même sélection pour reprendre."
                : "Dernière sélection enregistrée."}
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-primary">Consulter les originaux ({files.length})</summary>
            <div className="mt-2 max-h-64 space-y-2 overflow-auto">
              {files.map((file, i) => (
                <a
                  key={i}
                  className="block wrap-anywhere underline"
                  href={endpoint(project) + "?id=" + id + "&index=" + i}
                  download
                >
                  {file.path}
                </a>
              ))}
            </div>
          </details>
          {lots.map((l) => (
            <label key={l.name} className="flex min-w-0 items-start gap-4 border-t border-border pt-4">
              <input
                type="checkbox"
                className="mt-1 size-4 shrink-0 accent-primary"
                checked={selected.includes(l.name)}
                onChange={(e) =>
                  setSelected(e.target.checked ? [...selected, l.name] : selected.filter((s) => s !== l.name))
                }
              />
              <span className="min-w-0 wrap-anywhere">
                <strong>{l.name}</strong> · {l.count} pièce(s)
                <span className="block text-xs text-muted-foreground">
                  {l.reason} · {l.source}
                </span>
              </span>
            </label>
          ))}
          <label className="block">
            Autres lots, séparés par des virgules
            <Input size="sm" value={extra} onChange={(e) => setExtra(e.target.value)} />
          </label>
          {(active.length > 20 || active.some((s) => s.length > 160)) && (
            <p role="alert">Maximum 20 lots de 160 caractères chacun.</p>
          )}
          <Button
            type="button"
            disabled={!active.length || active.length > 20 || active.some((s) => s.length > 160)}
            onClick={() => {
              const values =
                choice && JSON.stringify(choice.lots) === JSON.stringify(active)
                  ? choice.decisions
                  : rows.map((row) => propose(row, active)[0]);
              setDecisions(values);
              setFilter(values.includes("review") ? "review" : "all");
              setSearch("");
              setPage(0);
            }}
          >
            Valider les lots
          </Button>
        </>
      ) : (
        <>
          <p className="wrap-anywhere">{active.join(" · ")}</p>
          <Button type="button" variant="outline" onClick={() => setDecisions(null)}>
            Revoir les lots et recalculer le tri
          </Button>
          <div className="flex flex-wrap items-center gap-2">
            {(["all", ...states] as const).map((f) => (
              <Button
                type="button"
                key={f}
                variant={filter === f ? "primary" : "outline"}
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  setPage(0);
                }}
              >
                {f === "all" ? "Toutes" : formats[f]} ({f === "all" ? files.length : count(f)})
              </Button>
            ))}
          </div>
          <Input
            aria-label="Rechercher une pièce"
            placeholder="Nom du fichier ou dossier"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(0);
            }}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span>{relevant.length} résultat(s)</span>
            <Button
              type="button"
              variant="outline"
              disabled={!relevant.some((r) => usable(r.file))}
              onClick={() =>
                change(
                  relevant.map((r) => r.index),
                  "keep",
                )
              }
            >
              Retenir les pièces exploitables du filtre
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!relevant.length}
              onClick={() =>
                change(
                  relevant.map((r) => r.index),
                  "reference",
                )
              }
            >
              Tout le filtre en référence
            </Button>
          </div>
          {relevant.slice(start, start + 20).map((row) => {
            const i = row.index;
            return (
              <div key={i} className="flex flex-wrap items-center gap-4 border-t border-border pt-4">
                <div className="min-w-0 flex-1 basis-64 wrap-anywhere">
                  <a
                    className="font-medium text-primary underline"
                    href={endpoint(project) + "?id=" + id + "&index=" + i}
                    download
                  >
                    {i + 1}. {row.file.path}
                  </a>
                  <p className="text-xs text-muted-foreground">
                    {readings[row.reading]} · {propose(row, active)[1]}
                  </p>
                  {row.passage && <p className="mt-1 text-xs">« {row.passage} »</p>}
                </div>
                <NativeSelect
                  size="sm"
                  wrapperClassName="max-w-40"
                  aria-label={"Décision pour " + row.file.path}
                  value={decisions[i]}
                  onChange={(e) => change([i], e.target.value as Decision)}
                >
                  {states.map((s) => (
                    <option key={s} disabled={s === "keep" && !usable(row.file)} value={s}>
                      {labels[s]}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            );
          })}
          {relevant.length > 20 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={!start} onClick={() => setPage(start / 20 - 1)}>
                Précédent
              </Button>
              {start + 1}–{Math.min(relevant.length, start + 20)} sur {relevant.length}
              <Button
                type="button"
                variant="outline"
                disabled={start + 20 >= relevant.length}
                onClick={() => setPage(start / 20 + 1)}
              >
                Suivant
              </Button>
            </div>
          )}
          <p role="status">
            {pending ? pending + " pièce(s) à vérifier. " : ""}Les ajouts précédents sont conservés. Une copie de
            travail est créée pour chaque nouveau contenu retenu, jusqu’à 50 Mo par pièce.
          </p>
          <Button
            type="button"
            disabled={pending > 0 || !count("keep")}
            onClick={() => submit({ lots: active, decisions })}
          >
            Ajouter la sélection ({count("keep")})
          </Button>
        </>
      )}
    </fieldset>
  );
}
