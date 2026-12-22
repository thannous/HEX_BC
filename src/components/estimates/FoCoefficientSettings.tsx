"use client";

import { useEffect, useMemo, useState } from "react";
import {
  readFoCoefficientSettings,
  saveFoCoefficientSettings,
  type FoCoefficientChange,
} from "@/app/dashboard/_actions/fo-coefficients";
import { useUserContext } from "@/lib/auth/user-context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { PageSection } from "@/components/layout/page-section";
import { KFO_HELP } from "@/lib/estimates/unified-kfo";
import { parseKfoDraft } from "@/lib/estimates/editor-values";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { cn } from "@/lib/utils";
import { plural } from "@/lib/text/plural";
import { actionErrorMessage } from "@/lib/http/action-refusal";

type Settings = Awaited<ReturnType<typeof readFoCoefficientSettings>>;
type Row = Settings["rows"][number];
type Scope = FoCoefficientChange["scope"];
type Cell = {
  text: string;
  /** Value the cell holds once saved: the stored one while the text is invalid. */
  value: number | null;
  invalid: boolean;
  changed: boolean;
};

const INVALID_MESSAGE =
  "Saisissez un coefficient positif ou nul, avec six décimales au maximum. La base entreprise est obligatoire.";

function draftKey(scope: Scope, supplyTypeId: string) {
  return `${scope}:${supplyTypeId}`;
}

function readCell(
  drafts: Record<string, string>,
  row: Row,
  scope: Scope,
): Cell {
  const stored = row[scope];
  const draft = drafts[draftKey(scope, row.id)];
  if (draft === undefined)
    return {
      text: formatDecimalInput(stored),
      value: stored,
      invalid: false,
      changed: false,
    };
  const trimmed = draft.trim();
  const parsed = trimmed === "" ? null : parseKfoDraft(trimmed);
  const invalid =
    (trimmed !== "" && parsed === null) ||
    (scope === "company" && parsed === null);
  return {
    text: draft,
    value: invalid ? stored : parsed,
    invalid,
    changed: !invalid && parsed !== stored,
  };
}

// Going back can restore the same route payload. Read again before showing it.
const visited = new WeakSet<Settings>();

type Props = {
  owner: (Settings["owner"] & { isAdmin: boolean }) | null;
  initial: Settings | null;
};

export function FoCoefficientSettings({ owner, initial }: Props) {
  const { profile } = useUserContext();
  const seed = useMemo(() => initial && !visited.has(initial) ? initial : null, [initial]);
  const [settings, setSettings] = useState(seed);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  useEffect(() => {
    // Mark refresh payloads too. They can be restored long after an edit was saved.
    if (initial) visited.add(initial);
    if (settings || !owner) return;

    let active = true;
    const recovery = seed ? Promise.resolve(seed) : readFoCoefficientSettings(owner);
    recovery.then((value) => {
      if (active) {
        setSettings(value);
        setMessage("");
      }
    }).catch(() => {
      if (active) setMessage("Impossible de charger les coefficients fourniture.");
    });
    return () => {
      active = false;
    };
  }, [settings, owner, initial, seed]);

  // A refresh may lose the table read. The page identity still guards the local draft.
  if (!owner || owner.userId !== profile?.id || owner.tenantId !== profile.tenant_id ||
    owner.isAdmin !== (profile.tenant_role === "admin") ||
    [settings, initial].some((snapshot) => snapshot && (
      snapshot.owner.userId !== owner.userId || snapshot.owner.tenantId !== owner.tenantId ||
      snapshot.canManageCompany !== owner.isAdmin
    ))) {
    return <p role="alert">Votre compte ou votre entreprise a changé. Rechargez la page.</p>;
  }

  const rows = settings?.rows ?? [];
  const canManageCompany = settings?.canManageCompany ?? false;
  const scopes: Scope[] = canManageCompany
    ? ["company", "transport", "personal"]
    : ["personal"];
  const changes: FoCoefficientChange[] = [];
  let invalidCount = 0;
  for (const row of rows) {
    for (const scope of scopes) {
      const cell = readCell(drafts, row, scope);
      if (cell.invalid) invalidCount += 1;
      else if (cell.changed)
        changes.push({
          supplyTypeId: row.id,
          scope,
          coefficient: cell.value,
        });
    }
  }
  const unsaved = changes.length + invalidCount;

  function edit(scope: Scope, supplyTypeId: string, text: string) {
    setDrafts((current) => ({
      ...current,
      [draftKey(scope, supplyTypeId)]: text,
    }));
    setMessage("");
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || pending || unsaved === 0) return;
    if (invalidCount > 0) {
      setMessage("Corrigez les valeurs signalées avant d’enregistrer.");
      return;
    }
    setPending(true);
    setMessage("");
    try {
      setSettings(await saveFoCoefficientSettings(changes, settings.owner));
      setDrafts({});
      setMessage(
        `${changes.length > 1 ? "Coefficients enregistrés" : "Coefficient enregistré"}. Les choix manuels des lignes sont conservés.`,
      );
    } catch (error) {
      setMessage(
        actionErrorMessage(error, "Enregistrement impossible."),
      );
      // Part of the changes may be stored: show them, the drafts keep the rest for a retry.
      await readFoCoefficientSettings(settings.owner)
        .then(setSettings)
        .catch(() => undefined);
    } finally {
      setPending(false);
    }
  }

  function cancel() {
    setDrafts({});
    setMessage("");
  }

  return (
    <PageSection
      title="Coefficients fourniture K FO"
      className="mb-6"
      flush
      actions={
        <>
          <p className="hidden items-center gap-1 text-xs text-muted-foreground md:flex">
            <span>Priorité :</span>
            <Badge variant="outline" size="sm">
              Ligne
            </Badge>
            <span aria-hidden="true">›</span>
            <Badge variant="outline" size="sm">
              Ma préférence
            </Badge>
            <span aria-hidden="true">›</span>
            <Badge variant="outline" size="sm">
              Base entreprise
            </Badge>
          </p>
          <InfoPopover
            label="À quoi sert le coefficient fourniture ?"
            title="Coefficient fourniture K FO"
          >
            <p>{KFO_HELP}</p>
            <p>
              Le K FO de base affiché reprend votre préférence si elle est
              renseignée, puis la base entreprise. Une modification sur la
              ligne du devis reste prioritaire.
            </p>
            <p>
              Pour un prix transport compris, le réglage Transport compris
              remplace la base entreprise s’il est renseigné. Votre préférence
              reste prioritaire.
            </p>
          </InfoPopover>
        </>
      }
    >
      <form onSubmit={(event) => void save(event)} noValidate>
        {settings === null ? (
          <p className="p-4 text-sm text-muted-foreground sm:p-6">
            {message ? "" : "Chargement des coefficients…"}
          </p>
        ) : rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground sm:p-6">
            Aucune famille de fourniture.
          </p>
        ) : (
          <table className="w-full table-fixed border-collapse text-sm tabular-nums sm:table-auto">
            <thead>
              <tr className="border-b border-border bg-surface-subtle text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <th scope="col" className="px-cell-x py-cell-y sm:px-cell-edge">
                  Famille de fourniture
                </th>
                <th scope="col" className="w-[3.75rem] px-cell-x py-cell-y text-right sm:w-auto">
                  <span className="sm:hidden">Base</span>
                  <span className="hidden sm:inline">Base entreprise</span>
                </th>
                <th scope="col" className="w-[3.75rem] px-cell-x py-cell-y text-right sm:w-auto">
                  <span className="sm:hidden" aria-hidden="true">Port</span>
                  <span className="sr-only sm:not-sr-only">Transport compris</span>
                </th>
                <th scope="col" className="w-[3.75rem] px-cell-x py-cell-y text-right sm:w-auto">
                  <span className="sm:hidden">Ma préf.</span>
                  <span className="hidden sm:inline">Ma préférence</span>
                </th>
                <th
                  scope="col"
                  className="hidden px-cell-x py-cell-y text-right sm:table-cell sm:px-cell-edge"
                >
                  K FO de base
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const company = readCell(drafts, row, "company");
                const personal = readCell(drafts, row, "personal");
                const transport = readCell(drafts, row, "transport");
                const rowChanged =
                  (canManageCompany && (company.changed || company.invalid || transport.changed || transport.invalid)) ||
                  personal.changed ||
                  personal.invalid;
                const applied = personal.value ?? company.value;
                const mine = personal.value !== null;
                const source = (
                  <Badge variant={mine ? "info" : "neutral"} size="sm">
                    {mine ? "Ma préférence" : "Entreprise"}
                  </Badge>
                );
                return (
                  <tr
                    key={row.id}
                    className={cn(
                      "border-b border-border-subtle last:border-b-0",
                      rowChanged && "shadow-[inset_3px_0_0_var(--info)]",
                    )}
                  >
                    <th
                      scope="row"
                      className="break-words px-cell-x py-cell-y text-left font-medium sm:px-cell-edge"
                    >
                      {row.name}
                      <span className="mt-1 block text-xs font-normal text-muted-foreground sm:hidden">
                        K FO de base {formatDecimalInput(applied)} ·{" "}
                        {mine ? "ma préférence" : "entreprise"}
                      </span>
                    </th>
                    <td className="px-cell-x py-cell-y text-right">
                      {canManageCompany ? (
                        <Input
                          size="sm"
                          aria-label={`Base entreprise — ${row.name}`}
                          aria-invalid={company.invalid || undefined}
                          aria-describedby={
                            company.invalid ? "kfo-invalid-hint" : undefined
                          }
                          inputMode="decimal"
                          autoComplete="off"
                          value={company.text}
                          readOnly={pending}
                          onChange={(event) =>
                            edit("company", row.id, event.target.value)
                          }
                          className="ml-auto w-full min-w-0 px-1 text-right sm:w-24 sm:px-2"
                        />
                      ) : (
                        formatDecimalInput(row.company)
                      )}
                    </td>
                    <td className="px-cell-x py-cell-y text-right">
                      {canManageCompany ? (
                        <Input size="sm" aria-label={`Transport compris — ${row.name}`} aria-invalid={transport.invalid || undefined}
                          inputMode="decimal" autoComplete="off" placeholder="Base" value={transport.text}
                          readOnly={pending} onChange={(event) => edit("transport", row.id, event.target.value)}
                          className="ml-auto w-full min-w-0 px-1 text-right sm:w-24 sm:px-2" />
                      ) : formatDecimalInput(row.transport ?? row.company)}
                    </td>
                    <td className="px-cell-x py-cell-y text-right">
                      <Input
                        size="sm"
                        aria-label={`Ma préférence — ${row.name}`}
                        aria-invalid={personal.invalid || undefined}
                        aria-describedby={
                          personal.invalid ? "kfo-invalid-hint" : undefined
                        }
                        inputMode="decimal"
                        autoComplete="off"
                        value={personal.text}
                        readOnly={pending}
                        placeholder={formatDecimalInput(company.value)}
                        onChange={(event) =>
                          edit("personal", row.id, event.target.value)
                        }
                        className="ml-auto w-full min-w-0 px-1 text-right sm:w-24 sm:px-2"
                      />
                    </td>
                    <td className="hidden px-cell-x py-cell-y text-right sm:table-cell sm:px-cell-edge">
                      <span className="inline-flex items-center gap-2 font-semibold">
                        {formatDecimalInput(applied)}
                        {source}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {unsaved > 0 ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-info/30 bg-info-light/50 px-card py-2 text-sm">
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-full bg-info"
            />
            <div className="mr-auto min-w-0">
              <span>
                {plural(unsaved, "modification")} non{" "}
                {unsaved > 1 ? "enregistrées" : "enregistrée"}
              </span>
              {invalidCount > 0 ? (
                <span
                  id="kfo-invalid-hint"
                  className="block text-xs text-danger"
                >
                  {INVALID_MESSAGE}
                </span>
              ) : null}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={cancel}
              disabled={pending}
            >
              Annuler
            </Button>
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Enregistrement…" : "Enregistrer"}
            </Button>
          </div>
        ) : null}
        <p
          role="status"
          className={cn(
            "px-4 text-sm sm:px-6",
            message && "border-t border-border-subtle py-2",
          )}
        >
          {message}
        </p>
      </form>
    </PageSection>
  );
}
