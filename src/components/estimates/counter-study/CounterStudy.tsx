"use client";

import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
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
import { useAutoSaveNavigationGuard } from "@/hooks/useAutoSaveNavigationGuard";
import { downloadBlob } from "@/lib/browser-download";
import { formatCurrency } from "@/lib/money";
import { foldText } from "@/lib/text/fold";
import {
  groupRows,
  parseStudyFile,
  statuses,
  studyRows,
  summarize,
  unitPrice,
  type StudyEstimate,
  type StudyFile,
  type StudyKind,
  type StudyRow,
} from "@/lib/estimates/counter-study";
import { NewFinding } from "./StudyEvidence";
import { editable, quantity, StudyLine } from "./StudyLine";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import css from "./study.module.css";

const dimensions = { level: "Par niveau", network: "Par réseau" } as const;
type Axis = keyof typeof dimensions;
function units(quantities: Map<string, number>) {
  return Array.from(quantities, ([u, q]) => quantity(q, u)).join(" - ");
}

type Props = { estimate: StudyEstimate; initialFile?: StudyFile };

export function CounterStudy({ estimate, initialFile }: Props) {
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
  // Prices, decisions and findings only live here until exported. Every change replaces the
  // file or the map, so their identity tells what the last loaded or exported file holds.
  const [saved, setSaved] = useState({ file, edits });
  const dirty = file !== saved.file || edits !== saved.edits;
  const router = useRouter();
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useAutoSaveNavigationGuard({
    enabled: dirty,
    hasPendingChanges: dirty,
    isSaving: false,
    onBeforeNavigation: async () => window.confirm("Quitter la contre-étude sans exporter vos essais ?"),
    onNavigate: (href) => router.push(href),
    onBlockedNavigation: () => {},
  });
  const rows = useMemo(() => studyRows(estimate, file), [estimate, file]);
  const all = useMemo(() => summarize(rows, edits), [rows, edits]);
  const opposite = axis === "level" ? "network" : "level";
  const groups = useMemo(() => groupRows(rows, axis, edits), [rows, axis, edits]);
  const group = groups.find((g) => g.label === selected);
  const scoped = group?.items ?? rows;
  const alternatives = groupRows(scoped, opposite, edits);
  const filtered = cross ? scoped.filter((r) => r[opposite] === cross) : scoped;
  const scope = summarize(filtered, edits);
  const query = foldText(search.trim());
  const shown = filtered.filter(
    (r) =>
      (filter === "scenario" ? editable(r) : !filter || r.kind === filter) &&
      (!query ||
        foldText(
          [r.title, r.level, r.network, r.section, r.note, r.source, ...(r.references ?? [])].join(" "),
        ).includes(query)),
  );
  const money = (cents: number) => formatCurrency(cents, estimate.currency);
  const detail = !!(selected || filter || query);
  const max = groups.reduce((value, g) => Math.max(value, g.base), 1);
  const reviewable = new Set(file?.records.filter((r) => r.reviewed || r.kind === "check").map((r) => r.key));
  const classify = useCallback(
    (row: StudyRow, kind: StudyFile["records"][number]["kind"]) => {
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
    },
    [file, filter],
  );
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
      if (dirty && !window.confirm("Remplacer le relevé et vos essais non exportés ?")) return;
      const blank = new Map<string, string>();
      setFile(next);
      setEdits(blank);
      setSaved({ file: next, edits: blank });
      choose("level");
    } catch (err) {
      setError(
        err instanceof Error && !(err instanceof SyntaxError) ? err.message : "Impossible de lire ce relevé JSON.",
      );
    } finally {
      setLoading(false);
    }
  }
  const header = { versionId: estimate.id, revision: estimate.revision, currency: estimate.currency };
  function exportFile() {
    const lines = rows
      .filter((row) => !row.id.startsWith("record:"))
      .map((row) => ({
        id: row.id,
        level: row.level,
        network: row.network,
        source: row.source.slice(0, 500),
        note: row.note,
        references: row.references,
        price: editable(row) ? (unitPrice(row, edits.get(row.id)) ?? undefined) : undefined,
        approved: edits.has(row.id) ? undefined : row.approved,
      }));
    const records = (file?.records ?? []).map((r) => {
      const edit = edits.get("record:" + r.key);
      return edit === undefined ? r : { ...r, price: unitPrice({ price: null }, edit) ?? undefined };
    });
    const next = {
      ...header,
      title: file?.title ?? "Relevé de contre-étude",
      lines,
      records,
      plans: file?.plans,
      soldReference: file?.soldReference,
    };
    try {
      const blob = new Blob([JSON.stringify(parseStudyFile(next, estimate))], { type: "application/json" });
      if (blob.size > 12 * 1024 * 1024) throw new Error();
      downloadBlob(blob, "contre-etude-r" + estimate.revision + ".json");
      setSaved({ file, edits });
    } catch {
      setError("Relevé trop volumineux ou incomplet. Vérifiez les données avant l'export.");
    }
  }
  const changePrice = useCallback((id: string, value: string) => {
    setEdits((current) => {
      const next = new Map(current);
      next.set(id, value);
      return next;
    });
  }, []);
  function add(record: StudyFile["records"][number]) {
    const next = parseStudyFile(
      { ...header, title: "Relevé local", lines: [], ...file, records: [...(file?.records ?? []), record] },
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
            {estimate.name} <span>-</span> r{estimate.revision}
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
            {all.priced} lignes chiffrées - {all.missing} sans prix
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
                {money(all.approved)} validés¹ - {money(all.delta - all.approved)} estimés
              </>
            ) : (
              <>
                {all.adds} compléments - {all.open} points à vérifier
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
            Sans PU simulé - {all.pendingMissing} au devis + {all.pending - all.pendingMissing} en complément
          </small>
        </div>
      </section>
      <div className={css.context}>
        <span>
          {file?.title ??
            "Classement indicatif d'après les libellés. Chargez un relevé pour rapprocher les métrés."}
        </span>
        <span>
          <LockKeyhole size={13} /> Simulation locale - devis inchangé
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
            Vendu - {file?.soldReference ?? "Périmètre"}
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
                      {g.adds || g.priced || g.missing ? " - partiel" : ""}
                    </small>
                  )}
                </span>
                <span>
                  {money(g.base)}
                  <i style={{ width: Math.max(0, (100 * g.base) / max) + "%" }} />
                </span>
                <span data-warn={g.missing > 0}>{g.missing || "-"}</span>
                <span>{g.adds ? units(g.quantities) : "-"}</span>
                <span>{g.empty || "-"}</span>
                <span>{g.open || "-"}</span>
                <span className={css.accent}>{g.delta ? "+ " + money(g.delta) : "-"}</span>
                <ChevronRight size={15} />
              </Button>
            ))}
          </div>
          {!groups.length && <p className={css.none}>Ce devis est vide. Ajoutez un écart pour commencer.</p>}
          <div className={css.bar}>
            <span>{all.empty} rubriques vides - Les postes à vérifier restent hors projection.</span>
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
            <strong>{[selected, cross].filter(Boolean).join(" - ") || "Ensemble du devis"}</strong>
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
            {shown.length} poste{shown.length > 1 ? "s" : ""} - Le filtre de lignes ne modifie pas les totaux du
            périmètre.
          </div>
          <div className={css.list}>
            <div className={css.labels}>
              <span>Poste et justificatif</span>
              <span>Quantité</span>
              <span>PU HT</span>
              <span>Montant HT</span>
            </div>
            {shown.map((r) => (
              <StudyLine
                key={r.id}
                row={r}
                edit={edits.get(r.id)}
                plans={file?.plans}
                reviewable={r.id.startsWith("record:") && reviewable.has(r.section)}
                currency={estimate.currency}
                classify={classify}
                changePrice={changePrice}
              />
            ))}
          </div>
          {!shown.length && <p className={css.none}>Aucun poste pour cette sélection.</p>}
        </section>
      )}
      <footer className={css.context}>
        <span>
          {all.approved > 0 && "¹ Validation indiquée dans le relevé importé. "}Les ajouts sont bruts, hors recalcul
          des remises et arrondis du devis. Exportez le relevé pour conserver vos essais.
        </span>
        <a href={`/dashboard/estimates/${estimate.id}`}>Retour au devis</a>
      </footer>
    </div>
  );
}
