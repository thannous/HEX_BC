"use client";

import { useId, useState, useTransition, type FormEvent } from "react";

import { saveTenantCataloguePolicy } from "@/app/dashboard/_actions/tenant-catalogue-policy";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type CatalogueRightsAdminClientProps = {
  initialEngineersCanEditShared: boolean;
};

const CHOICES = [
  {
    value: false,
    testId: "catalogue-rights-own-only",
    label: "Leurs ajouts seulement",
  },
  {
    value: true,
    testId: "catalogue-rights-shared",
    label: "Toute la base commune",
  },
] as const;

/**
 * TI-689: one setting per company. Administrators always write the whole catalogue, and validating a reference
 * price stays theirs whatever the choice.
 */
export function CatalogueRightsAdminClient({ initialEngineersCanEditShared }: Readonly<CatalogueRightsAdminClientProps>) {
  const groupId = useId();
  const [saved, setSaved] = useState(initialEngineersCanEditShared);
  const [choice, setChoice] = useState(initialEngineersCanEditShared);
  const [status, setStatus] = useState<{ kind: "success" | "danger"; message: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setStatus(null);
    startTransition(async () => {
      const result = await saveTenantCataloguePolicy({ engineersCanEditShared: choice });
      if (!result.ok) {
        setStatus({ kind: "danger", message: result.message });
        return;
      }
      setSaved(result.engineersCanEditShared);
      setChoice(result.engineersCanEditShared);
      setStatus({ kind: "success", message: "Réglage enregistré." });
    });
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Droits du catalogue" },
        ]}
        title="Droits du catalogue"
      />

      <div className="flex max-w-4xl flex-col gap-4">
        {status ? <Alert variant={status.kind}>{status.message}</Alert> : null}

        <form
          noValidate
          onSubmit={handleSubmit}
          data-slot="card" className="flex min-w-0 flex-col gap-4 rounded-card border border-border bg-surface p-card"
        >
          <fieldset className="flex min-w-0 flex-col" disabled={isPending}>
            <legend id={`${groupId}-legend`} className="mb-2 text-lg leading-snug font-semibold text-foreground">
              Les ingénieurs modifient et suppriment
            </legend>
            {CHOICES.map((option) => {
              const inputId = `${groupId}-${option.value ? "shared" : "own"}`;
              return (
                <label
                  key={inputId}
                  htmlFor={inputId}
                  className="flex min-h-11 cursor-pointer items-start gap-4 border-t border-border-subtle py-4 first-of-type:border-t-0 last-of-type:pb-0"
                >
                  <input
                    id={inputId}
                    type="radio"
                    name={`${groupId}-choice`}
                    data-testid={option.testId}
                    checked={choice === option.value}
                    onChange={() => {
                      setChoice(option.value);
                      setStatus(null);
                    }}
                  />
                  <span className="min-w-0 text-sm font-medium text-foreground">{option.label}</span>
                </label>
              );
            })}
          </fieldset>
          <p className="text-sm text-muted-foreground">
            Dans les deux cas, seuls les administrateurs valident un prix de référence.
          </p>
          <div>
            <Button
              type="submit"
              className="w-full sm:w-auto"
              disabled={isPending || choice === saved}
            >
              {isPending ? "Enregistrement…" : "Enregistrer le réglage"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
