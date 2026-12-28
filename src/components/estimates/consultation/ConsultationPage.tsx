"use client";

import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { useUserContext } from "@/lib/auth/user-context";
import { Alert } from "@/components/ui/alert";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { readAcceptedConsultation } from "@/lib/estimates/consultation/read";
import { offerCents, sellerDocument, type Batch } from "@/lib/estimates/consultation/drafts";
import { formatCurrency } from "@/lib/money";
import { frenchDateOnly } from "@/lib/date-only";
import { displayUnit } from "@/lib/units/display";
import { BatchList, batchTitle } from "./BatchList";

const QuoteLinks = dynamic(() => import("./QuoteFiles").then(m => m.QuoteLinks));
const Workshop = dynamic(() => import("./SupplyConsultationDialog"), {
  loading: () => <p role="status">Ouverture des consultations…</p>,
});

type Version = { id: string; number: number; accepted: boolean };

export function ConsultationPage({ projectId, versions, estimating, userId, tenantId, requested }: {
  projectId?: string; versions: Version[]; estimating: boolean; userId: string; tenantId: string; requested?: boolean;
}) {
  const viewer = useUserContext();
  if (viewer.tenantId !== tenantId || viewer.profile?.id !== userId) return null;
  return <MyConsultations projectId={projectId} key={String(!!requested)} versions={versions} estimating={estimating} requested={requested} scope={tenantId + "/" + userId} />;
}

function MyConsultations({ projectId, versions, estimating, scope, requested }: { projectId?: string; versions: Version[]; estimating: boolean; scope: string; requested?: boolean }) {
  const guard = useRef(async () => true);
  const [closing, setClosing] = useState(false);
  async function leave(next: () => void) {
    setClosing(true);
    try { if (await guard.current()) next(); }
    finally { setClosing(false); }
  }
  const [open, setOpen] = useState(estimating || !!requested);
  const [selected, setSelected] = useState("");
  const version = versions.find(v => v.id === selected) ?? versions.find(v => v.accepted !== estimating) ?? versions[0];
  if (!version) return null;
  return <section className="min-w-0 space-y-4" aria-label="Consultations fournisseurs">
    <div className="flex flex-wrap items-center justify-between gap-4">
      {!estimating && <Button type="button" variant="outline" aria-expanded={open} disabled={closing} onClick={() => open ? void leave(() => setOpen(false)) : setOpen(true)}>
        Consultations fournisseurs</Button>}
      {open && (versions.length > 1 ? <label className="flex items-center gap-2 text-sm">Devis
        <NativeSelect wrapperClassName="w-auto" value={version.id} disabled={closing} onChange={e => {
          const id = e.target.value;
          void leave(() => setSelected(id));
        }}>
          {versions.map(v => <option key={v.id} value={v.id}>V{v.number} - {v.accepted ? "Accepté" : "Brouillon"}</option>)}
        </NativeSelect></label> : <p className="text-sm text-muted-foreground">Devis V{version.number} - {version.accepted ? "Accepté" : "Brouillon"}</p>)}
    </div>
    {open && (version.accepted ? <AcceptedHistory key={version.id} id={version.id} scope={scope} /> :
      <Workshop key={version.id} projectId={projectId} inline accountScope={scope} closeGuard={guard} versionId={version.id} items={[]} numbers={{}}
        onClose={() => setOpen(false)} />)}
  </section>;
}

function AcceptedHistory({ id, scope }: { id: string; scope: string }) {
  const [batches, setBatches] = useState<Batch[]>();
  const [index, setIndex] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stale = false;
    readAcceptedConsultation(id, scope).then(list => {
      if (!stale) { setBatches(list); setIndex(list.length - 1); }
    }, () => { if (!stale) setFailed(true); });
    return () => { stale = true; };
  }, [id, scope]);
  if (failed) return <Alert variant="danger">Impossible de lire vos consultations pour ce devis.</Alert>;
  if (!batches) return <p role="status" className="text-sm text-muted-foreground">Lecture de l&apos;historique…</p>;
  const batch = batches[index];
  if (!batch) return <p className="text-sm text-muted-foreground">Vous n&apos;avez aucune consultation sur cette version.</p>;
  return <div className="grid overflow-hidden rounded-card border border-border lg:grid-cols-[18rem_minmax(0,1fr)]">
    <BatchList batches={batches} index={index} select={setIndex} />
    <div className="min-w-0 space-y-4 p-4 text-sm">
      <h3 className="font-semibold">{batchTitle(batch)} - Lecture seule</h3>
      <NativeSelect aria-label="Historique des consultations" value={index} onChange={e => setIndex(Number(e.target.value))}>
        {batches.map((b, i) => <option key={i} value={i}>{batchTitle(b)} - {new Date(b.created).toLocaleString("fr-FR")}</option>)}
      </NativeSelect>
      {batch.recipients.map(r => {
        const doc = sellerDocument(batch, r);
        return <Disclosure key={r.supplier} className="rounded-control border border-border p-4"
          label={r.supplier + " - " + (r.reference || frenchDateOnly(r.date) || "Demande de prix")}>
          {!!r.quoteFiles?.length && <QuoteLinks scope={scope + "/" + id} recipient={r} />}
          {doc && <div className="my-4 whitespace-pre-wrap break-words"><b>{doc.subject}</b><br/>{doc.address}<br/>{doc.parts.join("\n")}</div>}
          {r.internalNote && <div className="mb-2 rounded-control bg-surface-subtle p-2">
            <strong>Note interne</strong>
            <p className="whitespace-pre-wrap break-words">{r.internalNote}</p>
          </div>}
          <p className="whitespace-pre-wrap break-words">{r.conditions} {r.validUntil && " - Validité au " + frenchDateOnly(r.validUntil)}</p>
          {r.articles.map((a, n) => {
            const price = offerCents(a.price);
            return !a.excluded && <p key={n} className="border-t border-border py-2">
              {batch.lines[n].marker} - {a.articleName || a.title} {a.quoteRef} - {price ? formatCurrency(price, batch.currency) + " HT / " + displayUnit(batch.lines[n].unit) : "Sans prix"}
              {a.delay && " - " + a.delay} {a.proof && " - " + a.proof}
            </p>;
          })}
        </Disclosure>;
      })}
    </div>
  </div>;
}
