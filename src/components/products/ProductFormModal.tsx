"use client";

import { useMemo, useRef, useState } from "react";
import { AlertTriangleIcon, ChevronDownIcon, XIcon } from "lucide-react";

import {
  NewSupplyTypeButton,
  NewSupplyTypePanel,
  useSupplyTypeCreation,
} from "@/components/catalogue/SupplyTypeCreation";
import { ProductAliases } from "@/components/products/ProductAliases";
import { PRODUCT_PACKAGINGS_UNIT_NOTICE_ID, ProductPackagings } from "@/components/products/ProductPackagings";
import { ProductReferenceSuggestion } from "@/components/products/ProductReferenceSuggestion";
import { ProductSuppliers } from "@/components/products/ProductSuppliers";
import { ProductWorkbookCode } from "@/components/products/ProductWorkbookCode";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import {
  missingProductValidationFields,
  productValidationMessage,
  type ProductCatalogueStatus,
  type ProductValidationField,
} from "@/lib/catalogue/product-validation";
import { euroInputFromCents, parseEuroToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

/** A supply type of the tenant, as `/api/catalogue?view=page` lists them. */
export type ProductSupplyType = { id: string; code: string; name: string };

export type ProductRecord = {
  id: string;
  created_at: string;
  updated_at?: string | null;
  reference: string | null;
  designation: string;
  product_type?: string | null;
  material?: string | null;
  grade?: string | null;
  dimensions?: string | null;
  standard?: string | null;
  unit?: string | null;
  unit_price_cents: number;
  reference_quantity?: number | null;
  reference_transport_mode?: string | null;
  reference_price_validation_id?: string | null;
  is_active: boolean;
  catalogue_status?: ProductCatalogueStatus;
  supply_type_id?: string | null;
  reliability_score?: number | null;
  /** The costing workbook's code it was imported under; absent when the list was read without it. */
  workbook_source_reference?: string | null;
  /**
   * The article's laying values (kits, lot 0), copied by an ouvrage line linked to it; null: not filled in. Absent
   * when the list was read without them: the form then sends only those typed.
   */
  labor_hours_per_unit?: number | null;
  labor_role_id?: string | null;
  default_k_fo?: number | null;
  default_k_mo?: number | null;
  _supplyTypeName?: string | null;
  _referencePriceSourceOrderId?: string | null;
  _referencePriceSourceOrderReference?: string | null;
  _referencePriceSourceSupplierName?: string | null;
  _referencePriceSourceDate?: string | null;
};

export type ProductPayload = {
  reference: string | null;
  designation: string;
  product_type: string | null;
  material: string | null;
  grade: string | null;
  dimensions: string | null;
  standard: string | null;
  /** Left out when a draft has no unit yet: the stored value is kept instead of a made-up "u". */
  unit?: string;
  unit_price_cents: number;
  is_active: boolean;
  supply_type_id: string | null;
  /** The laying values; null clears one. Left out when unchanged and unknown, or empty at creation. */
  labor_hours_per_unit?: number | null;
  labor_role_id?: string | null;
  default_k_fo?: number | null;
  default_k_mo?: number | null;
  /** Only ever "validated", and only from the draft form: the server stamps who validated and when. */
  catalogue_status?: Extract<ProductCatalogueStatus, "validated">;
};

type ProductFormState = {
  reference: string;
  designation: string;
  product_type: string;
  material: string;
  grade: string;
  dimensions: string;
  standard: string;
  unit: string;
  unit_price_euros: string;
  is_active: boolean;
  supply_type_id: string;
  labor_hours_per_unit: string;
  labor_role_id: string;
  default_k_fo: string;
  default_k_mo: string;
};

/** A labour role the form offers, as the ouvrage editor lists them (the member's active roles). */
export type ProductLaborRole = { id: string; name: string; hourly_rate_cents?: number };

type LayingField = "labor_hours_per_unit" | "default_k_fo" | "default_k_mo";
const LAYING_NUMBER_LABELS: Record<LayingField, string> = {
  labor_hours_per_unit: "Le temps de pose",
  default_k_fo: "Le K FO",
  default_k_mo: "Le K MO",
};

/** A stored number as the field shows it, with the decimal comma; null is an empty field. */
function decimalInput(value: number | null | undefined) {
  return value === null || value === undefined ? "" : String(value).replace(".", ",");
}

/** Empty: null (not filled in); a non-negative number, comma or dot; anything else: undefined (refused). */
function parseLayingNumber(value: string): number | null | undefined {
  const written = value.trim().replace(/\s/g, "").replace(",", ".");
  if (!written) return null;
  if (!/^\d+(?:\.\d+)?$/.test(written)) return undefined;
  return Number(written);
}

type ProductFormModalProps = {
  open: boolean;
  product: ProductRecord | null;
  isSaving: boolean;
  error: string | null;
  /** Matières déjà utilisées dans le référentiel, proposées en autocomplétion. */
  materialSuggestions?: readonly string[];
  /** Supply types of the tenant; an administrator can add one from the form, since a tenant may have none. */
  supplyTypes?: readonly ProductSupplyType[];
  /** The member's labour roles, offered as the article's role. */
  laborRoles?: readonly ProductLaborRole[];
  /**
   * The member is an administrator of the active tenant, the only role `createSupplyType` accepts: the form
   * offers « Nouvelle famille » to them alone. Absent, it is not offered.
   */
  canCreateSupplyType?: boolean;
  /**
   * The member is an administrator of the active tenant: the reference of an existing article, fixed once
   * given, can be corrected by them alone. Absent, it stays read-only.
   */
  canChangeReference?: boolean;
  onSupplyTypeCreated?: (supplyType: ProductSupplyType) => void;
  /** A supplier of the article, or its preferred one, was saved from the form (saved at once, TI-691). */
  onSuppliersChanged?: () => void;
  onOpenChange: (open: boolean) => void;
  onSubmit: (payload: ProductPayload) => Promise<void> | void;
};

const KNOWN_UNITS = ["u", "ml", "m2", "kg", "h"];

const DRAFT_STATUS_ID = "product-draft-status";

const VALIDATION_HINT_IDS: Record<ProductValidationField, string> = {
  product_type: "product-type-validation-hint",
  material: "product-material-validation-hint",
  unit: "product-unit-validation-hint",
  supply_type_id: "product-supply-type-validation-hint",
};

const MISSING_FOR_VALIDATION_CLASS = "border-warning-border bg-warning-light";

/** Says in words, not only in colour, that a field blocks the validation of a draft. */
function ValidationHint({ field }: Readonly<{ field: ProductValidationField }>) {
  return (
    <p
      id={VALIDATION_HINT_IDS[field]}
      className="flex items-center gap-1 text-xs font-medium text-warning"
    >
      <AlertTriangleIcon aria-hidden="true" className="size-3.5 shrink-0" />
      À renseigner pour valider l’article.
    </p>
  );
}

function describedBy(...ids: Array<string | false | null | undefined>) {
  const present = ids.filter(Boolean);
  return present.length > 0 ? present.join(" ") : undefined;
}

function initialUnit(product: ProductRecord | null) {
  if (product?.unit?.trim()) return product.unit;
  // A draft without a unit must show it: validation needs one, and a default "u" would hide the gap.
  return product?.catalogue_status === "draft" ? "" : "u";
}

function initialFormState(product: ProductRecord | null): ProductFormState {
  return {
    reference: product?.reference ?? "",
    designation: product?.designation ?? "",
    product_type: product?.product_type ?? "",
    material: product?.material ?? "",
    grade: product?.grade ?? "",
    dimensions: product?.dimensions ?? "",
    standard: product?.standard ?? "",
    unit: initialUnit(product),
    // A la creation le prix reste vide : il vaut 0 par defaut et sera de toute
    // facon remplace par le dernier achat confirme.
    unit_price_euros: product
      ? euroInputFromCents(product.unit_price_cents)
      : "",
    is_active: product?.is_active ?? true,
    supply_type_id: product?.supply_type_id ?? "",
    labor_hours_per_unit: decimalInput(product?.labor_hours_per_unit),
    labor_role_id: product?.labor_role_id ?? "",
    default_k_fo: decimalInput(product?.default_k_fo),
    default_k_mo: decimalInput(product?.default_k_mo),
  };
}

function nullableText(value: string) {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function hasTechnicalDetails(product: ProductRecord | null) {
  if (!product) return false;
  return Boolean(
    product.product_type ||
      product.grade ||
      product.dimensions ||
      product.standard,
  );
}

function normalizeSuggestions(values: readonly string[] | undefined) {
  return (values ?? []).filter((value) => value.trim().length > 0);
}

export function ProductFormModal({
  inKit = false,
  open,
  product,
  isSaving,
  error,
  materialSuggestions,
  supplyTypes,
  laborRoles = [],
  canCreateSupplyType = false,
  canChangeReference = false,
  onSupplyTypeCreated,
  onSuppliersChanged,
  onOpenChange,
  onSubmit,
}: Readonly<ProductFormModalProps & { inKit?: boolean }>) {
  const [form, setForm] = useState<ProductFormState>(() =>
    initialFormState(product),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const isEditing = product !== null;
  const isDraft = product?.catalogue_status === "draft";
  // Quotes, requests and orders name an article by its reference: once given it is not retyped with the rest.
  const [referenceUnlocked, setReferenceUnlocked] = useState(false);
  const hasReference = Boolean(product?.reference?.trim());
  const referenceLocked = isEditing && hasReference && !referenceUnlocked;
  // A draft is completed before it is validated: its technical details start unfolded.
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(
    () => hasTechnicalDetails(product) || isDraft,
  );
  const [submitIntent, setSubmitIntent] = useState<"save" | "validate">("save");
  const [createdSupplyTypes, setCreatedSupplyTypes] = useState<ProductSupplyType[]>([]);
  const supplyTypeSelectRef = useRef<HTMLSelectElement>(null);
  const supplyTypeCreation = useSupplyTypeCreation({
    selectRef: supplyTypeSelectRef,
    onCreated: (item) => {
      setCreatedSupplyTypes((current) => [...current, item]);
      setField("supply_type_id", item.id);
      onSupplyTypeCreated?.(item);
    },
  });

  const title = useMemo(
    () => (isEditing ? "Modifier le produit" : "Ajouter un produit"),
    [isEditing],
  );

  const materialOptions = useMemo(
    () => normalizeSuggestions(materialSuggestions),
    [materialSuggestions],
  );

  const supplyTypeOptions = useMemo(() => {
    const byId = new Map<string, ProductSupplyType>();
    for (const supplyType of [...(supplyTypes ?? []), ...createdSupplyTypes]) {
      byId.set(supplyType.id, supplyType);
    }
    return [...byId.values()].sort((left, right) => left.name.localeCompare(right.name, "fr"));
  }, [createdSupplyTypes, supplyTypes]);

  // The rule of the server, applied to what is typed: only a draft is held back by it.
  const missingForValidation = useMemo(
    () =>
      isDraft
        ? missingProductValidationFields({
            product_type: form.product_type,
            material: form.material,
            unit: form.unit,
            supply_type_id: form.supply_type_id,
          })
        : [],
    [form.material, form.product_type, form.supply_type_id, form.unit, isDraft],
  );
  const blocksValidation = (field: ProductValidationField) => missingForValidation.includes(field);
  const canValidate = isDraft && missingForValidation.length === 0;

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const wantsValidation =
      submitter instanceof HTMLButtonElement && submitter.value === "validate";
    if (wantsValidation && !canValidate) return;

    const designation = form.designation.trim();
    if (!designation) {
      setLocalError("La désignation est obligatoire.");
      return;
    }

    const rawPrice = form.unit_price_euros.trim();
    const unitPriceCents =
      rawPrice.length === 0 ? 0 : parseEuroToCents(rawPrice);
    if (unitPriceCents === null || unitPriceCents < 0) {
      setLocalError("Le prix de référence doit être un montant positif ou nul.");
      return;
    }

    const numbers = {} as Record<LayingField, number | null>;
    for (const field of Object.keys(LAYING_NUMBER_LABELS) as LayingField[]) {
      const parsed = parseLayingNumber(form[field]);
      if (parsed === undefined) {
        setLocalError(`${LAYING_NUMBER_LABELS[field]} doit être un nombre positif ou nul.`);
        return;
      }
      numbers[field] = parsed;
    }
    const laying = { ...numbers, labor_role_id: form.labor_role_id || null };
    // An article whose values were read sends them all (null clears one); otherwise only those filled in.
    const layingKnown = product !== null && product.labor_hours_per_unit !== undefined;
    const layingPayload = Object.fromEntries(
      Object.entries(laying).filter(([, value]) => layingKnown || value !== null),
    ) as Partial<typeof laying>;

    const unit = form.unit.trim();
    setSubmitIntent(wantsValidation ? "validate" : "save");

    await onSubmit({
      reference: nullableText(form.reference),
      designation,
      product_type: nullableText(form.product_type),
      material: nullableText(form.material),
      grade: nullableText(form.grade),
      dimensions: nullableText(form.dimensions),
      standard: nullableText(form.standard),
      ...(unit || !isDraft ? { unit: unit || "u" } : {}),
      unit_price_cents: unitPriceCents,
      is_active: form.is_active,
      supply_type_id: form.supply_type_id || null,
      ...layingPayload,
      ...(wantsValidation ? { catalogue_status: "validated" as const } : {}),
    });
  }

  function setField<K extends keyof ProductFormState>(key: K, value: ProductFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  const fields = (
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="min-h-0 flex-1 gap-6 overflow-y-auto px-6 py-6 sm:px-6">
            {isDraft ? (
              <Alert variant="warning" id={DRAFT_STATUS_ID}>
                <p className="font-semibold">
                  Brouillon : cet article n’est pas proposé dans les chiffrages tant qu’il n’est pas validé.
                </p>
                <p className="mt-1">
                  {missingForValidation.length > 0
                    ? productValidationMessage(missingForValidation)
                    : "La famille, le type, la matière et l’unité sont renseignés : l’article peut être validé."}
                </p>
              </Alert>
            ) : null}

            <fieldset>
              <legend className="text-sm font-semibold text-foreground">Identification</legend>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-reference">Référence</FieldLabel>
                  <Input
                    id="product-reference"
                    autoComplete="off"
                    placeholder="Ex. Tub.I4S.50"
                    aria-describedby="product-reference-hint"
                    readOnly={referenceLocked}
                    value={form.reference}
                    onChange={(event) => setField("reference", event.target.value)}
                  />
                  <FieldDescription id="product-reference-hint" className="text-xs">
                    {referenceLocked
                      ? "Référence interne figée après la création : devis, demandes et commandes s’y rattachent."
                      : isEditing && hasReference
                        ? "L’ancienne référence ne retrouvera plus cet article. Changez-la seulement pour corriger une erreur."
                        : "Référence interne de l’article, distincte des références fournisseur."}
                  </FieldDescription>
                  {referenceLocked && canChangeReference ? (
                    <div>
                      <Button variant="outline" size="sm" onClick={() => setReferenceUnlocked(true)}>
                        Corriger la référence
                      </Button>
                    </div>
                  ) : null}
                  {product && !inKit ? (
                    <ProductWorkbookCode
                      productId={product.id}
                      code={product.workbook_source_reference}
                      reference={product.reference}
                      canForget={canChangeReference}
                    />
                  ) : null}
                  <ProductReferenceSuggestion
                    enabled={open && !isEditing}
                    value={form.reference}
                    identity={form}
                    onUse={(reference) => setField("reference", reference)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-designation">Désignation *</FieldLabel>
                  <Input
                    id="product-designation"
                    autoComplete="off"
                    placeholder="Ex. Tube inox 304L DN50"
                    required
                    value={form.designation}
                    onChange={(event) => setField("designation", event.target.value)}
                  />
                </div>
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-sm font-semibold text-foreground">Classement</legend>
              <p className="mt-1 text-xs text-muted-foreground">
                La famille fixe le coefficient FO des lignes de devis. Elle filtre le référentiel, comme la matière.
              </p>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2 md:col-span-2">
                  <FieldLabel htmlFor="product-supply-type">Famille</FieldLabel>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <NativeSelect
                      ref={supplyTypeSelectRef}
                      id="product-supply-type"
                      wrapperClassName="sm:flex-1"
                      className={cn(
                        blocksValidation("supply_type_id") && MISSING_FOR_VALIDATION_CLASS,
                      )}
                      aria-describedby={describedBy(
                        supplyTypeOptions.length === 0 && "product-supply-type-empty-hint",
                        blocksValidation("supply_type_id") && VALIDATION_HINT_IDS.supply_type_id,
                      )}
                      value={form.supply_type_id}
                      onChange={(event) => setField("supply_type_id", event.target.value)}
                    >
                      <option value="">Non classée</option>
                      {supplyTypeOptions.map((supplyType) => (
                        <option key={supplyType.id} value={supplyType.id}>
                          {supplyType.name}
                        </option>
                      ))}
                    </NativeSelect>
                    {canCreateSupplyType ? (
                      <NewSupplyTypeButton creation={supplyTypeCreation} idPrefix="product" />
                    ) : null}
                  </div>
                  {supplyTypeOptions.length === 0 ? (
                    <FieldDescription id="product-supply-type-empty-hint" className="text-xs">
                      {canCreateSupplyType
                        ? "Aucune famille n’existe encore. Créez-en une avec « Nouvelle famille »."
                        : "Aucune famille n’existe encore : un administrateur peut en créer une."}
                    </FieldDescription>
                  ) : null}
                  {blocksValidation("supply_type_id") ? (
                    <ValidationHint field="supply_type_id" />
                  ) : null}
                  {canCreateSupplyType ? (
                    <NewSupplyTypePanel creation={supplyTypeCreation} idPrefix="product" />
                  ) : null}
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-type">Type</FieldLabel>
                  <Input
                    id="product-type"
                    placeholder="Ex. Coude, té, manchon"
                    className={cn(blocksValidation("product_type") && MISSING_FOR_VALIDATION_CLASS)}
                    aria-describedby={describedBy(
                      blocksValidation("product_type") && VALIDATION_HINT_IDS.product_type,
                    )}
                    value={form.product_type}
                    onChange={(event) => setField("product_type", event.target.value)}
                  />
                  {blocksValidation("product_type") ? <ValidationHint field="product_type" /> : null}
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-material">Matière</FieldLabel>
                  <Input
                    id="product-material"
                    list={materialOptions.length > 0 ? "product-material-options" : undefined}
                    placeholder="Ex. Inox"
                    className={cn(blocksValidation("material") && MISSING_FOR_VALIDATION_CLASS)}
                    aria-describedby={describedBy(
                      blocksValidation("material") && VALIDATION_HINT_IDS.material,
                    )}
                    value={form.material}
                    onChange={(event) => setField("material", event.target.value)}
                  />
                  {materialOptions.length > 0 ? (
                    <datalist id="product-material-options">
                      {materialOptions.map((option) => (
                        <option key={option} value={option} />
                      ))}
                    </datalist>
                  ) : null}
                  {blocksValidation("material") ? <ValidationHint field="material" /> : null}
                </div>

              </div>
            </fieldset>

            <fieldset>
              <legend className="text-sm font-semibold text-foreground">
                Unité et prix de référence
              </legend>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-unit">Unité</FieldLabel>
                  <NativeSelect
                    id="product-unit"
                    disabled={inKit}
                    className={cn(blocksValidation("unit") && MISSING_FOR_VALIDATION_CLASS)}
                    aria-describedby={describedBy(
                      blocksValidation("unit") && VALIDATION_HINT_IDS.unit,
                      // The packagings section says there why the unit should not change (its notice, when shown).
                      product && PRODUCT_PACKAGINGS_UNIT_NOTICE_ID,
                    )}
                    value={form.unit}
                    onChange={(event) => setField("unit", event.target.value)}
                  >
                    {isDraft ? <option value="">À renseigner</option> : null}
                    <option value="u">Unité (u)</option>
                    <option value="ml">Mètre linéaire (ml)</option>
                    <option value="m2">Mètre carré (m²)</option>
                    <option value="kg">Kilogramme (kg)</option>
                    <option value="h">Heure (h)</option>
                    {/* An imported unit outside the usual list is shown as it is, not as the first option. */}
                    {form.unit && !KNOWN_UNITS.includes(form.unit) ? (
                      <option value={form.unit}>{form.unit}</option>
                    ) : null}
                  </NativeSelect>
                  {blocksValidation("unit") ? <ValidationHint field="unit" /> : null}
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-price">Prix de référence HT</FieldLabel>
                  <div className="relative">
                    <Input
                      id="product-price"
                      className="pr-12"
                      readOnly={isEditing}
                      inputMode="decimal"
                      placeholder="0,00"
                      aria-describedby="product-price-hint"
                      value={form.unit_price_euros}
                      onChange={(event) => setField("unit_price_euros", event.target.value)}
                    />
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-sm text-subtle-foreground"
                    >
                      EUR
                    </span>
                  </div>
                  <FieldDescription id="product-price-hint" className="text-xs">
                    {isEditing
                      ? "Utilisez « Examiner le prix » dans le catalogue pour valider une moyenne fournisseur ou justifier un autre prix."
                      : "Prix initial facultatif. Les offres fournisseurs permettront ensuite de proposer une référence à valider."}
                  </FieldDescription>
                </div>
              </div>
            </fieldset>

            <fieldset>
              <legend className="text-sm font-semibold text-foreground">Pose</legend>
              <p id="product-laying-hint" className="mt-1 text-xs text-muted-foreground">
                Repris par une ligne d’ouvrage liée à l’article, où ils restent modifiables. Vide : non renseigné.
              </p>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-labor-hours">Temps de pose (h par unité)</FieldLabel>
                  <Input
                    id="product-labor-hours"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Ex. 0,25"
                    aria-describedby="product-laying-hint"
                    value={form.labor_hours_per_unit}
                    onChange={(event) => setField("labor_hours_per_unit", event.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-labor-role">Rôle de main-d’œuvre</FieldLabel>
                  <NativeSelect
                    id="product-labor-role"
                    aria-describedby="product-laying-hint"
                    value={form.labor_role_id}
                    onChange={(event) => setField("labor_role_id", event.target.value)}
                  >
                    <option value="">Non renseigné</option>
                    {laborRoles.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                    {/* The role of another member, or one archived since: kept as it is. */}
                    {form.labor_role_id && !laborRoles.some((role) => role.id === form.labor_role_id) ? (
                      <option value={form.labor_role_id}>Rôle actuel (hors de votre liste)</option>
                    ) : null}
                  </NativeSelect>
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-k-fo">K FO</FieldLabel>
                  <Input
                    id="product-k-fo"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Ex. 1,10"
                    aria-describedby="product-laying-hint"
                    value={form.default_k_fo}
                    onChange={(event) => setField("default_k_fo", event.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-k-mo">K MO</FieldLabel>
                  <Input
                    id="product-k-mo"
                    inputMode="decimal"
                    autoComplete="off"
                    placeholder="Ex. 1,00"
                    aria-describedby="product-laying-hint"
                    value={form.default_k_mo}
                    onChange={(event) => setField("default_k_mo", event.target.value)}
                  />
                </div>
              </div>
            </fieldset>

            {product ? (
              <ProductPackagings productId={product.id} unit={form.unit} savedUnit={product.unit ?? null} />
            ) : null}

            <details
              className="group border-t border-border pt-4"
              open={showTechnicalDetails}
              onToggle={(event) => setShowTechnicalDetails(event.currentTarget.open)}
            >
              <summary className="flex cursor-pointer list-none items-start justify-between gap-4 rounded-control text-left outline-none focus-visible:ring-2 focus-visible:ring-primary [&::-webkit-details-marker]:hidden">
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-foreground">
                    Détails techniques (optionnel)
                  </span>
                  <span className="mt-1 block text-xs text-muted-foreground">
                    Améliorent la recherche et les suggestions de tarifs.
                  </span>
                </span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className="mt-1 size-4 shrink-0 text-muted-foreground transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>

              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-grade">Nuance</FieldLabel>
                  <Input
                    id="product-grade"
                    placeholder="Ex. 304L"
                    value={form.grade}
                    onChange={(event) => setField("grade", event.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-dimensions">Dimensions</FieldLabel>
                  <Input
                    id="product-dimensions"
                    placeholder="Ex. DN50 · 60,3 × 2"
                    value={form.dimensions}
                    onChange={(event) => setField("dimensions", event.target.value)}
                  />
                </div>

                <div className="flex min-w-0 flex-col gap-2">
                  <FieldLabel htmlFor="product-standard">Norme</FieldLabel>
                  <Input
                    id="product-standard"
                    placeholder="Ex. EN 10217-7"
                    value={form.standard}
                    onChange={(event) => setField("standard", event.target.value)}
                  />
                </div>
              </div>
            </details>

            {product && !inKit ? <ProductSuppliers productId={product.id} onChanged={onSuppliersChanged} /> : null}

            {product && !inKit ? <ProductAliases productId={product.id} /> : null}

            {isEditing && !inKit ? (
              <label className="flex items-center gap-4 rounded-control border border-border bg-surface-subtle px-4 py-4 text-sm text-foreground-secondary">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={form.is_active}
                  onChange={(event) => setField("is_active", event.target.checked)}
                />
                Produit actif et proposé dans les recherches et chiffrages
              </label>
            ) : null}

            {!inKit && (localError || error) ? <Alert variant="danger">{localError ?? error}</Alert> : null}
          </DialogBody>

          <DialogFooter className="mt-0 shrink-0 border-t border-border px-6 py-4 sm:px-6">
            {inKit && (localError || error) && <Alert className="max-h-[20dvh] overflow-auto" variant="danger">{localError ?? error}</Alert>}
            {inKit ? (
              <Button type="button" variant="outline" size="lg" disabled={isSaving} onClick={() => onOpenChange(false)}>
                Annuler
              </Button>
            ) : (
              <DialogClose disabled={isSaving} render={<Button variant="outline" size="lg" />}>
                Annuler
              </DialogClose>
            )}
            {isDraft ? (
              <>
                {/* First submit button of the form: Enter in a field saves the draft, it never validates. */}
                <Button
                  type="submit"
                  variant="outline"
                  size="lg"
                  disabled={isSaving}
                  loading={isSaving && submitIntent === "save"}
                >
                  Enregistrer
                </Button>
                {/* Stays focusable when disabled, so the reason (the draft notice) can be read. */}
                <Button
                  type="submit"
                  name="intent"
                  value="validate"
                  size="lg"
                  focusableWhenDisabled
                  disabled={!canValidate || isSaving}
                  loading={isSaving && submitIntent === "validate"}
                  aria-describedby={canValidate ? undefined : DRAFT_STATUS_ID}
                >
                  Enregistrer et valider
                </Button>
              </>
            ) : (
              <Button type="submit" size="lg" loading={isSaving}>
                {isEditing ? "Enregistrer" : "Ajouter le produit"}
              </Button>
            )}
          </DialogFooter>
        </form>
  );

  if (inKit) return fields;

  return (
    <Dialog closeOnOutsidePress={false} open={open} onOpenChange={onOpenChange}>
      <DialogContent size="lg" showCloseButton={false} className="gap-0 p-0 sm:p-0">
        <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-4 sm:px-6 sm:py-6">
          <DialogHeader className="pr-0">
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>
              Une désignation suffit pour créer l’article. Tout le reste peut être complété plus tard.
            </DialogDescription>
          </DialogHeader>
          <DialogClose
            disabled={isSaving}
            aria-label="Fermer le formulaire produit"
            render={<Button variant="ghost" size="icon-sm" className="shrink-0" />}
          >
            <XIcon aria-hidden="true" />
          </DialogClose>
        </div>

        {fields}
      </DialogContent>
    </Dialog>
  );
}
