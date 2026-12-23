import { useEffect, useRef, useState } from "react";
import { Box, ChevronLeft, ChevronRight, Pencil } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import type { ProductPayload, ProductRecord } from "@/components/products/ProductFormModal";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import type { ProductPackagings } from "@/lib/catalogue/packagings";
import { fetchProductPackagings } from "@/lib/catalogue/packagings-client";
import type { EstimateAssemblyLaborRole, EstimateAssemblySupplyType } from "@/lib/estimates/assemblies-client";
import { userErrorMessage } from "@/lib/http/user-error-message";
import type { AssemblyCostPreview } from "./assembly-cost-preview";
import type { AssemblyDraftItem, LayingField } from "./assembly-editor-draft";
import { ArticleComparison, ArticleCost, ArticleFacts } from "./AssemblyArticlePanels";

type FormComponent = typeof import("@/components/products/ProductFormModal").ProductFormModal;

type Props = {
  items: AssemblyDraftItem[];
  index: number;
  costs: AssemblyCostPreview;
  total: number;
  unit: string;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  select: (index: number) => void;
  close: () => void;
  update: (patch: Partial<AssemblyDraftItem>) => void;
  onSaved: (product: ProductRecord) => void;
};

type Details = { product: ProductRecord; packaging: ProductPackagings | null };
type Exclusions = Partial<Record<LayingField, boolean>>;
const tabs = ["Fiche", "Coût", "Écarts"];

export function AssemblyArticleDrawer(props: Props) {
  const { items, index, select, close } = props;
  const [tab, setTab] = useState("Fiche");
  const [editing, setEditing] = useState(false);
  const [beforeApply, setBeforeApply] = useState<Record<string, Partial<AssemblyDraftItem> | undefined>>({});
  const [excluded, setExcluded] = useState<Record<string, Exclusions>>({});
  const links = items.flatMap((line, i) => line.productId ? [i] : []);
  const current = links.indexOf(index);
  const item = items[index];
  const previous = beforeApply[item.key];

  function applyDefaults(patch: Partial<AssemblyDraftItem>) {
    // Keep only the laying settings. A later catalogue edit may have changed the title or price.
    const { kFo, kMo, laborRoleId, laborHours, laborHoursPerUnit, articleRoleNotTaken, sourceMetadata } = item;
    setBeforeApply(byLine => ({
      ...byLine,
      [item.key]: { kFo, kMo, laborRoleId, laborHours, laborHoursPerUnit, articleRoleNotTaken, sourceMetadata },
    }));
    props.update(patch);
  }

  return (
    <Sheet open closeOnOutsidePress={!editing} onOpenChange={(open, details) => {
      if (open) return;
      if (editing) details.cancel();
      else close();
    }}>
      <SheetContent
        showCloseButton={!editing}
        className="gap-0 overflow-hidden bg-surface data-[side=right]:w-full data-[side=right]:sm:max-w-[30rem]"
        overlayProps={{ className: "bg-slate-950/15 supports-backdrop-filter:backdrop-blur-none" }}
      >
        <SheetHeader className="shrink-0 border-b border-border px-4 py-2">
          <div className="flex min-h-9 items-center justify-between gap-2 pr-12">
            <SheetTitle className="flex items-center gap-2 font-semibold">
              <Box className="size-4 text-primary" aria-hidden="true" />
              {editing ? "Modifier l’article" : "Article du kit"}
            </SheetTitle>
            {!editing && links.length > 1 && <div className="flex items-center gap-1">
              <Button variant="ghost" size="icon-sm" aria-label="Article précédent"
                onClick={() => select(links[(current + links.length - 1) % links.length])}>
                <ChevronLeft aria-hidden="true" />
              </Button>
              <span className="font-mono text-xs text-muted-foreground">{current + 1} / {links.length}</span>
              <Button variant="ghost" size="icon-sm" aria-label="Article suivant"
                onClick={() => select(links[(current + 1) % links.length])}>
                <ChevronRight aria-hidden="true" />
              </Button>
            </div>}
          </div>
          <SheetDescription className={editing ? "text-xs" : "sr-only"}>
            {editing ? "Vous modifiez le catalogue. Le kit garde ses quantités et ses réglages de pose." : item.title}
          </SheetDescription>
        </SheetHeader>
        {item.productId && <ArticleView key={item.key + item.productId} {...props} productId={item.productId}
          excluded={excluded[item.key] ?? {}}
          setExcluded={fields => setExcluded(previous => ({ ...previous, [item.key]: fields }))}
          update={applyDefaults} undo={previous && (() => {
            props.update(previous);
            setBeforeApply(byLine => ({ ...byLine, [item.key]: undefined }));
          })}
          tab={tab} setTab={setTab} editing={editing} setEditing={setEditing} />}
      </SheetContent>
    </Sheet>
  );
}

function ArticleView({
  items, index, costs, total, unit, laborRoles, supplyTypes, update, undo, onSaved, productId, tab, setTab, editing, setEditing,
  excluded, setExcluded,
}: Props & {
  excluded: Exclusions;
  setExcluded: (fields: Exclusions) => void;
  undo?: () => void;
  productId: string; tab: string; setTab: (tab: string) => void; editing: boolean; setEditing: (value: boolean) => void;
}) {
  const isAdmin = useOptionalUserContext()?.profile?.tenant_role === "admin";
  const [details, setDetails] = useState<Details | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [ProductForm, setForm] = useState<FormComponent | null>(null);
  const [opening, setOpening] = useState(false);
  const opener = useRef<AbortController | null>(null);
  useEffect(() => () => opener.current?.abort(), []);

  async function beginEditing() {
    const controller = new AbortController();
    opener.current = controller;
    setOpening(true);
    setSaved(false);
    setError(null);
    try {
      const { ProductFormModal } = await import("@/components/products/ProductFormModal");
      if (controller.signal.aborted) return;
      setForm(() => ProductFormModal);
      setEditing(true);
    } catch {
      if (!controller.signal.aborted) setError("Impossible de charger le formulaire. Réessayez.");
    } finally {
      if (!controller.signal.aborted) setOpening(false);
    }
  }
  const [saved, setSaved] = useState(false);
  const [attempt, retry] = useState(0);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (restoreFocus.current && details) {
      restoreFocus.current = false;
      editButton.current?.focus();
    }
  }, [details]);
  const item = items[index];
  const cost = costs.lines[index];

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    const url = `/api/catalogue?id=${encodeURIComponent(productId)}&include_inactive=true&limit=1`;
    void Promise.all([
      fetchApi<{ items: ProductRecord[] }>(url, { signal }),
      fetchProductPackagings(productId, signal).catch(() => null),
    ]).then(([data, packaging]) => {
      if (signal.aborted) return;
      const product = data.items.find(row => row.id === productId);
      if (!product) throw new Error("Article introuvable ou inaccessible.");
      setDetails({ product, packaging });
    }).catch((reason: unknown) => {
      if (!signal.aborted) setError(userErrorMessage(reason, "Impossible de charger l’article."));
    });
    return () => controller.abort();
  }, [productId, attempt]);

  function finishEditing() {
    setEditing(false);
    setError(null);
    // Packaging edits on the product form are saved separately, even on cancellation.
    setDetails(null);
    retry(value => value + 1);
    restoreFocus.current = true;
  }

  async function save(payload: ProductPayload) {
    if (!details?.packaging?.can_edit || saving) return;
    const changes = Object.fromEntries(Object.entries(payload).filter(([field, value]) =>
      !["unit_price_cents", "unit", "is_active"].includes(field) && value !== (details.product[field as keyof ProductRecord] ?? null)
    ));
    if (!Object.keys(changes).length) return finishEditing();
    setSaving(true);
    setError(null);
    try {
      const { item: product } = await fetchApi<{ item: ProductRecord }>("/api/products", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", id: productId, item: changes }),
      });
      if (product.id !== productId) throw new Error("L’article retourné ne correspond pas à la fiche.");
      onSaved(product);
      setSaved(true);
      finishEditing();
    } catch (reason) {
      setError(userErrorMessage(reason, "Impossible d’enregistrer l’article."));
    } finally {
      setSaving(false);
    }
  }

  if (editing && details && ProductForm) return (
    <ProductForm inKit open product={details.product} isSaving={saving} error={error}
      supplyTypes={supplyTypes} laborRoles={laborRoles} canChangeReference={isAdmin}
      onOpenChange={open => { if (!open && !saving) finishEditing(); }} onSubmit={save} />
  );

  const data = { item, cost, unit, product: details?.product, packaging: details?.packaging };
  const designation = details?.product.designation || item.linkedArticle?.designation;
  const title = item.title.trim() || designation || "Article";
  return <>
    <Tabs value={tab} onValueChange={value => { if (value) setTab(value); }} className="min-h-0 flex-1 gap-0">
      <TabsList aria-label="Détails de l’article" variant="line"
        className="w-full shrink-0 border-b border-border px-4 group-data-horizontal/tabs:h-11">
        {tabs.map(label => <TabsTrigger key={label} value={label}>{label}</TabsTrigger>)}
      </TabsList>
      <div key={tab} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
        <div className="mb-4 grid gap-1 wrap-anywhere" aria-live="polite">
          <h3 className="text-xl leading-tight font-semibold text-balance">{title}</h3>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span className="font-mono text-sm text-primary">{details?.product.reference || item.linkedArticle?.reference || "Sans référence"}</span>
            {designation && title !== designation && <span className="text-xs text-muted-foreground">Catalogue · {designation}</span>}
          </div>
          {details?.product.is_active === false && <span className="text-warning">Article archivé</span>}
          {!details && !error && <span role="status">Chargement du catalogue…</span>}
          {saved && <span role="status" className="text-success">Article enregistré dans le catalogue.</span>}
        </div>
        {(error || details?.packaging === null) && <Alert variant="warning" className="mb-4">
          {error || "Accès et conditionnements indisponibles."}
          <Button type="button" className="ml-2" variant="link" onClick={() => { setError(null); setDetails(null); retry(n => n + 1); }}>Réessayer</Button>
        </Alert>}
        <TabsContent value="Fiche"><ArticleFacts {...data} supplyTypes={supplyTypes} /></TabsContent>
        <TabsContent value="Coût"><ArticleCost {...data} total={total} /></TabsContent>
        <TabsContent value="Écarts">
          {details && <ArticleComparison {...data} product={details.product} laborRoles={laborRoles}
            excluded={excluded} setExcluded={setExcluded}
            supplyTypes={supplyTypes} update={update} undo={undo} />}
        </TabsContent>
      </div>
    </Tabs>
    <SheetFooter className="shrink-0 border-t border-border">
      {details?.packaging && !details.packaging.can_edit && <p className="text-xs text-muted-foreground">Article en lecture seule.</p>}
      <Button ref={editButton} size="lg" disabled={!details?.packaging?.can_edit}
        loading={opening} onClick={beginEditing}>
        <Pencil aria-hidden="true" /> Modifier l’article
      </Button>
    </SheetFooter>
  </>;
}
