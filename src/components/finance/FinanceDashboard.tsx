"use client";

import { useState } from "react";
import { saveFinance } from "@/app/dashboard/finance/actions";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { examplePlan } from "@/lib/finance/example";
import { calculate } from "@/lib/finance/metrics";
import { previewExampleNumbers } from "@/lib/finance/numbering";
import type { DocumentNumbers, Plan } from "@/lib/finance/plan";
import type { FinanceData } from "@/lib/finance/server";
import { Cash } from "./Cash";
import { Editor } from "./Editor";
import { Jobs } from "./Jobs";
import { Overview } from "./Overview";
import { Guarantees, Invoices } from "./Receivables";
import { date, muted, tabs, type Edit, type Tab } from "./shared";

export function FinanceDashboard({ data }: { data: FinanceData }) {
  const [live, setLive] = useState(data.initial);
  const [revision, setRevision] = useState(data.revision);
  const [numbers, setNumbers] = useState(data.numbers);
  const [numberError, setNumberError] = useState(false);
  const [updated, setUpdated] = useState(data.updated);
  const [demoNumbers, setDemoNumbers] = useState<DocumentNumbers>({});
  const [example, setExample] = useState<Plan | null>(null);
  const [tab, setTab] = useState<Tab>("overview");
  const [editor, setEditor] = useState<Edit | null>(null);
  const plan = example ?? live;
  const empty =
    !example &&
    live &&
    !live.jobs.length &&
    !live.flows.length &&
    !live.invoices.length &&
    !live.guarantees.length &&
    Object.entries(live.company).every(([key, value]) => key === "day" || value === null);
  const toggleExample = () => {
    setTab("overview");
    const sample = example ? null : examplePlan();
    setDemoNumbers(sample ? previewExampleNumbers(sample) : {});
    setExample(sample);
  };
  async function save(next: Plan) {
    if (example) {
      setDemoNumbers((current) => previewExampleNumbers(next, current));
      setExample(next);
      return;
    }
    const result = await saveFinance(data.tenantId, revision, next).catch(() => null);
    if (!result?.revision)
      throw new Error(result?.error ?? "Enregistrement impossible. Vérifiez la connexion puis réessayez.");
    setRevision(result.revision);
    setUpdated(result.updated);
    setNumberError(!result.numbers);
    setNumbers(result.numbers ?? {});
    setLive(next);
  }
  const header = (
    <>
      <PageHeader
        title="Finance"
        description={
          example
            ? "Atelier Boréal · Données fictives au " + date(example.company.day, true) + " · Sans sauvegarde"
            : [
                data.name,
                live && "Situation au " + date(live.company.day, true),
                updated &&
                  "Modifiée le " +
                    new Date(updated).toLocaleString("fr-FR", {
                      timeZone: "Europe/Paris",
                      dateStyle: "short",
                      timeStyle: "short",
                    }),
              ]
                .filter(Boolean)
                .join(" · ")
        }
        actions={
          <>
            <Button variant="outline" onClick={toggleExample}>
              {example ? "Quitter l’exemple" : "Essayer un exemple"}
            </Button>
            {plan && <Button onClick={() => setEditor({ kind: "company" })}>Données entreprise</Button>}
          </>
        }
      />
      <p className={muted}>
        <strong>Version de travail.</strong> Les calculs restent à valider avant toute décision de gestion.
      </p>
    </>
  );
  if (!plan)
    return (
      <>
        {header}
        <p role="alert">
          La situation financière est indisponible. Rechargez la page pour réessayer. Aucune saisie ne sera
          écrasée.
        </p>
      </>
    );
  const view = {
    numbers: example ? demoNumbers : numbers,
    numbering: !!example || data.numbering,
    plan,
    metrics: calculate(plan),
    edit: setEditor,
  };
  return (
    <div className="min-w-0">
      {header}
      {numberError && !example && (
        <p role="alert">Enregistré. Rechargez la page pour actualiser les numéros de suivi.</p>
      )}
      <Tabs
        key={example ? "example" : "live"}
        value={tab}
        onValueChange={(value) => setTab(value as Tab)}
        className="gap-4"
      >
        <div className="overflow-x-auto border-b border-border pb-1">
          <TabsList aria-label="Rubriques Finance" variant="line" className="min-h-10">
            {Object.entries(tabs).map(([id, title]) => (
              <TabsTrigger key={id} value={id} className="px-2 sm:px-4">
                {title}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <TabsContent value="overview" className="space-y-4">
          {empty && (
            <p className={muted}>
              Commencez par le solde de votre entreprise ou reprenez vos affaires dans Rentabilité. Le bouton
              d’information détaille chaque calcul.
            </p>
          )}
          <Overview {...view} go={setTab} />
        </TabsContent>
        <TabsContent value="jobs" className="space-y-4">
          <Jobs {...view} sources={example ? [] : data.sources} />
        </TabsContent>
        <TabsContent value="cash" className="space-y-4">
          <Cash {...view} />
        </TabsContent>
        <TabsContent value="invoices" className="space-y-4">
          <Invoices {...view} />
        </TabsContent>
        <TabsContent value="guarantees" className="space-y-4">
          <Guarantees {...view} />
        </TabsContent>
      </Tabs>
      {editor && (
        <Editor
          numbers={view.numbers}
          numbering={view.numbering}
          edit={editor}
          plan={plan}
          example={!!example}
          close={() => setEditor(null)}
          save={save}
        />
      )}
    </div>
  );
}
