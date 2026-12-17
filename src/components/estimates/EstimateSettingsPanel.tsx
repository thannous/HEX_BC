"use client";

import { Disclosure } from "@/components/ui/disclosure";
import { preliminaryOffer, togglePreliminary, withPreliminary } from "@/lib/estimates/preliminary";
import { BASIS_TITLE } from "@/lib/estimates/offer-basis";
import { legacyPricingInputs, settingsAnchor } from "@/lib/estimates/settings-anchor";
import { ExclusionsProposalContext, useProposalSaveShortcut } from "./editor/proposal-context";
import { useContext, useEffect, useState } from "react";
import { NumberInput, parseLocalizedNumberInput } from "@/components/ui-legacy/NumberInput";
import { MarginTiersExplanation } from "@/components/estimates/MarginTiersExplanation";
import { getCommercialRoundingOptions } from "@/components/estimates/rounding-options";
import {
  EstimateV3SettingsSection,
  SETTINGS_FIELDS_COLUMN_CLASS,
  SETTINGS_SECTION_HEADER_CLASS,
  SETTINGS_SECTION_TITLE_CLASS,
} from "@/components/estimates/v3/EstimateV3SettingsSection";
import type { EstimateV3SettingsController } from "@/hooks/useEstimateV3Settings";
import {
  SUPPORTED_ESTIMATE_CURRENCIES,
  formatCurrency,
  parseCurrencyToCents,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import type {
  EstimateTotals,
  MarginMode,
} from "@/lib/estimate-calculations";
import {
  parseNonNegativeNumberInput,
  parseRatePercentDraft,
} from "@/lib/estimates/editor-values";
import { getMarginTiers, type MarginTier } from "@/lib/estimates/margin-tiers";
import { appendOfferReserveParagraph } from "@/lib/estimates/offer-choice";
import { planProvisionalQuantityMentions, provisionalMentionsOverflowMessage } from "@/lib/estimates/provisional-quantity";
import { planExclusionRecall, type ExclusionRecallLine } from "@/lib/estimates/offer-limits-recall";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input, controlSizes, controlSurface } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { Loader2Icon } from "lucide-react";
import { type DiscountMode, type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

type EstimateSettingsPanelProps = {
  projectName: string;
  versionNumber: number;
  settings: EstimateSettingsState;
  totals: EstimateTotals | null;
  isSaving: boolean;
  isReadOnly: boolean;
  isFrozen?: boolean;
  storedMarginMultiplier?: number;
  error: string | null;
  onChange: (patch: Partial<EstimateSettingsState>) => void;
  onSave: () => void;
  /**
   * Lot 2, sous-lot 2.6 : réglages d'une v3 (`useEstimateV3Settings`). Présent, il remplace les blocs
   * marge, remise, TVA et arrondi par `EstimateV3SettingsSection` et porte les champs communs ; absent
   * (v1), le panneau est inchangé.
   */
  v3?: EstimateV3SettingsController | null;
  /**
   * TI-682, lot C, PR 4 : titres des lignes réservées dans l'offre ; présents, un bouton insère dans les précisions
   * le paragraphe qui les liste, éditable.
   */
  reservedLineTitles?: readonly string[];
  /**
   * TI-682, lot C, PR 5 : phrases « quantité provisionnelle » des lignes déclarées, écrites d'après les lignes actuelles ;
   * un bouton ajoute aux précisions celles qui n'y sont pas (l'envoi les exige).
   */
  provisionalQuantityMentions?: readonly string[];
  /**
   * Lignes « Pour mémoire », « Non chiffrée » réservées et « Hors lot » : la mention reste sur la ligne, et un bouton
   * rappelle sous « Non compris » celles que les précisions ne citent pas encore.
   */
  exclusionRecallLines?: readonly ExclusionRecallLine[];
};

/** Champs communs à tous les moteurs (identité, validité, devise, régime de TVA). */
type CommonSettingsPatch = Partial<Pick<EstimateSettingsState, "title" | "date_devis" | "exclusions" | "validite_jours" | "currency">> & {
  contractor_role?: "principal" | "subcontractor";
};

const MARGIN_SUGGESTIONS = [1.05, 1.1, 1.2, 1.3, 1.5];
const DEFAULT_TAX_BP = 2000;
const GLOSSARY_DISMISSED_STORAGE_KEY = "est-glossary-dismissed";
const NUMBER_INPUT_CLASS = cn(controlSurface, controlSizes.md, "w-full");
const FIELD_CLASS = "flex min-w-0 flex-col gap-2";
const READ_ONLY_INPUT_CLASS = "border-transparent bg-surface-subtle text-foreground-secondary shadow-none";
const GROUP_TITLE_CLASS = "text-sm font-medium text-foreground";
const SECTION_CLASS = "mt-8 space-y-6 border-t border-border pt-8";
const SECTION_TITLE_CLASS = SETTINGS_SECTION_TITLE_CLASS;
const CHIP_FOCUS_CLASS =
  "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50";

function chipClassName(active: boolean) {
  return cn("estimate-chip", active && "estimate-chip--active", CHIP_FOCUS_CLASS);
}

function formatMarginMultiplier(multiplier: number) {
  return multiplier.toFixed(2);
}

function sortMarginTiers(tiers: MarginTier[]) {
  return [...tiers].sort((left, right) => {
    if (left.threshold_cents !== right.threshold_cents) {
      return left.threshold_cents - right.threshold_cents;
    }
    return (left.position ?? 0) - (right.position ?? 0);
  });
}

function parseIntegerNumberInput(value: string) {
  const parsedValue = parseLocalizedNumberInput(value);
  if (parsedValue === null) {
    return null;
  }

  return Number.isInteger(parsedValue) && parsedValue >= 0 ? parsedValue : null;
}

export function EstimateSettingsPanel({
  projectName,
  versionNumber,
  settings,
  totals,
  isSaving,
  isReadOnly,
  isFrozen = false,
  storedMarginMultiplier,
  error,
  onChange,
  onSave,
  v3 = null,
  reservedLineTitles = [],
  provisionalQuantityMentions = [],
  exclusionRecallLines = [],
}: EstimateSettingsPanelProps) {
  // Replié par défaut : le glossaire ne s'affiche que si l'utilisateur l'a ouvert (choix mémorisé).
  const [glossaryDismissed, setGlossaryDismissed] = useState(true);
  // v3 : les champs communs sont ceux du brouillon v3, seule source de sa charge ; v1 : inchangés.
  const proposed = useContext(ExclusionsProposalContext);
  const [addition, setAddition] = useState(proposed?.text ?? null);
  useProposalSaveShortcut(Boolean(proposed && addition !== null));
  const commonSettings = v3?.draft ?? settings;
  const { references, limits, preliminary } = preliminaryOffer(commonSettings.exclusions);
  const compose = (body: string) => withPreliminary(references, body, preliminary);
  const toggled = togglePreliminary(commonSettings.exclusions);
  const changeCommon: (patch: CommonSettingsPatch) => void = v3 ? v3.updateDraft : onChange;
  // PR 5 : les phrases manquantes, ajoutées après le texte ; quand elles ne tiennent pas dans les 5 000 caractères des
  // précisions, rien n'est inséré (jamais de troncature) et l'écran dit combien de caractères manquent.
  const provisionalPlan = planProvisionalQuantityMentions(commonSettings.exclusions, provisionalQuantityMentions);
  const missingProvisionalMentions = provisionalPlan.missing;
  const recallPlan = planExclusionRecall(commonSettings.exclusions, exclusionRecallLines);
  const commonDisabled = isReadOnly || (v3 !== null && v3.draft === null);

  useEffect(() => {
    try {
      const opened = localStorage.getItem(GLOSSARY_DISMISSED_STORAGE_KEY) === "0";
      if (!opened) return;
      const rafId = window.requestAnimationFrame(() => setGlossaryDismissed(false));
      return () => window.cancelAnimationFrame(rafId);
    } catch {
      return undefined;
    }
  }, []);

  const taxEnabled = settings.tax_rate_bp > 0;
  const taxRatePercent = settings.tax_rate_bp / 100;
  const { options: roundingOptions, value: roundingValue } = getCommercialRoundingOptions(
    settings.currency,
    settings.rounding_mode,
    settings.rounding_step_cents
  );
  const marginMode: MarginMode = settings.margin_mode ?? "fixed";
  const marginTiers = sortMarginTiers(
    settings.margin_tiers?.length ? settings.margin_tiers : getMarginTiers()
  );
  const discountMode: DiscountMode =
    settings.discount_mode === "cascade" ? "cascade" : "simple";
  const globalCoefficient = Number.isFinite(settings.global_coefficient ?? NaN)
    ? Math.max(settings.global_coefficient ?? 1, 0)
    : 1;
  const contractorRoleField = (
    <div className={FIELD_CLASS}>
      <FieldLabel htmlFor="estimate-contractor-role">Régime de TVA</FieldLabel>
      <NativeSelect
        id="estimate-contractor-role"
        disabled={commonDisabled}
        value={commonSettings.contractor_role ?? "principal"}
        aria-describedby={commonSettings.contractor_role === "subcontractor" ? "estimate-contractor-role-hint" : undefined}
        onChange={(event) =>
          changeCommon({
            contractor_role:
              event.target.value === "subcontractor"
                ? "subcontractor"
                : "principal",
          })
        }
      >
        <option value="principal">
          Entreprise principale — TVA facturée
        </option>
        <option value="subcontractor">
          Autoliquidation — travaux immobiliers sous-traités éligibles
        </option>
      </NativeSelect>
      {commonSettings.contractor_role === "subcontractor" ? (
        <div id="estimate-contractor-role-hint" className="space-y-1">
          <p className="text-xs text-muted-foreground">
            À sélectionner uniquement pour une sous-traitance de travaux immobiliers relevant de l’article 283, 2 nonies du CGI. Le devis est alors émis hors taxe avec la mention « Autoliquidation » ; la TVA est due par le preneur.
          </p>
          <p className="text-xs font-medium text-warning">
            Vérifiez le contrat : le nettoyage faisant l’objet d’un contrat
            séparé, la fabrication ou fourniture de biens, la location
            d’engins et les prestations intellectuelles ne relèvent pas
            automatiquement de ce régime.
          </p>
        </div>
      ) : null}
      {/*
        EST-E27 — D2 : le logiciel PROPOSE le régime, il ne le déduit
        jamais. Les exclusions du dispositif (nettoyage sous contrat
        séparé, fabrication de matériaux, prestations intellectuelles,
        location d'engins) dépendent de la nature du CONTRAT, que
        l'application ne connaît pas. L'arbitrage revient à l'utilisateur.
      */}
    </div>
  );

  const commonSections = (
    <>
      <section aria-labelledby="estimate-quote-section-title" className={SECTION_CLASS}>
        <h3 id="estimate-quote-section-title" className={SECTION_TITLE_CLASS}>Informations du devis</h3>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className={cn(FIELD_CLASS, "sm:col-span-2")}>
          <FieldLabel htmlFor="estimate-title">Titre</FieldLabel>
          <Input
            id="estimate-title"
            value={commonSettings.title}
            disabled={commonDisabled}
            onChange={(event) => changeCommon({ title: event.target.value })}
          />
        </div>

        <div className={FIELD_CLASS}>
          <FieldLabel htmlFor="estimate-date">Date devis</FieldLabel>
          <Input
            id="estimate-date"
            type="date"
            value={commonSettings.date_devis}
            disabled={commonDisabled}
            onChange={(event) => changeCommon({ date_devis: event.target.value })}
          />
        </div>

        <div className={FIELD_CLASS}>
          <FieldLabel htmlFor="estimate-validite">Validité (jours)</FieldLabel>
          <NumberInput
            id="estimate-validite"
            className={NUMBER_INPUT_CLASS}
            min={1}
            value={commonSettings.validite_jours}
            disabled={commonDisabled}
            parseValue={parseIntegerNumberInput}
            emptyValue={0}
            onValueChange={(validite_jours) => changeCommon({ validite_jours })}
          />
        </div>

        <div className={FIELD_CLASS}>
          <FieldLabel htmlFor="estimate-currency">Devise</FieldLabel>
          <NativeSelect
            id="estimate-currency"
            value={commonSettings.currency}
            disabled={commonDisabled}
            onChange={(event) =>
              changeCommon({
                currency: event.target.value as SupportedEstimateCurrency,
              })
            }
          >
            {SUPPORTED_ESTIMATE_CURRENCIES.map((currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ))}
          </NativeSelect>
        </div>

        <div className={cn(FIELD_CLASS, "sm:col-span-2")}>
          <FieldLabel htmlFor="estimate-project-name">Projet</FieldLabel>
          <Input
            id={settingsAnchor("general", false)!}
            className={READ_ONLY_INPUT_CLASS}
            value={projectName}
            readOnly
          />
        </div>

        <div className={FIELD_CLASS}>
          <FieldLabel htmlFor="estimate-version">Version</FieldLabel>
          <Input
            id="estimate-version"
            className={READ_ONLY_INPUT_CLASS}
            value={`V${versionNumber}`}
            readOnly
          />
        </div>
      </div>
      </section>

      <section className={SECTION_CLASS}>
      {references.length > 0 && <Disclosure label={BASIS_TITLE} count={references.length} className="mb-4 text-sm">
        <p className="my-2 text-muted-foreground">Liste figée pour cette version. Pour la modifier, ouvrez le dossier de l’affaire.</p>
        <ul className="list-disc pl-4">{references.map((name,i) => <li key={i} className="wrap-anywhere">{name}</li>)}</ul>
      </Disclosure>}
      <div className={FIELD_CLASS} data-testid="estimate-exclusions-section">
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={preliminary} disabled={commonDisabled || toggled.length > 5000}
            onChange={() => changeCommon({ exclusions: toggled })} />
          Préchiffrage sans valeur contractuelle
        </label>
        {toggled.length > 5000 && <p className="text-xs">Raccourcissez les précisions pour ajouter la mention.</p>}
        <FieldLabel htmlFor="estimate-exclusions" className={cn(SECTION_TITLE_CLASS, "text-foreground!")}>
          Précisions et exclusions particulières
        </FieldLabel>
        <FieldDescription id="estimate-exclusions-hint" className="text-xs">
          Indiquez les prestations et limites propres à cette offre. En tête, commencez vos lignes par « Résumé : » ou « Historique : » pour les afficher en couverture.
          Sous le titre « Travaux supplémentaires », saisissez une ligne par taux au format « Intervention | 50 € HT/h ».
          Terminez par « Délai d’exécution : » suivi du délai (160 caractères maximum) pour l’afficher sous le total.
        </FieldDescription>
        <Textarea
          id={settingsAnchor("exclusions", false)!}
          className="min-h-24 resize-y text-sm"
          value={limits}
          disabled={commonDisabled}
          maxLength={Math.max(0, 5001 - compose("x").length)}
          aria-describedby="estimate-exclusions-hint"
          placeholder="Ex. : cordiste, DOE, équilibrage, calorifuge des robinetteries…"
          onChange={(event) => changeCommon({ exclusions: compose(event.target.value) })}
        />
        {proposed && addition !== null && !commonDisabled && (
          <div className="space-y-2">
            <FieldLabel htmlFor="estimate-proposed-exclusions">Texte proposé à ajouter</FieldLabel>
            <Textarea id="estimate-proposed-exclusions" value={addition} maxLength={5000}
              onChange={event => setAddition(event.target.value)} />
            <Button type="button" onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} disabled={!addition.trim() || [commonSettings.exclusions, addition].filter(Boolean).join("\n").length > 5000}
              onClick={() => {
                if (!proposed.session.valid()) return;
                proposed.session.finish();
                changeCommon({ exclusions: [commonSettings.exclusions, addition].filter(Boolean).join("\n") });
                setAddition(null);
              }}>Ajouter aux précisions</Button>
          </div>
        )}
        {reservedLineTitles.length > 0 && !commonDisabled ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => changeCommon({
                exclusions: appendOfferReserveParagraph(commonSettings.exclusions, reservedLineTitles),
              })}
            >
              Insérer les réserves dans les précisions
            </Button>
            <span className="text-xs text-muted-foreground">
              {reservedLineTitles.length} ligne{reservedLineTitles.length > 1 ? "s" : ""} réservée
              {reservedLineTitles.length > 1 ? "s" : ""} : l&apos;offre doit le dire ici.
            </span>
          </div>
        ) : null}
        {recallPlan.missing.length > 0 && !commonDisabled ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="estimate-exclusion-recall">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={recallPlan.overflow > 0}
              onClick={() => {
                if (recallPlan.overflow === 0) changeCommon({ exclusions: recallPlan.text });
              }}
            >
              Rappeler les lignes PM, NC et HL
            </Button>
            <span className="text-xs text-muted-foreground">
              {recallPlan.missing.length} ligne{recallPlan.missing.length > 1 ? "s" : ""} « Pour mémoire », « Non chiffrée » ou
              « Hors lot » à rappeler sous « Non compris ».
            </span>
            {recallPlan.overflow > 0 ? (
              <p role="alert" className="w-full text-xs text-danger" data-testid="estimate-exclusion-recall-overflow">
                Le rappel ne tient pas dans les 5000 caractères des précisions : il manque {recallPlan.overflow} caractère
                {recallPlan.overflow > 1 ? "s" : ""}. Rien n&apos;est inséré : raccourcissez le texte ou des titres de ligne.
              </p>
            ) : null}
          </div>
        ) : null}
        {missingProvisionalMentions.length > 0 && !commonDisabled ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="estimate-provisional-mentions">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={provisionalPlan.overflow > 0}
              onClick={() => {
                if (provisionalPlan.overflow === 0) changeCommon({ exclusions: provisionalPlan.text });
              }}
            >
              Insérer les mentions de quantité provisionnelle
            </Button>
            <span className="text-xs text-muted-foreground">
              {missingProvisionalMentions.length} mention{missingProvisionalMentions.length > 1 ? "s" : ""} à écrire : l&apos;envoi
              attend la phrase de chaque ligne telle qu&apos;elle est aujourd&apos;hui ; retirez une phrase devenue fausse.
            </span>
            {provisionalPlan.overflow > 0 ? (
              <p role="alert" className="w-full text-xs text-danger" data-testid="estimate-provisional-mentions-overflow">
                {provisionalMentionsOverflowMessage(provisionalPlan.overflow, "insert")}
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      </section>
    </>
  );

  const glossary = (
    <>
      <button
        type="button"
        className="rounded-tag text-xs font-medium text-info underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        aria-expanded={!glossaryDismissed}
        aria-controls="estimate-glossary"
        onClick={() => {
          const dismissed = !glossaryDismissed;
          setGlossaryDismissed(dismissed);
          try { localStorage.setItem(GLOSSARY_DISMISSED_STORAGE_KEY, dismissed ? "1" : "0"); } catch {}
        }}
      >
        Glossaire
      </button>
      {!glossaryDismissed && (
        <p id="estimate-glossary" className="basis-full rounded-control bg-surface-subtle px-4 py-2 text-xs text-muted-foreground">
          <strong>FO</strong> fourniture · <strong>MO</strong> main-d&apos;œuvre · <strong>K</strong> coefficient
          multiplicateur · <strong>HT</strong> hors taxes · <strong>TTC</strong> toutes taxes comprises
        </p>
      )}
    </>
  );

  return (
    <Card className="p-card">
      {error && (
        <Alert variant="danger" className="mb-6">
          {error}
        </Alert>
      )}

      {v3 ? (
        <EstimateV3SettingsSection
          controller={v3}
          fallbackCurrency={settings.currency}
          isReadOnly={isReadOnly}
          isSaving={isSaving}
          onSave={onSave}
          contractorRoleField={contractorRoleField}
          commonSections={commonSections}
          headingAside={glossary}
        />
      ) : (
      <div className="estimate-settings-grid flex flex-col-reverse gap-6 lg:grid lg:grid-cols-3 lg:gap-8">
        <div className={SETTINGS_FIELDS_COLUMN_CLASS}>
          <section aria-labelledby="estimate-pricing-section-title" className="space-y-6">
          <div className={SETTINGS_SECTION_HEADER_CLASS}>
            <h3 id="estimate-pricing-section-title" className={SECTION_TITLE_CLASS}>Prix et taxes</h3>
            {glossary}
          </div>
          <div role="group" aria-labelledby="estimate-margin-mode-label">
            <p id={settingsAnchor("margin", false)!} className={GROUP_TITLE_CLASS}>
              Mode de marge
            </p>
            <div className="estimate-chip-row mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                className={chipClassName(marginMode === "fixed")}
                aria-pressed={marginMode === "fixed"}
                disabled={isReadOnly}
                onClick={() => onChange({ margin_mode: "fixed" })}
              >
                Marge fixe
              </button>
              <button
                type="button"
                className={chipClassName(marginMode === "tiered")}
                aria-pressed={marginMode === "tiered"}
                disabled={isReadOnly}
                onClick={() => onChange({ margin_mode: "tiered" })}
              >
                Marge par tranche
              </button>
            </div>
          </div>

          {marginMode === "fixed" ? (
            <div className={FIELD_CLASS}>
              <FieldLabel htmlFor={legacyPricingInputs.margin}>Marge</FieldLabel>
              <div id="estimate-margin-hint" className="space-y-1 text-xs text-muted-foreground">
                <p>Multiplicateur appliqué au coût. Ex. : 1.20 = marge de 20 %.</p>
                <p>Ex. : coût 1 000 € × 1.20 = vente 1 200 € (200 € de marge)</p>
              </div>
              <div className="flex items-center gap-4">
                <NumberInput
                  id={legacyPricingInputs.margin}
                  className={cn(NUMBER_INPUT_CLASS, "flex-1")}
                  step="0.01"
                  min={0}
                  value={settings.margin_multiplier}
                  disabled={isReadOnly}
                  aria-describedby="estimate-margin-hint"
                  parseValue={parseNonNegativeNumberInput}
                  emptyValue={0}
                  onValueChange={(margin_multiplier) =>
                    onChange({ margin_multiplier })
                  }
                />
                <span className="shrink-0 rounded-control border border-border bg-surface-subtle px-4 py-2 text-sm font-medium text-foreground-secondary">
                  {settings.margin_multiplier > 0
                    ? `${((settings.margin_multiplier - 1) * 100).toFixed(0)}%`
                    : "0%"}
                </span>
              </div>
              <div
                role="group"
                aria-label="Coefficients de marge suggérés"
                className="estimate-chip-row mt-1 flex flex-wrap gap-2"
              >
                {MARGIN_SUGGESTIONS.map((value) => (
                  <button
                    key={value}
                    type="button"
                    className={chipClassName(settings.margin_multiplier === value)}
                    aria-pressed={settings.margin_multiplier === value}
                    onClick={() => onChange({ margin_multiplier: value })}
                    disabled={isReadOnly}
                  >
                    {formatMarginMultiplier(value)}
                    <span className="sr-only">
                      {` (marge de ${((value - 1) * 100).toFixed(0)} %)`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div>
              <p className={GROUP_TITLE_CLASS}>Tranches configurées</p>
              <MarginTiersExplanation
                tiers={marginTiers}
                currency={settings.currency}
                costSubtotalCents={totals?.costSubtotalCents}
                isFrozen={isFrozen}
                storedMarginMultiplier={isFrozen ? storedMarginMultiplier : undefined}
              />
              <p className="mb-4 text-xs text-muted-foreground">
                {isFrozen
                  ? "Barème actuel, présenté à titre d'information : il ne recalcule pas ce devis figé."
                  : settings.margin_tiers?.length
                  ? "Barème de votre organisation."
                  : "Barème par défaut, faute de tranches définies pour votre organisation."}
                {" "}Un administrateur peut modifier le barème dans la section
                « Tranches de marge » ci-dessous.
              </p>
              {marginTiers.length > 0 ? (
                <div className="space-y-2">
                  {marginTiers.map((tier) => (
                    <div
                      key={`${tier.id ?? "tier"}-${tier.position ?? tier.threshold_cents}-${tier.threshold_cents}-${tier.multiplier}`}
                      className="estimate-summary__row"
                    >
                      <span>
                        À partir de{" "}
                        {formatCurrency(tier.threshold_cents, settings.currency)}
                      </span>
                      <strong>×{formatMarginMultiplier(tier.multiplier)}</strong>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Aucune tranche de marge configurée.
                </p>
              )}
            </div>
          )}

          <div id={settingsAnchor("discount", false)!}>
            {discountMode === "simple" ? (
              <div className={FIELD_CLASS}>
                <FieldLabel htmlFor={legacyPricingInputs.discount}>
                  Remise ({settings.currency} HT)
                </FieldLabel>
                <NumberInput
                  id={legacyPricingInputs.discount}
                  className={NUMBER_INPUT_CLASS}
                  step="0.01"
                  min={0}
                  value={(settings.discount_amount_cents ??
                    (settings.discount_bp != null ? totals?.discountCents : undefined) ??
                    settings.discount_cents) / 100}
                  disabled={isReadOnly}
                  formatValue={(amount) => String(amount ?? "").replace(".", settings.currency === "EUR" ? "," : ".")}
                  parseValue={(raw) => {
                    const cents = parseCurrencyToCents(raw, settings.currency);
                    return cents === null || cents < 0 ? null : cents / 100;
                  }}
                  emptyValue={0}
                  onValueChange={(discountEuros) =>
                    onChange({
                      discount_mode: "simple",
                      discount_steps: [],
                      discount_cents: Math.round(discountEuros * 100),
                      discount_amount_cents: Math.round(discountEuros * 100),
                    })
                  }
                />
                {settings.discount_amount_cents == null && (settings.discount_bp ?? 0) > 0 && (
                  <p className="text-sm text-muted-foreground">
                    Remise historique de {(settings.discount_bp ?? 0) / 100} % : elle suit le montant du devis.
                    Une nouvelle saisie fixe la remise en montant.
                  </p>
                )}
              </div>
            ) : (
              <div className="rounded-control border border-border bg-surface-subtle p-4">
                <p className="mb-2 text-sm font-semibold text-foreground">Remises historiques conservées</p>
                <p className="text-sm text-muted-foreground">
                  Ce devis conserve ses remises successives et son coefficient
                  global. Ils restent en lecture seule pour préserver les montants.
                </p>
                <p className="mt-2 text-sm text-foreground">
                  Coefficient global : ×{globalCoefficient.toFixed(2)}
                  {(settings.discount_steps ?? []).length > 0
                    ? ` · Remises : ${(settings.discount_steps ?? []).map((step) => `${step / 100} %`).join(" puis ")}`
                    : " · Aucune remise"}
                </p>
              </div>
            )}
          </div>
          {contractorRoleField}

          <div className={FIELD_CLASS}>
            <FieldLabel htmlFor="estimate-tax">TVA unique</FieldLabel>
            <div className="flex flex-wrap items-center gap-4">
              <label className="estimate-toggle">
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={taxEnabled}
                  disabled={isReadOnly}
                  onChange={(event) => {
                    if (event.target.checked) {
                      onChange({
                        tax_rate_bp: settings.tax_rate_bp || DEFAULT_TAX_BP,
                      });
                      return;
                    }
                    onChange({ tax_rate_bp: 0 });
                  }}
                />
                <span>Appliquer la TVA</span>
              </label>
              <div className="estimate-tax-input">
                <NumberInput
                  id={settingsAnchor("tax", false)!}
                  className={cn(NUMBER_INPUT_CLASS, "w-32")}
                  step="0.01"
                  min={0}
                  value={taxRatePercent}
                  // 2.3 review : le taux se lit comme à l'import (« 5,5 % », deux décimales, ≤ 100).
                  parseValue={parseRatePercentDraft}
                  emptyValue={0}
                  onValueChange={(taxRatePercentValue) =>
                    onChange({
                      tax_rate_bp: Math.round(taxRatePercentValue * 100),
                    })
                  }
                  disabled={!taxEnabled || isReadOnly}
                />
                <span aria-hidden="true" className="estimate-tax-suffix">%</span>
              </div>
            </div>
          </div>

          <div className={FIELD_CLASS}>
            <FieldLabel htmlFor="estimate-rounding">Arrondi</FieldLabel>
            <NativeSelect
              id={settingsAnchor("rounding", false)!}
              value={roundingValue}
              disabled={isReadOnly}
              aria-describedby="estimate-rounding-hint"
              onChange={(event) => {
                const option = roundingOptions.find((entry) => entry.value === event.target.value);
                if (!option || option.preserved) return;
                onChange({
                  rounding_mode: option.mode,
                  rounding_step_cents: option.step,
                });
              }}
            >
              {roundingOptions.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={option.preserved}
                >
                  {option.label}
                </option>
              ))}
            </NativeSelect>
            <FieldDescription id="estimate-rounding-hint" className="text-xs">
              Les nouveaux choix arrondissent le TTC au palier inférieur, sans
              descendre sous le HT. Un montant déjà exact reste inchangé.
              L’arrondi ne s’applique pas en autoliquidation.
            </FieldDescription>
          </div>
          </section>
          {commonSections}
        </div>

        <div className="estimate-summary">
          <div className="estimate-summary__header">
            <h3>Résumé</h3>
            <p>Calculs en temps réel</p>
          </div>

          {totals ? (
            <div className="estimate-summary__list">
              <div className="estimate-summary__row">
                <span>Coût total</span>
                <strong>
                  {formatCurrency(totals.costSubtotalCents, settings.currency)}
                </strong>
              </div>
              <div className="estimate-summary__row">
                <span>Vente HT</span>
                <strong>
                  {formatCurrency(totals.saleSubtotalCents, settings.currency)}
                </strong>
              </div>
              <div className="estimate-summary__row">
                <span>Marge appliquée</span>
                <strong>
                  ×{formatMarginMultiplier(totals.appliedMarginMultiplier)}
                </strong>
              </div>
              <div className="estimate-summary__row">
                <span>Remise</span>
                <strong>
                  -{formatCurrency(totals.discountCents, settings.currency)}
                </strong>
              </div>
              <div className="estimate-summary__row estimate-summary__row--bold">
                <span>Total HT</span>
                <strong>
                  {formatCurrency(totals.saleTotalCents, settings.currency)}
                </strong>
              </div>
              <div className="estimate-summary__row">
                <span>TVA</span>
                <strong>
                  {formatCurrency(
                    totals.adjustedTaxCents - totals.roundingAdjustmentCents,
                    settings.currency,
                  )}
                </strong>
              </div>
              {totals.roundingAdjustmentCents !== 0 ? (
                <>
                  <div className="estimate-summary__row">
                    <span>TTC calculé</span>
                    <strong>
                      {formatCurrency(
                        totals.roundedTtcCents -
                          totals.roundingAdjustmentCents,
                        settings.currency,
                      )}
                    </strong>
                  </div>
                  <div className="estimate-summary__row">
                    <span>Arrondi commercial</span>
                    <strong>
                      {totals.roundingAdjustmentCents > 0 ? "+" : "−"}
                      {formatCurrency(
                        Math.abs(totals.roundingAdjustmentCents),
                        settings.currency,
                      )}
                    </strong>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Optionnel, cet ajustement s’applique uniquement au total TTC
                    à payer.
                  </p>
                </>
              ) : null}
              <div className="estimate-summary__row estimate-summary__row--total">
                <span>TTC à payer</span>
                <strong>
                  {formatCurrency(totals.roundedTtcCents, settings.currency)}
                </strong>
              </div>
            </div>
          ) : (
            <p role="status" className="estimate-summary__placeholder">Chargement…</p>
          )}

          <Button
            variant="primary"
            size="lg"
            className="mt-4 w-full"
            onClick={onSave}
            disabled={isSaving || isReadOnly}
            aria-busy={isSaving || undefined}
          >
            {isReadOnly ? (
              "Lecture seule"
            ) : isSaving ? (
              <>
                <Loader2Icon
                  aria-hidden="true"
                  className="animate-spin motion-reduce:animate-none"
                />
                Enregistrement…
              </>
            ) : (
              "Enregistrer le paramétrage"
            )}
          </Button>
        </div>
      </div>
      )}
    </Card>
  );
}
