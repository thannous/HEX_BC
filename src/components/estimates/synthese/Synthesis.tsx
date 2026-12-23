"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { ArrowUpRight, CheckCircle2, CircleAlert, ClipboardCheck,
  Files, List, LockKeyhole, Printer, RefreshCw, Sparkles } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { useAssistantScreen, useDashboardAssistant } from "@/components/assistant/dock-context";
import { EstimateTaxRateIssues } from "@/components/estimates/EstimateTaxRateIssues";
import { plural } from "@/lib/text/plural";
import type { TaxRateIssue } from "@/lib/estimates/v3-tax-policy";
import { EstimateGateDetails } from "@/components/estimates/EstimateSendGatingDialog";
import type { EstimateSynthesis } from "@/lib/estimates/estimate-synthesis";
import type { SendBlockerLine } from "@/lib/estimates/send-blockers";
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
    const status = rule.approval_status === "pending" ? "Une demande est déjà en attente."
      : rule.approval_status === "rejected" ? "La dernière demande a été refusée."
        : "Aucun prix à corriger pour lever ce blocage.";
    return `Le montant de ${formatCurrency(rule.actual_value, currency)} HT dépasse le seuil de validation de ${formatCurrency(rule.threshold_value, currency)}. ${status}`;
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
  const issue = !checks || blocked;
  const count = taxIssues.length + (checks?.blocking.reduce((n, flag) => n + Math.max(1, flag.count), 0) ?? 0);
  const details = (flags: Flag[]) => <EstimateGateDetails flags={flags} versionId={versionId}
    projectId={projectId} lines={lines} refresh={refresh} navigation={{
      onOpenSettings: section => router.push(base + "/edit?openSettings=" + section),
      onOpenVersionZero: () => router.push(base + "/edit?openVersionZero=1"),
    }}/>;

  return <div className={styles.stack}>
    <section className={styles.card}>
      <div className={styles.notice}>
        <span className={issue ? styles.danger : styles.good}>{issue ? <LockKeyhole/> : <CheckCircle2/>}</span>
        <div>
          <div className={styles.row}>
            <h2>{!checks ? "Contrôles indisponibles" : !taxIssues.length && reason ? "Approbation interne requise"
              : blocked ? "Envoi bloqué" : "Aucun blocage détecté"}</h2>
            {!!count && <span className={styles.danger}>{plural(count, "blocage")}</span>}
          </div>
          {!checks && <p role="alert">Impossible de confirmer les contrôles de cette version. Actualisez la synthèse.</p>}
          <EstimateTaxRateIssues versionId={versionId} issues={taxIssues}/>
          {reason && <p>{reason}</p>}
          {!!checks?.blocking.length && !reason && details(checks.blocking)}
          {checks && !blocked && <p>Vérifiez la version avant de poursuivre. L’envoi reste une action distincte.</p>}
          <div className={styles.actions}>
            <Link prefetch={false} href={base + "#approval"} className={styles.primary}>
              <ClipboardCheck size={15}/>Ouvrir la validation<ArrowUpRight size={13}/>
            </Link>
            <Button variant="ghost" size="xs" type="button" onClick={refresh} disabled={refreshing}>
              <RefreshCw size={13}/>{refreshing ? "Actualisation…" : "Actualiser"}
            </Button>
          </div>
        </div>
      </div>
    </section>
    {!!checks?.warnings.length && <section className={styles.card}>
      <div className={styles.row}><h2>Points à vérifier</h2><span className={styles.warn}>Non bloquants</span></div>
      {checks.warnings.map(flag => {
        const mo = flag.key === "labor_split_incomplete";
        const docs = flag.key === "missing_pieces_pending";
        return <Disclosure key={flag.key} className={styles.warning}
          count={plural(flag.count, docs ? "pièce" : mo ? "ligne" : "point")}
          label={<span className={styles.warningLabel}>
            <span className={styles.warn}>{docs ? <Files/> : <CircleAlert/>}</span>
            <span><strong>{mo ? "Main-d’œuvre" : docs ? "Pièces du dossier" : flag.label}</strong>
              <small>{mo ? "Les heures sont saisies en atelier ou sur chantier uniquement."
                : docs ? "Des pièces restent à identifier ou à classer." : flag.description}</small>
            </span>
          </span>}>
          {details([flag])}
        </Disclosure>;
      })}
    </section>}
    {review && <section className={styles.card + " " + styles.review}>
      <div className={styles.notice}>
        <span className={styles.blue}><Sparkles/></span>
        <div>
          <div className={styles.row}><h2>Revue de fin d’étude{review.assistant ? " · IA" : ""}</h2>
            <span className={styles.blue}>Facultative</span></div>
          <p>Contrôlez les quantités, les prix unitaires et les justificatifs.
            {review.assistant ? " Vous pourrez ensuite préparer une question pour l’IA."
              : " L’assistant IA est indisponible sur cette instance."}</p>
          <Button type="button" className={styles.primary} onClick={() => setOpen(true)}>
            <Sparkles size={15}/>Ouvrir la revue
          </Button>
        </div>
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

function Finance({ data, money, base }: { data: EstimateSynthesis; money(cents: number): string; base: string }) {
  const cost = data.supplies + data.labor;
  const margin = data.net - cost;
  return <section className={styles.card}>
    <h2>Synthèse financière HT</h2>
    <dl className={styles.financial}>
      <div><dt>Achats et locations</dt><dd>{money(data.supplies)}</dd></div>
      <div><dt>Main-d’œuvre</dt><dd>{money(data.labor)}</dd></div>
      <div><dt>{data.missingRate ? "Déboursé partiel" : "Déboursé total"}</dt><dd>{money(cost)}</dd></div>
      {data.missingRate ? <div><dt>Marge indisponible</dt><dd><Link href={base + "/edit"} prefetch={false}>Vérifier les taux horaires</Link></dd></div> :
      <div><dt>Marge brute {data.net > 0 && <span className={margin < 0 ? styles.danger : styles.good}>
        {number(100 * margin / data.net, 1)} % du HT</span>}</dt><dd>{money(margin)}</dd></div>}
    </dl>
    {!!data.lines.length && <Disclosure className={styles.lineDetails}
      label={<span className={styles.detailLabel}><List size={15}/>Détail des lignes ({data.lines.length})</span>}>
      <div>
        <table>
          <thead><tr><th>Désignation</th><th>Heures</th><th>{data.grossLines ? "Brut HT" : "Net HT"}</th></tr></thead>
          <tbody>{data.lines.map(line => <tr key={line.id}>
            <td><Link prefetch={false} href={base + "/edit?focusItemId=" + line.id}>{line.title}</Link></td>
            <td>{number(line.hours)} h</td><td>{line.net === null ? "—" : money(line.net)}</td>
          </tr>)}</tbody>
        </table>
        {data.grossLines && data.lineTotal !== data.net &&
          <p>Coefficient global et remise · {money(data.net - data.lineTotal)}</p>}
      </div>
    </Disclosure>}
  </section>;
}

export function Synthesis(props: Props) {
  const { versionId, projectId, projectName, versionNumber, customer, reference, preliminary, summary, currency, total, children } = props;
  const base = "/dashboard/estimates/" + versionId;
  const [filter, select] = useState("");
  const selected = summary?.roles.some(role => role.id === filter) ? filter : "";
  const money = (value: number) => currency ? formatCurrency(value, currency) : "Devise inconnue";
  return <div className={styles.page}>
    <PageHeader
      breadcrumbs={[
        { label: "Affaires", href: "/dashboard/affaires" },
        { label: projectName, href: `/dashboard/affaires/${projectId}` },
        { label: `${preliminary ? "Préchiffrage" : "Devis"} V${versionNumber}`, href: base + "/edit" },
      ]}
      className="mb-0"
      title="Synthèse avant envoi"
      context={<strong className="text-base text-foreground tabular-nums">{money(total)} HT</strong>}
      description={[
        customer, reference,
        summary && plural(summary.lots, "lot"), summary && plural(summary.lines.length, "ligne"),
      ].filter(Boolean).join(" · ")}
      actions={<Link href={base + "/print"} prefetch={false} target="_blank" rel="noopener" className={buttonVariants({ variant: "outline" })}>
        <Printer aria-hidden="true"/>Aperçu et impression<ArrowUpRight aria-hidden="true"/>
      </Link>}
    />
    {summary && currency ? <div className={styles.top}>
      <Breakdown data={summary} base={base} money={money} selected={selected} select={select}/>
      <Workload data={summary} selected={selected} select={select}/>
    </div> : <p role="alert" className={styles.card}>
      Impossible de rapprocher les coûts du total enregistré. Vérifiez les calculs et la devise dans l’éditeur.
    </p>}
    <div className={styles.bottom}>
      <Controls {...props}/>
      <div className={styles.stack}>
        {summary && currency && <Finance data={summary} base={base} money={money}/>}
        {children}
      </div>
    </div>
  </div>;
}
