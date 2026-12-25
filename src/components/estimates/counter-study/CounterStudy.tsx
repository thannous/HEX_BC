"use client";

import { useMemo, useState, type ChangeEvent } from "react";
import {
  ArrowLeft,
  Calculator,
  ChevronRight,
  Download,
  FileText,
  FolderOpen,
  Layers,
  LockKeyhole,
  Network,
  Plus,
  Search,
  X,
} from "lucide-react";
import { formatCurrency } from "@/lib/money";
import {
  groupRows,
  parseStudyFile,
  simulate,
  statuses,
  studyRows,
  summarize,
  unitPrice,
  type StudyEstimate,
  type StudyFile,
  type StudyKind,
  type StudyRow,
} from "@/lib/estimates/counter-study";
import { StudyEvidence, NewFinding } from "./StudyEvidence";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import css from "./study.module.css";

const dimensions = { level: "Par niveau", network: "Par réseau" } as const;
type Axis = keyof typeof dimensions;
const digits = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 4 });
function quantity(value: number | null, unit: string) {
  return value === null ? "" : digits.format(value) + " " + unit;
}
function units(quantities: Map<string, number>) {
  return Array.from(quantities, ([u, q]) => quantity(q, u)).join(" · ");
}
function searchKey(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}
function editable(row: StudyRow) {
  return row.kind === "missing" || row.kind === "add";
}

type Props = { estimate: StudyEstimate; initialFile?: StudyFile; standalone?: boolean };

export function CounterStudy({ estimate, initialFile, standalone = false }: Props) {
  const [file, setFile] = useState<StudyFile | undefined>(
    () => initialFile && parseStudyFile(initialFile, estimate),
  );
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [axis, setAxis] = useState<Axis>("level");
  const [selected, setSelected] = useState("");
  const [cross, setCross] = useState("");
  const [filter, setFilter] = useState<StudyKind | "scenario" | "">("");
  const [search, setSearch] = useState("");
  const [edits, setEdits] = useState(new Map<string, string>());
  const rows = useMemo(() => studyRows(estimate, file), [estimate, file]);
  const all = useMemo(() => summarize(rows, edits), [rows, edits]);
  const opposite = axis === "level" ? "network" : "level";
  const groups = useMemo(() => groupRows(rows, axis, edits), [rows, axis, edits]);
  const group = groups.find((g) => g.label === selected);
  const scoped = group?.items ?? rows;
  const alternatives = groupRows(scoped, opposite, edits);
  const filtered = cross ? scoped.filter((r) => r[opposite] === cross) : scoped;
  const scope = summarize(filtered, edits);
  const query = searchKey(search.trim());
  const shown = filtered.filter(
    (r) =>
      (filter === "scenario" ? editable(r) : !filter || r.kind === filter) &&
      (!query ||
        searchKey(
          [r.title, r.level, r.network, r.section, r.note, r.source, ...(r.references ?? [])].join(" "),
        ).includes(query)),
  );
  const money = (cents: number) => formatCurrency(cents, estimate.currency);
  const detail = !!(selected || filter || query);
  const max = groups.reduce((value, g) => Math.max(value, g.base), 1);
  const reviewable = new Set(file?.records.filter((r) => r.reviewed || r.kind === "check").map((r) => r.key));
  function classify(row: StudyRow, kind: StudyFile["records"][number]["kind"]) {
    if (!file) return;
    const records = file.records.map((r) =>
      r.key === row.section ? { ...r, kind, reviewed: true as const, price: undefined } : r,
    );
    setFile({ ...file, records });
    setEdits((current) => {
      const next = new Map(current);
      next.delete(row.id);
      return next;
    });
    if (filter) setFilter(kind);
  }
  function choose(key: Axis, name = "", status: typeof filter = "") {
    setAxis(key);
    setSelected(name);
    setCross("");
    setSearch("");
    setFilter(status);
  }

  async function load(e: ChangeEvent<HTMLInputElement>) {
    const uploaded = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!uploaded) return;
    setLoading(true);
    setError("");
    try {
      if (uploaded.size > 12 * 1024 * 1024) throw new Error("Le relevé dépasse 12 Mo.");
      const next = parseStudyFile(JSON.parse(await uploaded.text()), estimate);
      setFile(next);
      setEdits(new Map());
      choose("level");
    } catch (err) {
      setError(
        err instanceof Error && !(err instanceof SyntaxError) ? err.message : "Impossible de lire ce relevé JSON.",
      );
    } finally {
      setLoading(false);
    }
  }
  function exportFile() {
    const lines: StudyFile["lines"] = [],
      records: StudyFile["records"] = [];
    for (const row of rows) {
      const price = editable(row) ? (unitPrice(row, edits.get(row.id)) ?? undefined) : undefined;
      const common = {
        level: row.level,
        network: row.network,
        source: row.source.slice(0, 500),
        note: row.note,
        references: row.references,
        price,
        approved: edits.has(row.id) ? undefined : row.approved,
      };
      if (!row.id.startsWith("record:")) lines.push({ ...common, id: row.id });
    }
    for (const r of file?.records ?? []) {
      const id = "record:" + r.key;
      const price = edits.has(id) ? (unitPrice({ price: null }, edits.get(id)) ?? undefined) : r.price;
      records.push({ ...r, price });
    }
    const next = {
      versionId: estimate.id,
      revision: estimate.revision,
      currency: estimate.currency,
      title: file?.title ?? "Relevé de contre-étude",
      lines,
      records,
      plans: file?.plans,
      soldReference: file?.soldReference,
    };
    try {
      const blob = new Blob([JSON.stringify(parseStudyFile(next, estimate))], { type: "application/json" });
      if (blob.size > 12 * 1024 * 1024) throw new Error();
      const url = URL.createObjectURL(blob),
        link = document.createElement("a");
      link.href = url;
      link.download = "contre-etude-r" + estimate.revision + ".json";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError("Relevé trop volumineux ou incomplet. Vérifiez les données avant l’export.");
    }
  }
  function changePrice(id: string, value: string) {
    setEdits((current) => {
      const next = new Map(current);
      next.set(id, value);
      return next;
    });
  }
  function add(record: StudyFile["records"][number]) {
    const next = parseStudyFile(
      {
        versionId: estimate.id,
        revision: estimate.revision,
        currency: estimate.currency,
        title: "Relevé local",
        lines: [],
        ...file,
        records: [...(file?.records ?? []), record],
      },
      estimate,
    );
    setFile(next);
    setCreating(false);
    choose("level", record.level, record.kind);
  }
  return (
    <div className={css.page} data-detail={detail}>
      <header className={css.heading}>
        <div>
          <div className={css.kicker}>
            {estimate.name} <span>·</span> r{estimate.revision}
          </div>
          <h1>Contre-étude</h1>
        </div>
        <div className={css.tools}>
          <label className={css.upload}>
            <FolderOpen size={16} /> Charger un relevé
            <input type="file" accept=".json,application/json" onChange={load} disabled={loading || creating} />
          </label>
          <Button
            variant="outline"
            type="button"
            onClick={exportFile}
            aria-label="Exporter le relevé local"
            title="Exporter le relevé local"
          >
            <Download size={16} />
          </Button>
          <Button type="button" className={css.primary} disabled={loading} onClick={() => setCreating(!creating)}>
            <Plus size={16} /> Ajouter un écart
          </Button>
        </div>
      </header>
      {error && (
        <p role="alert" className={css.error}>
          {error}
        </p>
      )}
      {creating && (
        <NewFinding
          key={selected}
          rows={rows}
          level={axis === "level" ? selected : cross}
          network={axis === "network" ? selected : cross}
          add={add}
          cancel={() => setCreating(false)}
        />
      )}
      <section className={css.totals} aria-label="Ensemble du devis" aria-live="polite">
        <div>
          <span>
            <FileText />
            Devis enregistré HT
          </span>
          <strong>{money(estimate.total)}</strong>
          <small>
            {all.priced} lignes chiffrées · {all.missing} sans prix
          </small>
        </div>
        <div>
          <span>
            <Plus />
            Ajout simulé HT
          </span>
          <strong className={css.accent}>{money(all.delta)}</strong>
          <small>
            {all.approved > 0 ? (
              <>
                {money(all.approved)} validés¹ · {money(all.delta - all.approved)} estimés
              </>
            ) : (
              <>
                {all.adds} compléments · {all.open} points à vérifier
              </>
            )}
          </small>
        </div>
        <div>
          <span>
            <Calculator />
            Projection partielle HT
          </span>
          <strong>{money(estimate.total + all.delta)}</strong>
          <small>
            Sans PU simulé · {all.pendingMissing} au devis + {all.pending - all.pendingMissing} en complément
          </small>
        </div>
      </section>
      <div className={css.context}>
        <span>
          {file?.title ??
            "Classement indicatif d’après les libellés. Chargez un relevé pour rapprocher les métrés."}
        </span>
        <span>
          <LockKeyhole size={13} /> Simulation locale · devis inchangé
        </span>
      </div>
      {estimate.total !== all.base && (
        <p className={css.notice}>
          Écart entre le total et les lignes enregistrées de {money(estimate.total - all.base)}. Il reste au niveau
          du devis.
        </p>
      )}
      <nav className={css.nav} aria-label="Axe de lecture">
        <Button variant="outline" type="button" aria-pressed={!detail} onClick={() => choose("level")}>
          <Layers />
          Vue globale
        </Button>
        <Button
          variant="outline"
          type="button"
          aria-pressed={axis === "level" && !!selected}
          onClick={() => choose("level", groupRows(rows, "level", edits)[0]?.label)}
        >
          <FileText />
          Par niveau
        </Button>
        <Button
          variant="outline"
          type="button"
          aria-pressed={axis === "network" && !!selected}
          onClick={() => choose("network", groupRows(rows, "network", edits)[0]?.label)}
        >
          <Network />
          Par réseau
        </Button>
        <Button
          variant="outline"
          type="button"
          aria-pressed={!selected && filter === "check"}
          onClick={() => choose(axis, "", "check")}
        >
          À vérifier ({all.open})
        </Button>
        {all.sold > 0 && (
          <Button
            variant="outline"
            type="button"
            aria-pressed={!selected && filter === "sold"}
            onClick={() => choose(axis, "", "sold")}
          >
            Vendu · {file?.soldReference ?? "Périmètre"}
          </Button>
        )}
        <Button
          variant="outline"
          type="button"
          aria-pressed={!selected && filter === "scenario"}
          onClick={() => choose("level", "", "scenario")}
        >
          <Calculator />
          Simulation
        </Button>
      </nav>
      {!detail ? (
        <section className={css.panel}>
          <div className={css.bar}>
            <h2>{axis === "level" ? "Niveaux et postes communs" : "Réseaux et prestations"}</h2>
            <div className={css.switcher}>
              {(Object.keys(dimensions) as Axis[]).map((k) => (
                <Button variant="outline" key={k} type="button" aria-pressed={axis === k} onClick={() => choose(k)}>
                  {dimensions[k]}
                </Button>
              ))}
            </div>
          </div>
          <div className={css.matrix}>
            <div className={css.labels}>
              <span>{axis === "level" ? "Niveau" : "Réseau"}</span>
              <span>Devis HT</span>
              <span>Sans prix</span>
              <span>Compléments</span>
              <span>Vides</span>
              <span>À vérifier</span>
              <span>Ajout HT</span>
              <span />
            </div>
            {groups.map((g) => (
              <Button variant="outline" type="button" key={g.label} onClick={() => choose(axis, g.label)}>
                <span>
                  {g.label}
                  {g.sold > 0 && (
                    <small className={css.sold}>
                      {file?.soldReference ?? "Vendu"}
                      {g.adds || g.priced || g.missing ? " · partiel" : ""}
                    </small>
                  )}
                </span>
                <span>
                  {money(g.base)}
                  <i style={{ width: Math.max(0, (100 * g.base) / max) + "%" }} />
                </span>
                <span data-warn={g.missing > 0}>{g.missing || "·"}</span>
                <span>{g.adds ? units(g.quantities) : "·"}</span>
                <span>{g.empty || "·"}</span>
                <span>{g.open || "·"}</span>
                <span className={css.accent}>{g.delta ? "+ " + money(g.delta) : "—"}</span>
                <ChevronRight size={15} />
              </Button>
            ))}
          </div>
          {!groups.length && <p className={css.none}>Ce devis est vide. Ajoutez un écart pour commencer.</p>}
          <div className={css.bar}>
            <span>{all.empty} rubriques vides · Les postes à vérifier restent hors projection.</span>
            <Button variant="outline" type="button" onClick={() => choose(axis, "", "empty")}>
              Voir les rubriques <ChevronRight size={14} />
            </Button>
          </div>
        </section>
      ) : (
        <section className={css.panel}>
          <div className={css.bar}>
            <Button variant="outline" type="button" onClick={() => choose(axis)}>
              <ArrowLeft size={15} /> Ensemble
            </Button>
            {selected ? (
              <div className={css.tools}>
                <NativeSelect
                  size="sm"
                  aria-label={dimensions[axis]}
                  value={selected}
                  onChange={(e) => choose(axis, e.target.value)}
                >
                  {groups.map((g) => (
                    <option key={g.label}>{g.label}</option>
                  ))}
                </NativeSelect>
                <NativeSelect
                  size="sm"
                  aria-label={dimensions[opposite]}
                  value={cross}
                  onChange={(e) => {
                    setCross(e.target.value);
                    setFilter("");
                    setSearch("");
                  }}
                >
                  <option value="">{axis === "level" ? "Tous les réseaux" : "Tous les niveaux"}</option>
                  {alternatives.map((g) => (
                    <option key={g.label}>{g.label}</option>
                  ))}
                </NativeSelect>
              </div>
            ) : (
              <h2>{filter === "scenario" ? "Prix à simuler" : "Contrôle du devis"}</h2>
            )}
          </div>
          <div className={css.scope} aria-live="polite">
            <strong>{[selected, cross].filter(Boolean).join(" · ") || "Ensemble du devis"}</strong>
            <span>
              Devis HT <b>{money(scope.base)}</b>
            </span>
            <span>
              Ajout HT <b>{money(scope.delta)}</b>
            </span>
            {scope.adds > 0 && (
              <span>
                Compléments <b>{units(scope.quantities)}</b>
              </span>
            )}
            {scope.unpriced.size > 0 && (
              <span>
                Dont sans PU <b>{units(scope.unpriced)}</b>
              </span>
            )}
          </div>
          <div className={css.bar}>
            <label className={css.query}>
              <Search size={16} />
              <Input
                size="sm"
                aria-label="Rechercher un poste ou un repère"
                value={search}
                placeholder="Poste, réseau, repère…"
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <Button variant="outline" type="button" aria-label="Effacer" onClick={() => setSearch("")}>
                  <X size={15} />
                </Button>
              )}
            </label>
            <NativeSelect
              size="sm"
              value={filter}
              aria-label="État des postes"
              onChange={(e) => setFilter(e.target.value as typeof filter)}
            >
              <option value="">Tous les états</option>
              <option value="scenario">Prix à simuler</option>
              {Object.entries(statuses).map(([v, name]) => (
                <option key={v} value={v}>
                  {name} ({filtered.filter((r) => r.kind === v).length})
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className={css.sub}>
            {shown.length} poste{shown.length > 1 ? "s" : ""} · Le filtre de lignes ne modifie pas les totaux du
            périmètre.
          </div>
          <div className={css.list}>
            <div className={css.labels}>
              <span>Poste et justificatif</span>
              <span>Quantité</span>
              <span>PU HT</span>
              <span>Montant HT</span>
            </div>
            {shown.map((r) => {
              const edit = edits.get(r.id),
                value = simulate(r, edit);
              const invalid = !!edit?.trim() && value === null;
              return (
                <div key={r.id} className={css.line}>
                  <div className={css.lineTitle}>
                    <span className={css.badge} data-kind={r.kind}>
                      {statuses[r.kind]}
                    </span>
                    <small>
                      {r.section} · {r.level} · {r.network}
                    </small>
                    <b>{r.title}</b>
                    <StudyEvidence row={r} plans={file?.plans} />
                    {r.id.startsWith("record:") && reviewable.has(r.section) && (
                      <label className={css.review}>
                        Décision locale
                        <NativeSelect
                          size="sm"
                          value={r.kind}
                          onChange={(e) => classify(r, e.target.value as StudyFile["records"][number]["kind"])}
                        >
                          <option value="check">À vérifier</option>
                          {r.quantity && r.unit && <option value="add">Simuler en complément</option>}
                          <option value="sold">Déjà vendu</option>
                          <option value="excluded">Écarter</option>
                        </NativeSelect>
                      </label>
                    )}
                  </div>
                  <span>{quantity(r.quantity, r.unit)}</span>
                  <div>
                    {editable(r) && r.quantity && r.quantity > 0 ? (
                      <>
                        <Input
                          size="sm"
                          aria-label={"PU simulé " + r.title}
                          inputMode="decimal"
                          maxLength={11}
                          placeholder="À saisir"
                          aria-invalid={invalid}
                          value={edit ?? (r.price ? (r.price / 100).toFixed(2).replace(".", ",") : "")}
                          onChange={(e) => changePrice(r.id, e.target.value)}
                        />
                        {invalid && (
                          <small role="alert" className={css.error}>
                            Vérifiez le PU et le montant.
                          </small>
                        )}
                      </>
                    ) : r.price && r.kind === "priced" ? (
                      money(r.price)
                    ) : (
                      "—"
                    )}
                  </div>
                  <b className={editable(r) ? css.accent : undefined}>
                    {r.kind === "priced" ? money(r.base) : value !== null ? "+ " + money(value) : "—"}
                    {editable(r) && (
                      <small>
                        {value === null
                          ? "En attente"
                          : r.approved && edit === undefined
                            ? "PU validé · relevé"
                            : "Hypothèse"}
                      </small>
                    )}
                  </b>
                </div>
              );
            })}
          </div>
          {!shown.length && <p className={css.none}>Aucun poste pour cette sélection.</p>}
        </section>
      )}
      <footer className={css.context}>
        <span>
          {all.approved > 0 && "¹ Validation indiquée dans le relevé importé. "}Les ajouts sont bruts, hors recalcul
          des remises et arrondis du devis. Exportez le relevé pour conserver vos essais.
        </span>
        {!standalone && <a href={`/dashboard/estimates/${estimate.id}`}>Retour au devis</a>}
      </footer>
    </div>
  );
}
