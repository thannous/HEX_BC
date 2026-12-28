import Image from "next/image";
import { useEffect, useRef, useState } from "react";
import {
  usePlanNavigation,
  PlanNavigationControls,
  planViewportClass,
} from "@/components/plan-traces/PlanNavigation";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { tableKind, tablePosition, type TableSource } from "@/lib/affaires/workbook-analysis";
import type { OfficePreview, SheetPreview } from "@/lib/affaires/dce-preview";

function Loading() {
  return (
    <p role="status" className="m-auto p-4 text-muted-foreground">
      Ouverture de la pièce…
    </p>
  );
}

function Failure({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="m-auto space-y-4 p-6 text-center">
      <p role="alert">{message}</p>
      <Button type="button" variant="outline" onClick={retry}>
        Réessayer
      </Button>
    </div>
  );
}

export function ImageView({ url, name }: { url: string; name: string }) {
  const [zoom, setZoom] = useState(1);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const navigation = usePlanNavigation({ frame, sheet, zoom, setZoom, max: 5, disabled: !ready || failed });
  if (failed)
    return (
      <Failure
        message="Impossible d'afficher cette image. L'original reste disponible."
        retry={() => {
          setReady(false);
          setFailed(false);
        }}
      />
    );
  return (
    <>
      <div className="flex items-center justify-center gap-2 border-b border-border bg-surface py-1">
        <PlanNavigationControls navigation={navigation} label="l'image" adjust="Ajuster à la fenêtre" />
      </div>
      <div
        ref={frame}
        {...navigation.viewport}
        className={planViewportClass + " relative min-h-0 flex-1"}
        role="region"
        aria-label="Aperçu de l'image"
      >
        {!ready && (
          <div className="absolute inset-0 flex">
            <Loading />
          </div>
        )}
        <div
          ref={sheet}
          className="relative mx-auto"
          style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}
        >
          <Image
            key={url}
            alt={name}
            src={url}
            unoptimized
            draggable={false}
            fill
            loading="eager"
            className="object-contain"
            onLoad={() => setReady(true)}
            onError={() => setFailed(true)}
          />
        </div>
      </div>
    </>
  );
}

function Grid({ data, sheet, header }: { data: SheetPreview; sheet: number; header?: number }) {
  const target = data.rows.findIndex((r) => r.number === header);
  const [page, setPage] = useState(() => Math.max(0, Math.floor(target / 60)));
  const marked = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    const row = marked.current;
    const region = row?.closest('[role="region"]');
    if (row && region) region.scrollTop = Math.max(0, row.offsetTop - 48);
  }, [page, header]);
  const start = page * 60;
  const lines = data.rows.slice(start, start + 60);
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-1 px-4 py-1 text-xs text-muted-foreground">
        <span>Valeurs enregistrées - Lignes et colonnes vides masquées</span>
        {data.rows.length > 60 && (
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!page}
              onClick={() => setPage(page - 1)}
            >
              Précédent
            </Button>
            <span>
              {start + 1} à {start + lines.length} sur {data.rows.length}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={start + 60 >= data.rows.length}
              onClick={() => setPage(page + 1)}
            >
              Suivant
            </Button>
          </div>
        )}
      </div>
      {lines.length ? (
        <div
          key={page}
          className="min-h-0 flex-1 overflow-auto border-t border-border bg-surface"
          role="region"
          aria-label="Aperçu du classeur"
          tabIndex={0}
        >
          <table className="min-w-full border-separate border-spacing-0 text-left text-sm tabular-nums">
            <caption className="sr-only">{data.sheets[sheet]}</caption>
            <thead className="sticky top-0 z-10 bg-surface-subtle text-center text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="sticky left-0 bg-surface-subtle px-2 py-2">
                  N°
                </th>
                {data.columns.map((c) => (
                  <th key={c} scope="col" className="min-w-24 border-l border-border py-2">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {lines.map((r) => (
                <tr
                  key={r.number}
                  ref={r.number === header ? marked : undefined}
                  className={
                    r.number === header
                      ? "bg-primary/10 align-top font-semibold"
                      : "align-top even:bg-surface-subtle hover:bg-primary/5"
                  }
                >
                  <th
                    scope="row"
                    className="sticky left-0 border-t border-border bg-surface-subtle px-2 py-2 text-right text-xs text-muted-foreground"
                  >
                    {r.number}
                  </th>
                  {data.columns.map((c) => (
                    <td
                      key={c}
                      className="max-w-96 min-w-24 border-t border-l border-border px-2 py-2 wrap-anywhere whitespace-pre-wrap"
                    >
                      {r.cells[c]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="m-auto p-4">Aucune cellule lisible dans cette feuille.</p>
      )}
    </>
  );
}

export function OfficeView({ url, tables = [], initialSheet = 0 }: {
  url: string; tables?: TableSource[]; initialSheet?: number;
}) {
  const [sheet, setSheet] = useState(initialSheet);
  const [focus, setFocus] = useState<number | null>(null);
  function show(next: number, table: number | null) {
    setFocus(table);
    if (next === sheet) return;
    setError("");
    setData(null);
    setSheet(next);
  }
  const [attempt, setAttempt] = useState(0);
  const [names, setNames] = useState<string[]>([]);
  const [data, setData] = useState<OfficePreview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void fetch(url + (url.includes("?") ? "&" : "?") + "preview=office&sheet=" + sheet, {
      headers: { "X-MergeOne-DCE": "1" },
      cache: "no-store",
      signal: abort.signal,
    })
      .then(async (res) => {
        const result = await res.json().catch(() => null);
        if (abort.signal.aborted) return;
        if (!res.ok || !result?.ok) {
          setError(result?.error?.message || "Impossible de lire ce document.");
          return;
        }
        const value: OfficePreview = result.data;
        if (value.kind === "excel") setNames(value.sheets);
        setData(value);
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("La lecture a été interrompue.");
      });
    return () => abort.abort();
  }, [url, sheet, attempt]);
  return (
    <>
      {tables.length > 0 && (
        <label className="flex items-center gap-2 bg-surface px-4 pt-2">
          Tableau
          <NativeSelect
            size="sm"
            aria-label="Aller au tableau"
            value={focus ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              if (value) show(tables[Number(value)].sheet, Number(value));
              else setFocus(null);
            }}
          >
            <option value="">Aller au tableau…</option>
            {tables.map((table, i) => (
              <option key={i} value={i}>
                {tableKind(table)} - {tablePosition(table)}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {!!names.length && (
        <label className="flex items-center gap-2 bg-surface px-4 py-2">
          Feuille
          <NativeSelect size="sm" value={sheet} onChange={(event) => show(Number(event.target.value), null)}>
            {names.map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </NativeSelect>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            {sheet + 1} / {names.length}
          </span>
        </label>
      )}
      {data?.truncated && (
        <p role="status" className="bg-warning-subtle px-4 py-2 text-sm text-warning">
          Aperçu partiel. Téléchargez l&apos;original pour consulter la suite.
        </p>
      )}
      {error ? (
        <Failure
          message={error}
          retry={() => {
            setError("");
            setAttempt(attempt + 1);
          }}
        />
      ) : !data ? (
        <Loading />
      ) : data.kind === "excel" ? (
        <Grid
          key={sheet + ":" + focus}
          data={data}
          sheet={sheet}
          header={focus === null ? undefined : tables[focus]?.header}
        />
      ) : (
        <>
          <p className="px-4 py-2 text-xs text-muted-foreground">
            Texte du document Word - Images et mise en page non reproduites
          </p>
          <div className="flex-1 overflow-auto px-2 pb-4" role="region" aria-label="Aperçu Word" tabIndex={0}>
            <article className="mx-auto max-w-3xl rounded-card border border-border bg-surface p-6 text-base leading-relaxed wrap-anywhere whitespace-pre-wrap sm:p-12">
              {data.text}
            </article>
          </div>
        </>
      )}
    </>
  );
}
