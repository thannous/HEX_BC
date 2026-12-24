"use client";

import { useEffect, useId, useState } from "react";
import { ExternalLinkIcon } from "lucide-react";

import { aiAccessApi, AiAccessApiError, aiAccessErrorMessage, formatAccessDate } from "@/components/ai/ai-access-api";
import { currentPageUrl, isKeyEntryPage } from "@/components/ai/page-address";
import { PageSection } from "@/components/layout/page-section";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { InfoPopover } from "@/components/ui/info-popover";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { ApiKeyAccessState, ApiKeyOfferedModel } from "@/lib/ai/access/contracts";
import { apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import { aiCeiling, formatAiCeiling } from "@/lib/ai/request-ceilings";
import { boundModelTest, formatUsd, formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import { isLocalRuntimeBuild } from "@/lib/local-runtime";

// « Clé API » in « Mon profil › Accès IA ». The key is typed in a masked field,
// sent once to the local server, and the field is emptied: the page then knows
// only the provider, the masked suffix, the place, the dates and the models the
// key last listed. Drawing the page neither decrypts the saved key nor calls
// OpenAI. Nothing here shows or copies a saved key. The field exists only
// where the key does not cross the network in clear: on the loopback address,
// or on an HTTPS proxy origin the launcher declared (isKeyEntryPage, the same
// rule as the server). Elsewhere the page links to the loopback address. The
// key can be selected for photo analysis and takeoff lab runs.

const OPENAI_KEYS_URL = "https://platform.openai.com/api-keys";
const OPENAI_USAGE_URL = "https://platform.openai.com/usage";

const linkClass = "inline-flex min-h-11 items-center gap-2 rounded-tag text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function canTest(model: string, state: ApiKeyAccessState | null) {
  const bound = boundModelTest(model);
  return bound.status === "priced" && bound.nanoUsd <= aiCeiling("shortQuestion", state);
}

function testAnnouncement(model: string, state: ApiKeyAccessState | null) {
  const bound = boundModelTest(model);
  if (bound.status === "priced" && bound.nanoUsd > aiCeiling("shortQuestion", state)) {
    return "Ce test dépasse votre plafond de question courte de " + formatAiCeiling(aiCeiling("shortQuestion", state)) + ".";
  }
  return bound.status === "priced"
    ? `Le test envoie un petit appel facturable sur votre compte API OpenAI, au plus ${formatUsdCeiling(bound.nanoUsd)}, sans aucun document client.` + " Plafond de question courte de " + formatAiCeiling(aiCeiling("shortQuestion", state)) + "."
    : "Le tarif de ce modèle n’est pas connu : le test n’est pas proposé.";
}

function ModelSelect({ id, models, value, onChange, disabled }: {
  id: string; models: ApiKeyOfferedModel[]; value: string; onChange: (value: string) => void; disabled: boolean;
}) {
  return (
    <NativeSelect id={id} value={value} disabled={disabled || models.length === 0} onChange={(event) => onChange(event.target.value)}>
      {models.length === 0 ? <option value="">Aucun modèle proposé</option> : null}
      {models.map((model) => <option key={model.id} value={model.id}>{model.name}{model.verified ? "" : " · non vérifié"}</option>)}
    </NativeSelect>
  );
}

export function ApiKeyAccessEntry({ state: managedState, onStateChange }: Readonly<{
  state?: ApiKeyAccessState | null;
  onStateChange?: (state: ApiKeyAccessState) => void;
}> = {}) {
  const id = useId();
  // A hosted build cannot use the local profile key. Inlined at build time, so the
  // server and the browser draw the same thing; the local production build is MergeOne local, not hosted.
  const hosted = process.env.NODE_ENV === "production" && !isLocalRuntimeBuild();
  /**
   * The page's own address, read once mounted: whether the field is offered there and, otherwise, the
   * loopback page when Next's port is known (an http page with an explicit port is served by Next itself).
   */
  const [pageAccess, setPageAccess] = useState<{ allowed: boolean; profileUrl: string | null } | null>(null);
  const [localState, setLocalState] = useState<ApiKeyAccessState | null>(null);
  const state = managedState === undefined ? localState : managedState;
  const setState = onStateChange ?? setLocalState;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [candidate, setCandidate] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [mismatchedId, setMismatchedId] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** A key that may not list models: its explicit model test before saving. */
  const [needsTest, setNeedsTest] = useState<ApiKeyOfferedModel[] | null>(null);
  const [model, setModel] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; revoke?: boolean } | null>(null);

  useEffect(() => {
    if (hosted) return;
    const page = currentPageUrl();
    setPageAccess({ allowed: isKeyEntryPage(page), profileUrl: page.protocol === "http:" && page.port ? `http://127.0.0.1:${page.port}/dashboard/profile` : null });
    void aiAccessApi.state().then(setState).catch((cause: unknown) => setLoadError(aiAccessErrorMessage(cause)));
  }, [hosted, setState]);

  // The last catalog check is read from local metadata.
  const models = state?.status === "saved" ? state.connection.offeredModels : [];
  const savedModel = models.find((entry) => entry.id === model) ?? models[0];
  const selectedModel = savedModel?.id ?? "";

  async function run(effect: () => Promise<void>) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await effect();
    } catch (cause) {
      if (state?.status === "saved" && cause instanceof AiAccessApiError && cause.code === "AI_KEY_PROFILE_MISMATCH") {
        setMismatchedId(state.connection.connectionId);
      }
      setError(aiAccessErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function save(candidateModel: string | null) {
    void run(async () => {
      const result = await aiAccessApi.save(candidate, candidateModel);
      if (result.outcome === "needs_model_test") {
        setNeedsTest(result.models);
        setModel(result.models[0]?.id ?? "");
        return;
      }
      setCandidate("");
      setNeedsTest(null);
      setReplacing(false);
      setState(result.state);
      setMessage({ text: candidateModel
        ? `Clé enregistrée : le modèle a répondu. Coût estimé du test : ${formatUsd(result.testCostNanoUsd)}.`
        : "Clé vérifiée par OpenAI et enregistrée dans votre profil local." });
    });
  }

  const placeLabel = state?.status === "saved" ? state.connection.placeLabel : state?.status === "empty" ? state.placeLabel : null;
  const help = (
    <InfoPopover label="À propos de la clé API" title="Clé API dans MergeOne">
      <p>{placeLabel}, MergeOne chiffre la clé saisie ici et l’enregistre dans votre profil pour ce compte et cette entreprise.</p>
      {placeLabel === "Sur ce Mac" ? (
        <p>Le Trousseau fournit uniquement la clé de chiffrement. MergeOne ne lit aucune ancienne clé API du Trousseau.</p>
      ) : null}
      <p>MergeOne envoie la clé de ce profil uniquement à OpenAI.</p>
      <p>La source et le modèle de vos analyses se choisissent dans les réglages IA.</p>
      <p>MergeOne n’utilise jamais la clé à la place d’un abonnement expiré, ni l’abonnement à la place d’une clé refusée.</p>
    </InfoPopover>
  );
  const title = "Clé API";

  const unavailable = hosted ? apiKeyErrorMessage("AI_KEY_LOCAL_ONLY") : state?.status === "unavailable" ? state.message : null;
  if (unavailable !== null) {
    return (
      <PageSection variant="plain" headingLevel={3} title={title} actions={<Badge variant="neutral" size="sm">{hosted ? "En local uniquement" : "Indisponible"}</Badge>}>
        <p className="text-sm text-muted-foreground">{unavailable}</p>
      </PageSection>
    );
  }
  if (!state) {
    return (
      <PageSection variant="plain" headingLevel={3} title={title}>
        {loadError ? <Alert variant="danger">{loadError}</Alert>
          : <p role="status" className="text-sm text-muted-foreground">Chargement de la clé API…</p>}
      </PageSection>
    );
  }
  const saved = state.status === "saved" ? state.connection : null;
  // The name of the lists; a model no longer offered keeps its own identifier.
  const lastTestedModel = models.find((entry) => entry.id === saved?.lastTest?.model)?.name ?? saved?.lastTest?.model;
  const keyEntryAllowed = pageAccess?.allowed === true;
  const showForm = keyEntryAllowed && (!saved || replacing);
  const mismatch = saved?.connectionId === mismatchedId;
  const badge = mismatch ? <Badge variant="warning" role="status">À remplacer</Badge>
    : saved ? <Badge variant="success" role="status">{saved.verification === "models_listed" ? "Clé reconnue" : "Modèle testé"}</Badge>
    : <Badge variant="neutral" role="status">
        {state.status === "empty" && state.noticeCode === "AI_KEY_PROFILE_REQUIRED" ? "À configurer" : "Aucune clé"}
      </Badge>;

  return (
    <PageSection variant="plain" headingLevel={3} title={title} actions={<>{badge}{help}</>}>
      <p className="text-sm text-muted-foreground">Utilisée quand la clé API est la source choisie.</p>
      {state.status === "empty" && state.notice ? <Alert variant="warning" className="mt-4">{state.notice}</Alert> : null}

      {saved ? (
        <div className="mt-4 space-y-4">
          <p className="break-all font-mono text-sm font-medium text-foreground">OpenAI · •••• {saved.suffix} · {saved.placeLabel}</p>
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">Dernier test</dt>
              <dd className="mt-1 text-foreground">{saved.lastTest ? `${formatAccessDate(saved.lastTest.at)} · ${lastTestedModel}` : "Aucun test"}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">Dernière utilisation dans MergeOne</dt>
              <dd className="mt-1 text-foreground">{saved.lastUsedAt ? formatAccessDate(saved.lastUsedAt) : "Jamais"}</dd>
            </div>
          </dl>
        </div>
      ) : null}

      {pageAccess && !keyEntryAllowed ? (
        <Alert variant="info" className="mt-4">
          <div className="space-y-1">
            <p>{apiKeyErrorMessage("AI_KEY_LOOPBACK_ONLY")}</p>
            {pageAccess.profileUrl ? <a href={pageAccess.profileUrl} className={linkClass}>{pageAccess.profileUrl}</a> : null}
          </div>
        </Alert>
      ) : null}

      {showForm ? (
        <div className="mt-4 space-y-4">
          <div className="space-y-2">
            <FieldLabel htmlFor={`${id}-key`}>Clé API OpenAI</FieldLabel>
            <Input id={`${id}-key`} type="password" name="openai-api-key" autoComplete="off" spellCheck={false} placeholder="sk-…"
              value={candidate} disabled={busy} aria-describedby={`${id}-key-billing`}
              onChange={(event) => { setCandidate(event.target.value); setNeedsTest(null); }} />
            <p id={`${id}-key-billing`} className="text-xs text-muted-foreground">
              La voix utilise la clé API enregistrée ici. Les demandes avec cette clé seront facturées sur votre compte API OpenAI.
              {replacing && !mismatch ? " La clé actuelle reste en service tant que la nouvelle n’est pas vérifiée." : ""}
            </p>
          </div>
          {needsTest ? (
            <div className="space-y-2 border-t border-border-subtle pt-4">
              <p className="text-sm text-foreground">
                Cette clé ne donne pas la liste des modèles : elle est peut-être restreinte ou invalide. Testez un modèle.
              </p>
              <FieldLabel htmlFor={`${id}-candidate-model`}>Modèle à tester</FieldLabel>
              <ModelSelect id={`${id}-candidate-model`} models={needsTest} value={model} onChange={setModel} disabled={busy} />
              {model ? <p className="text-xs text-muted-foreground">{testAnnouncement(model, state)}</p> : null}
              <Button type="button" variant="outline" disabled={busy || !candidate.trim() || !canTest(model, state)} onClick={() => save(model)}>Tester le modèle et enregistrer</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy || !candidate.trim()} loading={busy} onClick={() => save(null)}>Vérifier et enregistrer</Button>
              {replacing ? <Button type="button" variant="ghost" disabled={busy} onClick={() => { setReplacing(false); setCandidate(""); }}>Annuler</Button> : null}
            </div>
          )}
        </div>
      ) : null}

      {saved && !replacing ? (
        <div className="mt-4 space-y-4">
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
            <div className="min-w-0 space-y-2">
              <FieldLabel htmlFor={`${id}-model`}>Modèle à tester</FieldLabel>
              <ModelSelect id={`${id}-model`} models={models} value={selectedModel} onChange={setModel} disabled={busy} />
            </div>
            <Button type="button" variant="outline" disabled={busy || !canTest(selectedModel, state)} onClick={() => void run(async () => {
              const result = await aiAccessApi.test(selectedModel);
              setMismatchedId(null);
              setState(result.state);
              setMessage({ text: `Modèle testé le ${formatAccessDate(result.at)} : ${result.model} a répondu. Coût estimé : ${formatUsd(result.costNanoUsd)}.` });
            })}>Tester le modèle</Button>
          </div>
          {selectedModel ? <p className="text-xs text-muted-foreground">{testAnnouncement(selectedModel, state)}</p> : null}
          {confirmRemove ? (
            <Alert variant="warning">
              <div className="space-y-2">
                <p>Retirer la clé de MergeOne ? Aucun nouvel appel ne l’utilisera. Elle restera valable chez OpenAI tant que vous ne l’y révoquez pas.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant="danger" disabled={busy} onClick={() => void run(async () => {
                    setState(await aiAccessApi.remove());
                    setConfirmRemove(false);
                    setMessage({ text: "Clé retirée de MergeOne. Révoquez-la aussi dans votre compte OpenAI : un appel déjà envoyé peut encore être facturé.", revoke: true });
                  })}>Retirer la clé</Button>
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => setConfirmRemove(false)}>Annuler</Button>
                </div>
              </div>
            </Alert>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => {
                setState(await aiAccessApi.refreshModels());
                setMismatchedId(null);
                setMessage({ text: "Liste des modèles actualisée." });
              })}>Actualiser les modèles</Button>
              {keyEntryAllowed ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => { setReplacing(true); setMessage(null); setError(null); }}>Remplacer</Button>
              ) : null}
              <Button type="button" variant="ghost" className="text-danger hover:text-danger" disabled={busy} onClick={() => setConfirmRemove(true)}>Retirer</Button>
            </div>
          )}
        </div>
      ) : null}

      {error ? <Alert variant="danger" className="mt-4">{error}</Alert> : null}
      {message ? (
        <Alert variant="info" className="mt-4">
          <div className="space-y-1">
            <p>{message.text}</p>
            {message.revoke ? (
              <a href={OPENAI_KEYS_URL} target="_blank" rel="noreferrer" className={linkClass}>
                Révoquer la clé chez OpenAI
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
              </a>
            ) : null}
          </div>
        </Alert>
      ) : null}

      {saved ? (
        <a href={OPENAI_USAGE_URL} target="_blank" rel="noreferrer" className={`${linkClass} mt-2`}>
          Consulter ma consommation OpenAI
          <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
        </a>
      ) : null}
    </PageSection>
  );
}
