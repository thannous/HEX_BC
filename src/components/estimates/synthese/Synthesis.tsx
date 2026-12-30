"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { ArrowUpRight, ClipboardCheck, PencilIcon, Printer, RefreshCw, Sparkles } from "lucide-react";
import { missingPricesLabel } from "@/components/affaires/missing-prices";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { useAssistantScreen, useDashboardAssistant } from "@/components/assistant/dock-context";
import { EstimateTaxRateIssues } from "@/components/estimates/EstimateTaxRateIssues";
import { plural } from "@/lib/text/plural";
import type { TaxRateIssue } from "@/lib/estimates/v3-tax-policy";
import { EstimateGateDetails } from "@/components/estimates/EstimateSendGatingDialog";
import type { EstimateSynthesis } from "@/lib/estimates/estimate-synthesis";
import { sendControlLineIds, type SendBlockerLine } from "@/lib/estimates/send-blockers";
import type { EstimateSendGatingFlag as Flag } from "@/lib/estimates/version-lifecycle-client";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { Breakdown, number } from "./Breakdown";
import { Workload } from "./Workload";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import styles from "./synthesis.module.css";

const Review = dynamic(() => import("@/components/estimates/review/BeforeSendReview").then(m => m.BeforeSendReview),
  { loading: () => <p role="status">Ouverture de la revue…</p> });

type Props = {
  versionId: string;
  versionNumber: number;
  projectId: string;
  projectName: string;
  customer?: string | null;
  reference?: string | null;
  preliminary: boolean;
  currency: SupportedEstimateCurrency | null;
  total: number;
  summary: EstimateSynthesis | null;
  lines: SendBlockerLine[];
  taxIssues?: TaxRateIssue[];
  checks: { blocking: Flag[]; warnings: Flag[] } | null;
  review: { owner: { userId: string; tenantId: string }; token: string; assistant: boolean } | null;
  children: ReactNode;
};

// Collapse only a single unambiguous approval rule. Mixed violations keep
// every remedy and detail from the editor's send control.
function approvalReason(flags: Flag[], currency: Props["currency"]) {
  const flag = flags[0];
  if (flags.length !== 1 || flag.key !== "rule_violation") return null;
  const rules = flag.details?.violations;
  const unavailable = flag.details?.unavailable_signals;
  if (!Array.isArray(rules) || rules.length !== 1 || (Array.isArray(unavailable) && unavailable.length)) return null;
  const rule = rules[0];
  if (rule?.rule_type !== "require_approval") return null;
  if (currency && rule.metric_key === "total_ht_cents" && Number.isSafeInteger(rule.actual_value)
      && Number.isSafeInteger(rule.threshold_value) && rule.actual_value > rule.threshold_value) {
    const status = rule.approval_status === "pending" ? " Une demande est déjà en attente."
      : rule.approval_status === "rejected" ? " La dernière demande a été refusée." : "";
    return `Le montant de ${formatCurrency(rule.actual_value, currency)} HT dépasse le seuil de validation de ${formatCurrency(rule.threshold_value, currency)}.${status}`;
  }
  return typeof rule.message === "string" ? rule.message.trim() : null;
}

function Controls({ versionId, projectId, checks, lines, review, currency, taxIssues = [] }: Props) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const refresh = () => startRefresh(() => router.refresh());
  const base = "/dashboard/estimates/" + versionId;
  const [open, setOpen] = useState(false);
  const assistant = useDashboardAssistant();
  useAssistantScreen(review?.assistant ? { projectId, screen: { screen: "estimate_editor", versionId } } : null);
  const reason = approvalReason(checks?.blocking ?? [], currency);
  const blocked = !!checks?.blocking.length || taxIssues.length > 0;
  // As many points as the estimate's page and the editor count: the lines each one touches stay beside it.
  const points = (checks?.blocking.length ?? 0) + (taxIssues.length > 0 ? 1 : 0);
  const details = (flags: Flag[], untitled = false) => <EstimateGateDetails flags={flags} untitled={untitled} versionId={versionId}
    projectId={projectId} lines={lines} refresh={refresh} navigation={{
      validationShown: true,
      onOpenSettings: section => router.push(base + "/edit?openSettings=" + section),
      onOpenVersionZero: () => router.push(base + "/edit?openVersionZero=1"),
    }}/>;

  return <div className={styles.stack}>
    <section className={styles.card}>
      <div className={styles.row}>
        <h2>{!checks ? "Contrôles indisponibles" : !taxIssues.length && reason ? "Approbation interne requise"
          : blocked ? "Envoi bloqué" : "Aucun blocage détecté"}</h2>
        {points > 0 ? <Badge variant="danger">{plural(points, "point bloquant", "points bloquants")}</Badge> : null}
      </div>
      {!checks && <p role="alert">Impossible de confirmer les contrôles de cette version.</p>}
      <EstimateTaxRateIssues versionId={versionId} issues={taxIssues}/>
      {reason && <p>{reason}</p>}
      {!!checks?.blocking.length && !reason && details(checks.blocking)}
      <div className={styles.actions}>
        <Link prefetch={false} href={base + "#approval"} className={buttonVariants({ variant: "primary" })}>
          <ClipboardCheck aria-hidden="true"/>Ouvrir la validation
        </Link>
        <Button variant="outline" type="button" onClick={refresh} disabled={refreshing}
          leftIcon={<RefreshCw aria-hidden="true"/>}>
          {refreshing ? "Actualisation…" : "Actualiser"}
        </Button>
      </div>
    </section>
    {!!checks?.warnings.length && <section className={styles.card}>
      <div className={styles.row}><h2>Points à vérifier</h2><Badge variant="warning">Non bloquants</Badge></div>
      <div className={styles.folds}>
        {checks.warnings.map(flag => {
          const mo = flag.key === "labor_split_incomplete";
          const docs = flag.key === "missing_pieces_pending";
          return <Disclosure key={flag.key}
            count={plural(flag.count, docs ? "pièce" : mo || sendControlLineIds(flag, versionId).length ? "ligne" : "point")}
            label={mo ? "Répartition atelier / chantier incomplète"
              : docs ? "Pièces à identifier ou à classer" : flag.label}>
            {details([mo ? { ...flag, description: "Une seule des deux parts, atelier ou chantier, est renseignée." } : flag], true)}
          </Disclosure>;
        })}
      </div>
    </section>}
    {review && <section className={styles.card}>
      <div className={styles.row}><h2>Revue de fin d&apos;étude{review.assistant ? " - IA" : ""}</h2>
        <Badge variant="outline">Facultative</Badge></div>
      <div className={styles.row}>
        <p>Quantités, prix unitaires et justificatifs.</p>
        <Button type="button" variant="outline" onClick={() => setOpen(true)} leftIcon={<Sparkles aria-hidden="true"/>}>
          Ouvrir la revue
        </Button>
      </div>
      {open && <Review open owner={review.owner} projectId={projectId} versionId={versionId}
        token={review.token} items={lines.map(line => ({ ...line, item_type: "line" }))}
        canAskAssistant={review.assistant} prepareAssistant={assistant?.prepareBeforeSend}
        close={() => setOpen(false)} focus={id => {
          router.push(base + "/edit?focusItemId=" + encodeURIComponent(id));
          return true;
        }}/>}
    </section>}
  </div>;
}

function Finance({ data, money, base, missingPrices }: {
  data: EstimateSynthesis; money(cents: number): string; base: string; missingPrices: number;
}) {
  const cost = data.supplies + data.labor;
  const margin = data.net - cost;
  // Without every purchase price, neither the dry cost nor the margin says anything true: a dash and what is missing.
  const partial = missingPrices > 0;
  return <section className={styles.card}>
    <h2>Synthèse financière HT</h2>
    <dl className={styles.financial}>
      <div><dt>Achats et locations</dt><dd>{money(data.supplies)}</dd></div>
      <div><dt>Main-d&apos;œuvre</dt><dd>{money(data.labor)}</dd></div>
      <div><dt>{data.missingRate && !partial ? "Déboursé partiel" : "Déboursé total"}{partial && <small>{missingPricesLabel(missingPrices)}</small>}</dt>
        <dd>{partial ? "-" : money(cost)}</dd></div>
      {data.missingRate ? <div><dt>Marge indisponible</dt><dd><Link href={base + "/edit"} prefetch={false}>Vérifier les taux horaires</Link></dd></div> :
      <div><dt>Marge brute {!partial && data.net > 0 && <Badge variant={margin < 0 ? "danger" : "success"} size="sm">
        {number(100 * margin / data.net, 1)} % du HT</Badge>}</dt><dd data-missing={partial || undefined}>{partial ? "-" : money(margin)}</dd></div>}
    </dl>
    {!!data.lines.length && <Disclosure label="Détail des lignes">
      <div className={styles.scroll}>
        <table className="register-table">
          <thead><tr><th>Désignation</th><th data-figure>Heures</th><th data-figure>{data.grossLines ? "Brut HT" : "Net HT"}</th></tr></thead>
          <tbody>{data.lines.map(line => <tr key={line.id}>
            <td><Link prefetch={false} href={base + "/edit?focusItemId=" + line.id}>{line.title}</Link></td>
            <td data-figure>{number(line.hours)} h</td><td data-figure>{line.net === null ? "-" : money(line.net)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      {data.grossLines && data.lineTotal !== data.net &&
        <p>Coefficient global et remise - {money(data.net - data.lineTotal)}</p>}
    </Disclosure>}
  </section>;
}

export function Synthesis(props: Props) {
  const { versionId, projectId, projectName, versionNumber, customer, reference, preliminary, summary, currency, total, checks, children } = props;
  const base = "/dashboard/estimates/" + versionId;
  const [filter, select] = useState("");
  const missingPrices = [...checks?.blocking ?? [], ...checks?.warnings ?? []].find(flag => flag.key === "missing_price")?.count ?? 0;
  const selected = summary?.roles.some(role => role.id === filter) ? filter : "";
  const money = (value: number) => currency ? formatCurrency(value, currency) : "Devise inconnue";
  return <div className={styles.page}>
    <PageHeader
      breadcrumbs={[
        { label: "Affaires", href: "/dashboard/affaires" },
        { label: projectName, href: `/dashboard/affaires/${projectId}` },
        { label: `${preliminary ? "Préchiffrage" : "Devis"} V${versionNumber}`, href: base },
      ]}
      className="mb-0"
      title="Synthèse avant envoi"
      context={<strong className="text-base text-foreground tabular-nums">{money(total)} HT</strong>}
      description={[
        customer, reference,
        summary && plural(summary.lots, "lot"), summary && plural(summary.lines.length, "ligne"),
      ].filter(Boolean).join(" - ")}
      actions={<>
        <Link href={base + "/edit"} prefetch={false} className={buttonVariants({ variant: "outline" })}>
          <PencilIcon aria-hidden="true"/>Éditer
        </Link>
        <Link href={base + "/print"} prefetch={false} target="_blank" rel="noopener" className={buttonVariants({ variant: "outline" })}>
          <Printer aria-hidden="true"/>Aperçu et impression<ArrowUpRight aria-hidden="true"/>
        </Link>
      </>}
    />
    {(!summary || !currency) && <Alert variant="danger">
      Impossible de rapprocher les coûts du total enregistré. Vérifiez les calculs et la devise dans l&apos;éditeur.
    </Alert>}
    <div className={styles.checks}>
      <Controls {...props}/>
      <div className={styles.stack}>
        {summary && currency && <Finance data={summary} base={base} money={money} missingPrices={missingPrices}/>}
        {children}
      </div>
    </div>
    {summary && currency && <div className={styles.shares} data-stacked={!summary.hours || undefined}>
      <Breakdown data={summary} base={base} money={money} selected={selected} select={select}/>
      <Workload data={summary} selected={selected} select={select}/>
    </div>}
  </div>;
}
