"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Check, Layers } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { callTakeoffApi, isTakeoffApiError, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { itemListTemplateResultSchema, type ItemListTemplateChoice, type ItemListTemplatePreview } from "@/lib/takeoff/item-list-template-contracts";
import { useRefreshItemList } from "./TakeoffItemListActions";

type Option = { source: ItemListTemplateChoice; title: string };

function keyOf(source: ItemListTemplateChoice) {
  return source.kind === "personal" ? source.template_id : source.template_key;
}

function TemplateOptions({ options, selected, onSelect, disabled }: {
  options: Option[]; selected: Option | undefined; onSelect: (option: Option) => void; disabled: boolean;
}) {
  return <ul className="space-y-2">
    {options.map(option => {
      const key = keyOf(option.source);
      const active = selected && selected.source.kind === option.source.kind && keyOf(selected.source) === key;
      return <li key={key}>
        <Button type="button" variant="outline" aria-pressed={Boolean(active)} aria-label={option.title}
          className="h-auto min-h-12 w-full justify-start gap-3 whitespace-normal px-3 py-2 text-left aria-pressed:border-primary aria-pressed:bg-primary/5"
          disabled={disabled} onClick={() => onSelect(option)}>
          <span className="min-w-0 flex-1 break-words">{option.title}</span>
          <span className="shrink-0 text-xs font-normal text-muted-foreground">Version {option.source.template_revision}</span>
          {active && <Check aria-hidden="true" className="text-primary" />}
        </Button>
      </li>;
    })}
  </ul>;
}

function TemplatePreview({ preview }: { preview: ItemListTemplatePreview }) {
  const count = preview.sections.reduce((sum, section) => sum + section.lines.filter(line => line.change === "added").length, 0);
  return <>
    <div className="rounded-control border bg-surface-subtle px-4 py-3">
      <p className="break-words font-semibold">{preview.source.title}</p>
      <p className="text-sm text-muted-foreground">{preview.source.kind === "personal" ? "Gabarit personnel" : "Gabarit de l’entreprise"} · Version {preview.source.version}</p>
      <p className="mt-1 text-sm">{count} poste{count > 1 ? "s" : ""} à ajouter · {preview.retained_count} poste{preview.retained_count > 1 ? "s" : ""} de l’affaire à conserver</p>
    </div>
    {preview.sections.map((section, index) => <section key={index} aria-label={section.title} className="space-y-1">
      <h3 className="break-words font-semibold">{section.title}</h3>
      <ul className="divide-y border-y">
        {section.lines.map((line, i) => <li key={i} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-2">
          <span className="min-w-0 break-words">{line.label}</span>
          <span className="text-right text-muted-foreground">{line.unit ?? "Unité à préciser"}</span>
          <span className="col-span-2 text-xs text-muted-foreground">
            {line.ambiguous_match ? "Plusieurs correspondances possibles. Ce poste sera ajouté séparément."
              : line.change === "added" ? "À ajouter" : line.change === "unit_conflict"
              ? `Unité conservée dans l’affaire · ${line.current_unit ?? "À préciser"}` : "Déjà dans l’affaire"}
            {line.current_label && ` · Désignation conservée : ${line.current_label}`}
          </span>
        </li>)}
      </ul>
    </section>)}
  </>;
}

export function ApplyItemTemplateDialog({ projectId, options, unavailable = [] }: {
  projectId: string;
  options: Option[] | null;
  unavailable?: Array<ItemListTemplateChoice["kind"]>;
}) {
  const refresh = useRefreshItemList(projectId);
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"personal" | "company">("personal");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [preview, setPreview] = useState<ItemListTemplatePreview | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const intent = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const personal = options?.filter(option => option.source.kind === "personal") ?? [];
  const company = options?.filter(option => option.source.kind === "company") ?? [];
  const selected = (tab === "personal" ? personal : company).find(option => keyOf(option.source) === selectedKey);
  function openChange(next: boolean) {
    if (busy.current) return;
    if (next) {
      setTab(personal.length ? "personal" : "company");
      setSelectedKey(null);
      setPreview(null);
      setNotice("");
      setError("");
      intent.current = null;
    }
    setOpen(next);
  }
  async function submit() {
    if (busy.current || !selected) return;
    busy.current = true;
    setPending(true);
    setError("");
    try {
      if (preview && !intent.current) intent.current = crypto.randomUUID();
      const request = preview ? { kind: "confirm", review_token: preview.review_token, intent_key: intent.current }
        : { kind: "preview", source: selected.source };
      const result = await callTakeoffApi(`/api/affaires/${projectId}/takeoff/item-list/templates`,
        { method: "POST", body: JSON.stringify(request) }, itemListTemplateResultSchema,
        "La réponse du serveur n’est pas arrivée. Vous pouvez réessayer.",
        preview ? TAKEOFF_WRITE_REQUEST_TIMEOUT_MS : TAKEOFF_READ_REQUEST_TIMEOUT_MS);
      if (result.kind === "preview" && !preview) {
        setPreview(result);
        intent.current = null;
        requestAnimationFrame(() => heading.current?.focus());
      } else if (result.kind === "recorded" && preview) {
        setOpen(false);
        setNotice("Gabarit appliqué à la liste des postes.");
        await refresh();
      } else {
        setError("Réponse inattendue. Rechargez la liste des postes.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Impossible d’appliquer le gabarit.");
      if (isTakeoffApiError(failure) && [403, 404, 409].includes(failure.status)) {
        setPreview(null);
        setSelectedKey(null);
        intent.current = null;
        await refresh();
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return <div className="space-y-2">
    <Dialog open={open} onOpenChange={openChange}>
      <DialogTrigger render={<Button type="button" variant="outline" leftIcon={<Layers aria-hidden="true" />} />}>Appliquer un gabarit</DialogTrigger>
      <DialogContent size="lg" className="overflow-hidden" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle ref={heading} tabIndex={-1}>{preview ? "Aperçu de l’application" : "Appliquer un gabarit"}</DialogTitle>
          <DialogDescription>{preview
            ? "Vérifiez les postes et les unités avant de confirmer. Les mesures, corrections et preuves de l’affaire sont conservées."
            : "Choisissez les postes à reprendre dans cette affaire."}</DialogDescription>
        </DialogHeader>
        <DialogBody className="overflow-y-auto overscroll-contain py-1">
          {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
          {preview ? <TemplatePreview preview={preview} /> :
            <Tabs value={tab} onValueChange={value => {
              if (value !== "personal" && value !== "company") return;
              setTab(value);
              setSelectedKey(null);
              setError("");
            }}>
              <TabsList aria-label="Origine du gabarit">
                <TabsTrigger value="personal" disabled={pending}>Mes gabarits</TabsTrigger>
                <TabsTrigger value="company" disabled={pending}>Entreprise</TabsTrigger>
              </TabsList>
              <TabsContent value="personal" className="space-y-3 pt-2">
                {personal.length ? <TemplateOptions options={personal} selected={selected} disabled={pending}
                  onSelect={option => setSelectedKey(keyOf(option.source))} />
                  : <p className="text-muted-foreground">{options === null || unavailable.includes("personal") ? "Vos gabarits sont indisponibles." : "Vous n’avez pas encore de gabarit personnel."}</p>}
                <Link href="/dashboard/takeoff/gabarits" className="text-sm underline">Mes gabarits de postes</Link>
              </TabsContent>
              <TabsContent value="company" className="pt-2">
                {company.length ? <TemplateOptions options={company} selected={selected} disabled={pending}
                  onSelect={option => setSelectedKey(keyOf(option.source))} />
                  : <p className="text-muted-foreground">Le gabarit d’entreprise est indisponible.</p>}
              </TabsContent>
            </Tabs>}
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={() => openChange(false)}>Annuler</Button>
          {preview && <Button type="button" variant="outline" disabled={pending} onClick={() => {
            setPreview(null);
            setError("");
            intent.current = null;
            requestAnimationFrame(() => heading.current?.focus());
          }}>Retour aux gabarits</Button>}
          <Button type="button" disabled={!selected} loading={pending} onClick={() => void submit()}>
            {preview ? "Confirmer l’application" : "Voir l’aperçu"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </div>;
}
