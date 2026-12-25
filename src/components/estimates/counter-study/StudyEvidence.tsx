import { useId, useState, type FormEvent } from "react";
import { ChevronRight, X } from "lucide-react";
import { statuses, type StudyFile, type StudyRow } from "@/lib/estimates/counter-study";
import css from "./study.module.css";

type RecordInput = StudyFile["records"][number];

export function StudyEvidence({ row, plans }: { row: StudyRow; plans?: StudyFile["plans"] }) {
  const [open, setOpen] = useState(false);
  const [picked, setRef] = useState<string>();
  const ref = picked && row.references?.includes(picked) ? picked : row.references?.[0];
  const plan = open && ref && plans?.find((p) => p.traces.some((t) => t.key === ref));
  const trace = plan && plan.traces.find((t) => t.key === ref);
  const height = plan ? 1000 / (plan.aspect ?? 1.25) : 800;
  return (
    <details className={css.evidence} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <ChevronRight size={14} />
        {row.references?.length ? `${row.references.length} repère${row.references.length > 1 ? "s" : ""} · ` : ""}
        Source et limites
      </summary>
      <div>
        {row.note && <p>{row.note}</p>}
        <small>{row.source}</small>
        {row.references?.length ? (
          <div className={css.refs}>
            {row.references.map((r) => (
              <button type="button" key={r} aria-pressed={ref === r} onClick={() => setRef(r)}>
                {r}
              </button>
            ))}
          </div>
        ) : null}
        {plan && trace && (
          <figure>
            <svg viewBox={"0 0 1000 " + height} role="img" aria-label={plan.name + " · " + ref}>
              <image href={plan.image} width="1000" height={height} preserveAspectRatio="none" />
              {plan.traces
                .filter((t) => row.references?.includes(t.key))
                .map((t) => (
                  <polyline
                    key={t.key}
                    points={t.points.map(([x, y]) => [x * 1000, y * height].join(",")).join(" ")}
                    stroke={t.key === ref ? "#d96a00" : "#1757d7"}
                    vectorEffect="non-scaling-stroke"
                    fill="none"
                    strokeWidth={t.key === ref ? 4 : 2}
                  />
                ))}
            </svg>
            <figcaption>
              {plan.name} · {ref} · {trace.length.toLocaleString("fr-FR", { maximumFractionDigits: 5 })} m
            </figcaption>
          </figure>
        )}
      </div>
    </details>
  );
}

export function NewFinding({
  rows,
  level,
  network,
  add,
  cancel,
}: {
  rows: StudyRow[];
  level: string;
  network: string;
  add: (record: RecordInput) => void;
  cancel: () => void;
}) {
  const id = useId();
  const [error, setError] = useState("");
  const [kind, setKind] = useState<RecordInput["kind"]>("add");
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const get = (k: string) => String(data.get(k) ?? "").trim();
    const quantity = Number(get("quantity").replace(",", "."));
    if ((get("quantity") || get("unit")) && (!Number.isFinite(quantity) || quantity <= 0 || !get("unit"))) {
      setError("Indiquez une quantité positive et son unité.");
      return;
    }
    try {
      add({
        key: get("key"),
        level: get("level"),
        network: get("network"),
        title: get("title"),
        source: get("source"),
        kind,
        quantity: quantity || undefined,
        unit: get("unit") || undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Vérifiez les données du relevé.");
    }
  }
  return (
    <form onSubmit={submit} className={css.panel}>
      <div className={css.bar}>
        <h2>Nouvel écart local</h2>
        <button type="button" onClick={cancel} aria-label="Fermer">
          <X size={17} />
        </button>
      </div>
      <div className={css.form}>
        <label>
          Repère unique
          <input name="key" required maxLength={100} />
        </label>
        <label>
          Traitement
          <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
            {(["add", "sold", "excluded", "check"] as const).map((k) => (
              <option key={k} value={k}>
                {statuses[k]}
              </option>
            ))}
          </select>
        </label>
        {(["level", "network"] as const).map((k) => (
          <label key={k}>
            {k === "level" ? "Niveau" : "Réseau"}
            <input name={k} defaultValue={k === "level" ? level : network} list={id + k} required maxLength={120} />
            <datalist id={id + k}>
              {[...new Set(rows.map((r) => r[k]))].map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </label>
        ))}
        <label>
          Prestation
          <input required name="title" maxLength={400} />
        </label>
        <label>
          Source et limites
          <input required name="source" maxLength={450} />
        </label>
        <label>
          {kind === "add" ? "Quantité supplémentaire" : "Quantité"}
          <input name="quantity" required={kind === "add"} inputMode="decimal" maxLength={14} />
        </label>
        <label>
          Unité
          <input name="unit" required={kind === "add"} maxLength={12} />
        </label>
      </div>
      <div className={css.bar}>
        {error ? (
          <span className={css.error} role="alert">
            {error}
          </span>
        ) : (
          <span>Seuls les compléments alimentent la simulation.</span>
        )}
        <button className={css.primary} type="submit">
          Ajouter au relevé
        </button>
      </div>
    </form>
  );
}
