"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Crop, Play, Plus, RotateCcw, X } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { Textarea } from "@/components/ui/textarea";
import { useWorkspacePanels, Workspace, WorkspaceNote, WorkspacePanel, WorkspaceToolButton, workspaceContent } from "@/components/workspace";
import { useTakeoffLab } from "@/components/takeoff/lab/TakeoffLabShell";
import { LabScreens, LabShellNote, LabStateStrip } from "@/components/takeoff/lab/LabTop";
import { LabField, LabHistoryPanel, LabStep } from "@/components/takeoff/lab/LabPanelParts";
import { ConfigStatusBadge, LabResultColumn, scoreText } from "@/components/takeoff/lab/LabResultColumn";
import { LabPdfCanvas } from "@/components/takeoff/lab/LabPdfCanvas";
import { LabPdfToolbar, useLabPdfView } from "@/components/takeoff/lab/LabPdfToolbar";
import { errorMessage, formatInteger, formatLatency, labApi } from "@/components/takeoff/lab/lab-api";
import { renderDecisionsImage } from "@/components/takeoff/lab/lab-pdf";
import { formatAiCeiling } from "@/lib/ai/request-ceilings";
import { formatUsd } from "@/lib/ai/access/openai-pricing";
import { CHATGPT_REASONING_EFFORT_LABELS, type ChatGptAvailableModel, type ChatGptReasoningEffort } from "@/lib/ai/chatgpt-model-preferences";
import {
  configLabel, defaultCampaignName, LAB_CAMPAIGN_ERROR, LAB_CONFIG_IDS, LAB_MAX_CONFIGS, LAB_NAME_PATTERN, promptVersionLabel,
  type LabConfigInput, type LabProvider, type LabRun, type LabRunSummary, type LabTaskDescriptor,
} from "@/lib/takeoff/lab/contracts";
import type { NormalizedBox } from "@/lib/takeoff/lab/geometry";
import { describedByIds } from "@/components/ui/invalid-draft-reason";
import { cn } from "@/lib/utils";
import { pagePosition, usePageStatus } from "@/components/shell/page-status";

const RESULTS_MIN = 320;

type DraftConfig = { provider: LabProvider | ""; model: string; reasoningEffort: ChatGptReasoningEffort | null };

const PROVIDER_LABELS: Record<LabProvider, string> = { chatgpt: "ChatGPT local", decisions: "Decisions", api_key: "Clé API OpenAI" };

function boxLabel(box: NormalizedBox) {
  const pct = (value: number) => Math.round(value * 100);
  return `Zone ${pct(box.width)} × ${pct(box.height)} % à (${pct(box.x)} %, ${pct(box.y)} %)`;
}

/** The one panel this screen opens itself: its results. */
const RESULTS_PANEL = ["results"] as const;

export function LabEssaiScreen() {
  const { state, refresh } = useTakeoffLab();
  const [documentId, setDocumentId] = useState(state.documents[0]?.id ?? "");
  const document = state.documents.find((entry) => entry.id === documentId) ?? null;
  const [page, setPage] = useState(1);
  const [pageOnly, setPageOnly] = useState(false);
  const [box, setBox] = useState<NormalizedBox | null>(null);
  const [cropMode, setCropMode] = useState(false);
  const [campaign, setCampaign] = useState(() => (documentId ? defaultCampaignName(documentId, new Date()) : ""));
  const [campaignEdited, setCampaignEdited] = useState(false);
  const [taskId, setTaskId] = useState(state.tasks[0]?.id ?? "");
  const task = state.tasks.find((entry) => entry.id === taskId) ?? null;
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const prompt = task ? prompts[task.id] ?? task.defaultPrompt : "";
  const [promptOpen, setPromptOpen] = useState(false);
  const [models, setModels] = useState<ChatGptAvailableModel[] | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [configs, setConfigs] = useState<DraftConfig[]>([]);
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [run, setRun] = useState<LabRun | null>(null);
  // The results' fold, once the member or a result decided it: a run just launched or shown opens them.
  // The results' panel: no choice at first (its default), the member's choice and the frame's fold apart.
  const results = useWorkspacePanels(RESULTS_PANEL);
  const [history, setHistory] = useState<LabRunSummary[]>([]);
  const [resultsWidth, setResultsWidth] = useState(620);
  const pdfView = useLabPdfView();
  const pdf = useRef<PDFDocumentProxy | null>(null);
  /** Whether the canvas has loaded the plan: a Decisions essai sends one rendered page of it. */
  const [planLoaded, setPlanLoaded] = useState(false);
  const fieldId = useId();

  const chatgptReady = state.chatgpt.connected && Boolean(state.chatgpt.model);
  useEffect(() => {
    if (!chatgptReady) return;
    let active = true;
    void labApi.models().then((result) => {
      if (active) setModels(result.models);
    }).catch((error) => {
      if (active) setModelsError(errorMessage(error));
    });
    return () => { active = false; };
  }, [chatgptReady]);

  const apiKeyReady = state.api_key.status === "saved";
  // The models the key listed when it was saved: the lab neither opens the Keychain nor calls OpenAI before a launch.
  const apiModels = state.api_key.models;
  const analysisDefaults = state.analysis_defaults;
  const defaultKeyModel = analysisDefaults ? analysisDefaults.apiKey?.model ?? "" : apiModels?.[0]?.id ?? "";

  const defaultConfig = useCallback((descriptor: LabTaskDescriptor | null): DraftConfig => {
    const providers = descriptor?.providers ?? ["chatgpt"];
    const preferred = analysisDefaults?.source ? (analysisDefaults.source === "personal_api_key" ? "api_key" : "chatgpt") : null;
    const decisionsOnly = providers.length === 1 && providers[0] === "decisions";
    const provider = decisionsOnly ? "decisions" : analysisDefaults?.unreadable ? null : preferred
      ?? providers.find((entry) => entry !== "decisions" || state.decisions.available);
    if (!provider || !providers.includes(provider) || (provider === "chatgpt" && !chatgptReady) || (provider === "api_key" && !apiKeyReady)) {
      return { provider: "", model: "", reasoningEffort: null };
    }
    if (provider === "api_key") return { provider, model: defaultKeyModel,
      reasoningEffort: analysisDefaults?.apiKey?.reasoningEffort ?? null };
    if (provider === "decisions") return { provider, model: state.decisions.model, reasoningEffort: null };
    return { provider, model: analysisDefaults?.chatgpt?.model ?? state.chatgpt.model ?? models?.[0]?.id ?? "",
      reasoningEffort: analysisDefaults?.chatgpt ? analysisDefaults.chatgpt.reasoningEffort : state.chatgpt.reasoning_effort };
  }, [analysisDefaults, apiKeyReady, chatgptReady, defaultKeyModel, models, state.chatgpt.model, state.chatgpt.reasoning_effort, state.decisions.available, state.decisions.model]);

  useEffect(() => {
    setConfigs((current) => (current.length > 0 ? current : [defaultConfig(task)]));
  }, [defaultConfig, task]);

  const loadHistory = useCallback(async () => {
    if (!state.configured) return;
    try {
      setHistory(await labApi.runs());
    } catch {
      setHistory([]);
    }
  }, [state.configured]);
  useEffect(() => { void loadHistory(); }, [loadHistory]);

  function chooseDocument(id: string) {
    setDocumentId(id);
    setPage(1);
    setBox(null);
    setCropMode(false);
    setPageOnly(false);
    if (!campaignEdited) setCampaign(defaultCampaignName(id, new Date()));
  }

  function chooseTask(id: string) {
    const next = state.tasks.find((entry) => entry.id === id) ?? null;
    setTaskId(id);
    // Each task starts with the member’s defaults where the task supports their source.
    setConfigs([defaultConfig(next)]);
  }

  function updateConfig(index: number, patch: Partial<DraftConfig>) {
    setConfigs((current) => current.map((config, position) => {
      if (position !== index) return config;
      const next = { ...config, ...patch };
      if (patch.provider === "chatgpt" && (config.provider !== "chatgpt" || !next.model)) {
        next.model = analysisDefaults?.chatgpt?.model ?? state.chatgpt.model ?? models?.[0]?.id ?? "";
        if (analysisDefaults?.chatgpt) next.reasoningEffort = analysisDefaults.chatgpt.reasoningEffort;
      }
      if (patch.provider === "api_key" && config.provider !== "api_key") {
        next.model = defaultKeyModel;
        next.reasoningEffort = analysisDefaults?.apiKey?.reasoningEffort ?? null;
      }
      const fixed = next.provider === "chatgpt" ? analysisDefaults?.fixedPlan : next.provider === "api_key" && analysisDefaults?.fixedKey;
      if (!fixed && (patch.model !== undefined || patch.provider !== undefined)) {
        const listed = next.provider === "api_key" ? apiModels : models;
        const efforts = listed?.find((model) => model.id === next.model)?.reasoningEfforts ?? [];
        if (next.reasoningEffort !== null && !efforts.includes(next.reasoningEffort)) next.reasoningEffort = null;
      }
      if (next.provider === "decisions") next.reasoningEffort = null;
      return next;
    }));
  }

  const profile = state.chatgpt.model;
  const modelOptions = models ?? (profile ? [{ id: profile, name: profile, reasoningEfforts: [], defaultReasoningEffort: null }] : []);
  const unavailableModel = models !== null && configs.some((config) =>
    config.provider === "chatgpt" && config.model && !models.some((model) => model.id === config.model));
  const unavailableEffort = configs.some(({ provider, model, reasoningEffort }) => {
    if (provider !== "chatgpt" || reasoningEffort === null) return false;
    return models?.find((entry) => entry.id === model)?.reasoningEfforts.includes(reasoningEffort) === false;
  });

  // Decisions reads one rendered page: on a multi-page document the essai names it for every configuration.
  const decisionsPage = configs.some((config) => config.provider === "decisions") && (document?.pages ?? 1) > 1;
  const crop = box ? { page, box } : (pageOnly || decisionsPage) && (document?.pages ?? 1) > 1 ? { page, box: null } : null;
  const campaignInvalid = !LAB_NAME_PATTERN.test(campaign);
  const keyConfigured = configs.some((config) => config.provider === "api_key");
  const apiCeiling = state.api_key.ceiling_nano_usd;
  const blocked = !state.configured ? state.message ?? "Dataset non configuré."
    : !document ? "Choisissez un document."
    : !task ? "Choisissez une tâche."
    : !configs.length || configs.some((config) => !config.provider) ? "La source de Mon profil est indisponible pour cette tâche. Choisissez un fournisseur disponible."
    : configs.some((config) => config.provider === "api_key" && config.model && !apiModels.some((entry) => entry.id === config.model &&
        (config.reasoningEffort === null || entry.reasoningEfforts.includes(config.reasoningEffort)))) ? "Vérifiez le modèle et l’effort de votre clé dans Mon profil."
    : campaignInvalid ? LAB_CAMPAIGN_ERROR
    : prompt.trim().length === 0 ? "Le prompt est vide."
    : prompt.length > task.promptMax ? `Le prompt dépasse ${formatInteger(task.promptMax)} caractères.`
    : configs.some((config) => config.provider === "chatgpt") && !chatgptReady ? state.chatgpt.message ?? "ChatGPT n’est pas prêt."
    : configs.some((config) => config.provider === "chatgpt" && !config.model) ? modelsError ?? "Choisissez un modèle ChatGPT."
    : unavailableModel ? "Le modèle ChatGPT choisi est indisponible. Choisissez un autre modèle."
    : unavailableEffort ? "L’effort choisi est indisponible. Choisissez un autre effort."
    : keyConfigured && !apiKeyReady ? state.api_key.message ?? "Ajoutez votre clé API OpenAI dans Mon profil."
    : configs.some((config) => config.provider === "api_key" && !config.model) ? "Choisissez un modèle pour la clé API."
    : configs.some((config) => config.provider === "decisions") && !state.decisions.available ? state.decisions.message
    : configs.some((config) => config.provider === "decisions") && !planLoaded ? "Le plan se charge…"
    : null;

  async function launch() {
    if (blocked || !task || !document) return;
    setLaunching(true);
    setLaunchError(null);
    try {
      const needsImage = configs.some((config) => config.provider === "decisions");
      if (needsImage && !pdf.current) throw new Error("Le plan n’est pas encore chargé.");
      const image = needsImage && pdf.current ? await renderDecisionsImage(pdf.current, page, box) : null;
      const body = {
        documentId: document.id, campaign, taskId: task.id, crop, prompt, image,
        configs: configs.map((config): LabConfigInput => config.provider === "decisions" ? { provider: "decisions" }
          : config.provider === "api_key" ? { provider: "api_key", apiProvider: state.api_key.provider, model: config.model,
            reasoningEffort: config.reasoningEffort, connectionId: state.api_key.connection_id ?? "" }
          : { provider: "chatgpt", model: config.model, reasoningEffort: config.reasoningEffort,
            ...(state.chatgpt.connection_id && { connectionId: state.chatgpt.connection_id }) }),
      };
      const result = await labApi.launch(body);
      setRun(result);
      results.set("results", true);
      await Promise.all([refresh(), loadHistory()]);
    } catch (error) {
      setLaunchError(errorMessage(error));
    } finally {
      setLaunching(false);
    }
  }

  async function showRun(id: string) {
    try {
      setRun(await labApi.run(id));
      results.set("results", true);
    } catch (error) {
      setLaunchError(errorMessage(error));
    }
  }

  const promptEdited = task ? prompt !== task.defaultPrompt : false;
  const datasetDocuments = state.documents.filter((entry) => entry.source === "dataset");
  const fixtureDocuments = state.documents.filter((entry) => entry.source === "fixture");
  const url = document ? labApi.documentUrl(document.id) : null;
  // The plan file and its page on the table, for the shell's status bar.
  usePageStatus(document ? { sheet: document.label, page: pagePosition(page, document.pages) } : null);
  const choosePage = (next: number) => { setPage(next); setBox(null); };
  const launchLabel = `Lancer · ${configs.length} configuration${configs.length > 1 ? "s" : ""}`;
  const launchLine = blocked ?? `${crop ? (box ? "Zone recadrée" : `Page ${page}`) : "PDF entier"} · campagne ${campaign}. Les configurations passent l’une après l’autre.`;

  const configuration = (
    <WorkspacePanel
      title="Configuration"
      bodyClassName={workspaceContent.body}
      footer={(
        <div className="flex w-full min-w-0 flex-col gap-2">
          {launchError ? <Alert variant="danger" className="px-4 py-2 text-xs">{launchError}</Alert> : null}
          {keyConfigured && (
            <p role="status" id={fieldId + "-ceiling"} aria-label="Plafond de la clé API"
              className="m-0 border-l-2 border-warning-border pl-2 text-xs text-foreground">
              Clé API OpenAI · Plafond de l’essai{" "}
              <strong className="block text-sm tabular-nums">{formatAiCeiling(apiCeiling)}</strong>
            </p>
          )}
          <Button className="w-full" leftIcon={<Play />} loading={launching} disabled={Boolean(blocked)}
            aria-describedby={keyConfigured ? fieldId + "-ceiling" : undefined} onClick={() => void launch()}>
            {launchLabel}
          </Button>
          {/* Whole at every width: a reason that blocks the launch is read, never guessed from an ellipsis. */}
          <p className="m-0 text-xs break-words text-muted-foreground">{launchLine}</p>
        </div>
      )}
    >
      <LabStep index={1} title="Document" fact={document ? `${document.pages} page${document.pages > 1 ? "s" : ""}` : undefined}>
        <label htmlFor={`${fieldId}-document`} className="sr-only">Document</label>
        <NativeSelect id={`${fieldId}-document`} size="sm" className="text-xs" value={documentId} onChange={(event) => chooseDocument(event.target.value)}>
          {datasetDocuments.length > 0 ? (
            <optgroup label="Dataset">{datasetDocuments.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</optgroup>
          ) : null}
          <optgroup label="Fixtures fictives">{fixtureDocuments.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</optgroup>
        </NativeSelect>
        {document ? (
          <p className="m-0 text-xs text-muted-foreground">
            {document.truth === "lines" ? "Vérité par lignes : précision et rappel." : document.truth === "keys" ? "Vérité du banc : clés dans la tolérance." : "Sans vérité : pas de score."}
          </p>
        ) : null}
        <p className="m-0 flex min-w-0 items-baseline gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground">Recadrage</span>
          <OneLine className="typo-data">
            {cropMode ? "Tracez la zone sur le plan" : box ? `${boxLabel(box)}, page ${page}` : crop ? `Page ${page} seule` : "PDF entier"}
          </OneLine>
        </p>
        {box ? <Button size="xs" variant="ghost" className="self-start" leftIcon={<X />} onClick={() => setBox(null)}>Effacer la zone</Button> : null}
        {(document?.pages ?? 1) > 1 ? (
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={pageOnly || decisionsPage || Boolean(box)} disabled={Boolean(box) || decisionsPage}
              onChange={(event) => setPageOnly(event.target.checked)} />
            Seulement la page {page}{decisionsPage ? " (Decisions lit une page)" : ""}
          </label>
        ) : null}
        <LabField label="Campagne" htmlFor={`${fieldId}-campaign`}>
          <Input id={`${fieldId}-campaign`} size="sm" className="typo-data" value={campaign} spellCheck={false} aria-invalid={campaignInvalid || undefined}
            aria-describedby={describedByIds(`${fieldId}-campaign-hint`, campaignInvalid && `${fieldId}-campaign-error`)}
            onChange={(event) => { setCampaign(event.target.value); setCampaignEdited(true); }} />
          <p id={`${fieldId}-campaign-hint`} className="m-0 text-xs text-muted-foreground">Par défaut : document et date. Lettres minuscules, chiffres, tirets.</p>
          {campaignInvalid ? <p id={`${fieldId}-campaign-error`} className="m-0 text-xs text-danger">{LAB_CAMPAIGN_ERROR}</p> : null}
        </LabField>
      </LabStep>
      <LabStep index={2} title="Tâche">
        <fieldset className="m-0 flex min-w-0 flex-col border-0 p-0">
          <legend className="sr-only">Tâche de l’essai</legend>
          {/* « Classe de calque » is launched from the vectors page, on a whole page read by the server. */}
          {state.tasks.filter((entry) => entry.screen !== "vectors").map((entry) => {
            const selected = entry.id === taskId;
            const descriptionId = `${fieldId}-task-${entry.id}`;
            return (
              <div key={entry.id}>
                {/* The description of the other tasks stays in the title: the four steps fit the height. */}
                <label title={selected ? undefined : entry.description}
                  className={cn(workspaceContent.row, selected && workspaceContent.rowSelected, "cursor-pointer")}>
                  <span className="flex min-w-0 items-center gap-2">
                    <input type="radio" name="lab-task" value={entry.id} checked={selected} onChange={() => chooseTask(entry.id)}
                      aria-describedby={selected && entry.description ? descriptionId : undefined} />
                    <span className={cn("truncate", selected && "font-medium")}>{entry.label}</span>
                  </span>
                </label>
                {selected && entry.description ? (
                  <p id={descriptionId} className="m-0 px-2 pt-1 pb-2 pl-8 text-xs text-muted-foreground">{entry.description}</p>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      </LabStep>
      <LabStep index={3} title="Configurations" fact={`${configs.length} / ${LAB_MAX_CONFIGS}`}>
        {modelsError && chatgptReady ? <p className="m-0 text-xs text-danger">{modelsError}</p> : null}
        {!chatgptReady && configs.some((config) => config.provider === "chatgpt") ? <p className="m-0 text-xs text-warning">{state.chatgpt.message}</p> : null}
        {!apiKeyReady && keyConfigured ? <p className="m-0 text-xs text-warning">{state.api_key.message}</p> : null}
        {configs.map((config, index) => {
          const options = config.provider === "api_key" ? apiModels : modelOptions;
          const model = options.find((option) => option.id === config.model);
          const efforts = model?.reasoningEfforts ?? [];
          const missingModel = !model && config.model;
          const missingEffort = config.reasoningEffort !== null && !efforts.includes(config.reasoningEffort) ? config.reasoningEffort : null;
          const ready = config.provider === "api_key" ? apiKeyReady && !analysisDefaults?.fixedKey : chatgptReady && !analysisDefaults?.fixedPlan;
          const id = LAB_CONFIG_IDS[index];
          return (
            <fieldset key={id} className="relative m-0 flex min-w-0 flex-col gap-2 border-0 border-t border-border-subtle p-0 pt-2 pb-2 first-of-type:border-t-0 first-of-type:pt-0">
              <legend className="float-left flex h-9 w-full items-center p-0 text-xs font-semibold">Configuration {id}</legend>
              {configs.length > 1 ? (
                // Outside the legend: the group keeps the name « Configuration X ».
                <IconButton label={`Retirer la configuration ${id}`} size="icon-xs" variant="ghost" icon={<X />} className="absolute top-1 right-0"
                  onClick={() => setConfigs((current) => current.filter((_, position) => position !== index))} />
              ) : null}
              {task && task.providers.length > 1 ? (
                <LabField label="Fournisseur" htmlFor={`${fieldId}-${id}-provider`} className="clear-both">
                  <NativeSelect id={`${fieldId}-${id}-provider`} size="sm" className="text-xs" value={config.provider} onChange={(event) => updateConfig(index, { provider: event.target.value as LabProvider })}>
                    {!config.provider && <option value="" disabled>Choisir une source disponible</option>}
                    {task.providers.map((provider) => (
                      <option key={provider} value={provider}
                        disabled={(provider === "decisions" && !state.decisions.available) || (provider === "api_key" && !apiKeyReady) || (provider === "chatgpt" && !chatgptReady)}>
                        {provider === "decisions" ? `Decisions (${state.decisions.model})`
                          : provider === "api_key" && state.api_key.suffix ? `${PROVIDER_LABELS.api_key} (•••• ${state.api_key.suffix})` : PROVIDER_LABELS[provider]}
                      </option>
                    ))}
                  </NativeSelect>
                </LabField>
              ) : null}
              {!config.provider ? null : config.provider !== "decisions" ? (
                <div className="clear-both grid grid-cols-[minmax(0,1fr)_7.5rem] gap-2">
                  <LabField label="Modèle" htmlFor={`${fieldId}-${id}-model`}>
                    <NativeSelect id={`${fieldId}-${id}-model`} size="sm" className="text-xs" value={config.model} onChange={(event) => updateConfig(index, { model: event.target.value })} disabled={!ready}>
                      {!config.model ? <option value="" disabled>Choisir un modèle</option> : null}
                      {missingModel ? <option value={config.model} disabled>
                        {config.model}{models !== null || config.provider === "api_key" ? " · indisponible" : ""}
                      </option> : null}
                      {options.map((option) => <option key={option.id} value={option.id}>{option.id}</option>)}
                    </NativeSelect>
                  </LabField>
                  <LabField label="Effort" htmlFor={`${fieldId}-${id}-effort`}>
                    <NativeSelect id={`${fieldId}-${id}-effort`} size="sm" className="text-xs" value={config.reasoningEffort ?? "auto"} disabled={!ready}
                      onChange={(event) => updateConfig(index, { reasoningEffort: event.target.value === "auto" ? null : event.target.value as ChatGptReasoningEffort })}>
                      <option value="auto">Automatique</option>
                      {missingEffort !== null ? <option value={missingEffort} disabled>
                        {CHATGPT_REASONING_EFFORT_LABELS[missingEffort]}{models !== null || config.provider === "api_key" ? " · indisponible" : ""}
                      </option> : null}
                      {efforts.map((effort) => <option key={effort} value={effort}>{CHATGPT_REASONING_EFFORT_LABELS[effort]}</option>)}
                    </NativeSelect>
                  </LabField>
                </div>
              ) : (
                <p className="clear-both m-0 text-xs text-muted-foreground">
                  <span className="typo-data text-foreground">{state.decisions.model}</span> · sans effort.
                  {!state.decisions.available ? <span className="block text-warning">{state.decisions.message}</span> : null}
                </p>
              )}
            </fieldset>
          );
        })}
        <Button size="xs" variant="ghost" className="self-start" leftIcon={<Plus />} disabled={configs.length >= LAB_MAX_CONFIGS}
          onClick={() => setConfigs((current) => [...current, { ...(current.at(-1) ?? defaultConfig(task)) }])}>
          Ajouter une configuration
        </Button>
        <p className="m-0 text-xs text-muted-foreground">Même document et même prompt pour chaque configuration.</p>
        {keyConfigured ? (
          <p className="m-0 text-xs text-muted-foreground">
            OpenAI compte l’entrée avant l’analyse. Les configurations sur clé API se partagent le plafond de l’essai.
          </p>
        ) : null}
      </LabStep>
      <LabStep index={4} title="Prompt" fact={task ? (promptEdited ? "modifié" : "par défaut") : undefined}>
        <Button size="xs" variant="ghost" className="self-start" aria-expanded={promptOpen} rightIcon={promptOpen ? <ChevronUp /> : <ChevronDown />}
          onClick={() => setPromptOpen((value) => !value)}>
          {promptOpen ? "Masquer le prompt" : "Modifier le prompt"}
        </Button>
        {promptOpen && task ? (
          <div className="flex flex-col gap-1">
            <Textarea aria-label="Prompt de l’essai" value={prompt} rows={12} spellCheck={false} className="font-mono text-micro leading-snug"
              onChange={(event) => setPrompts((current) => ({ ...current, [task.id]: event.target.value }))} />
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="typo-data">{formatInteger(prompt.length)} / {formatInteger(task.promptMax)} caractères</span>
              {promptEdited ? (
                <Button size="xs" variant="ghost" leftIcon={<RotateCcw />} onClick={() => setPrompts((current) => ({ ...current, [task.id]: task.defaultPrompt }))}>
                  Prompt par défaut
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {task?.kind === "choice" && task.question ? (
          <p className="m-0 text-xs text-muted-foreground">Choix fixés : {task.question.choices.map((choice) => choice.label).join(", ")}.</p>
        ) : null}
      </LabStep>
    </WorkspacePanel>
  );

  return (
    <Workspace
      canvasLabel="Plan de l’essai"
      // No document chosen, the canvas is only a sentence: no « Plan seul » over it.
      planOnly={url !== null}
      canvas={(
        <LabPdfCanvas url={url} page={page} view={pdfView}
          onDocument={(value) => { pdf.current = value; setPlanLoaded(value !== null); }}
          box={box} cropMode={cropMode} onBoxChange={(next) => { setBox(next); setCropMode(false); }} />
      )}
      top={<LabScreens />}
      topEnd={<LabStateStrip />}
      notice={(
        <>
          <LabShellNote />
          {run?.stop ? <WorkspaceNote tone="warning">{run.stop.message}</WorkspaceNote> : null}
        </>
      )}
      start={configuration}
      end={(
        <>
          <WorkspacePanel
            title="Résultats bruts"
            bodyClassName={workspaceContent.flush}
            control={results.control("results")}
            actions={run?.status === "stopped" ? <Badge variant="warning"><StateSign kind="proposed" />Arrêté</Badge> : null}
          >
            {run ? (
              <>
                <OneLine as="p" className="typo-data m-0 border-b border-border-subtle px-4 py-2 text-muted-foreground">
                  {`${new Date(run.created_at).toLocaleString("fr-FR")} · ${run.document.id} · ${promptVersionLabel(run.prompt.version)}`}
                </OneLine>
                <div className="flex min-w-0">
                  {run.configs.map((config) => <LabResultColumn key={config.id} config={config} />)}
                </div>
              </>
            ) : (
              <p className="m-0 p-4 text-xs text-muted-foreground">
                Lancez un essai : une colonne par configuration, avec jetons, latence, score et JSON brut.
              </p>
            )}
          </WorkspacePanel>
          <LabHistoryPanel count={history.length}>
            <table className="register-table" data-register="atelier">
              <thead>
                <tr><th>Essai</th><th>Configurations</th><th><span className="sr-only">Action</span></th></tr>
              </thead>
              <tbody>
                {history.map((entry) => (
                  <tr key={entry.id} aria-current={run?.id === entry.id ? "true" : undefined} data-selected={run?.id === entry.id ? "" : undefined}>
                    {/* Two cells that wrap, so the history reads in the results' width: the essai (campaign, then date,
                        document and task), each configuration with its figures under it. */}
                    <td className="min-w-48 py-2 align-top whitespace-normal">
                      <span className="typo-data block text-foreground">{entry.campaign}</span>
                      <span className="typo-data block text-muted-foreground">
                        {new Date(entry.created_at).toLocaleString("fr-FR")} · {entry.document.id}{entry.crop ? " (recadré)" : ""}
                      </span>
                      <span className="block text-muted-foreground">{entry.task.label}</span>
                    </td>
                    <td className="min-w-64 py-2 align-top whitespace-normal">
                      <ul className="m-0 flex list-none flex-col gap-2 p-0">
                        {entry.configs.map((config) => (
                          <li key={config.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="typo-data">{config.id} · {configLabel(config)}</span>
                            <ConfigStatusBadge status={config.status} />
                            <span className="typo-data basis-full text-muted-foreground">
                              {config.usage ? `${formatInteger(config.usage.total)} jetons` : "—"} · {formatLatency(config.latency_ms)}
                              {config.billing ? ` · ${formatUsd(config.billing.cost_nano_usd)}` : ""}
                              {scoreText(config.score) ? ` · ${scoreText(config.score)}` : ""}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td data-figure="" className="py-2 align-top"><Button size="xs" variant="ghost" onClick={() => void showRun(entry.id)}>Afficher</Button></td>
                  </tr>
                ))}
                {history.length === 0 ? <tr><td colSpan={3} className="text-muted-foreground">Aucun essai enregistré.</td></tr> : null}
              </tbody>
            </table>
          </LabHistoryPanel>
        </>
      )}
      endResize={{ label: "Largeur des résultats", value: resultsWidth, min: RESULTS_MIN, onChange: setResultsWidth }}
      bottom={(
        <LabPdfToolbar view={pdfView} url={url} page={page} onPageChange={choosePage}>
          <WorkspaceToolButton label="Dessiner une zone" icon={<Crop aria-hidden="true" />} pressed={cropMode} disabled={!document}
            onClick={() => setCropMode((value) => !value)} />
        </LabPdfToolbar>
      )}
    />
  );
}
