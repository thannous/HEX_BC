import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { resumeLocalBrief, launchAffaireIntakeAnalysis, readAffaireIntakeAiOptions } from "@/app/dashboard/affaires/_actions/intake";
import type { IntakeAiOptions } from "@/lib/affaires/intake-ai-settings";
import { IntakeAnalysisRetryDialog } from "./IntakeAiControls";
import { IntakeAnalysisLaunch } from "./IntakeAnalysisLaunch";

vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({
  resumeLocalBrief: vi.fn(), launchAffaireIntakeAnalysis: vi.fn(), readAffaireIntakeAiOptions: vi.fn(),
}));

const options: IntakeAiOptions = {
  defaultSource: "personal_api_key", planConnectionId: "a".repeat(64), keyConnectionId: "connexion-fictive", decisionsSelected: false,
  sources: {
    personal_api_key: {
      available: true, message: "Disponible",
      models: [{ id: "gpt-6.1-terra", name: "Terra", reasoningEfforts: ["low", "high"], defaultReasoningEffort: "low" }],
      preferences: { model: "gpt-6.1-terra", reasoningEffort: "low" },
    },
    chatgpt_plan: {
      available: true, message: "Disponible",
      models: [
        { id: "gpt-6.2-sol", name: "Sol", reasoningEfforts: ["medium", "high"], defaultReasoningEffort: "medium" },
        { id: "gpt-6.3-astra", name: "Astra", reasoningEfforts: ["high"], defaultReasoningEffort: "high" },
      ],
      preferences: { model: "gpt-6.2-sol", reasoningEffort: "medium" },
    },
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue(options);
  vi.mocked(launchAffaireIntakeAnalysis).mockResolvedValue({ message: "Analyse lancée." });
});

it("launches with the profile defaults", async () => {
  const user = userEvent.setup();
  render(<IntakeAnalysisLaunch canManage onReload={vi.fn()} workspace={{
    projectId: "affaire-fictive", uploadId: "lot-fictif", documents: [], briefPreparationDue: true, missingPieces: [], briefDraft: null,
  }} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "Préparer le brief" })).toBeEnabled());
  expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  expect(screen.queryByText(/GPT‑6\.3 Astra/)).not.toBeInTheDocument();
  expect(screen.queryByText(/facturés sur votre compte OpenAI/)).not.toBeInTheDocument();
  expect(launchAffaireIntakeAnalysis).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Préparer le brief" }));
  expect(launchAffaireIntakeAnalysis).toHaveBeenCalledExactlyOnceWith("affaire-fictive", {
    source: "personal_api_key", model: "gpt-6.1-terra", effort: "low", expectedConnectionId: "connexion-fictive",
  }, "brief");
});

it("discloses the transcription model and shared ceiling before a first key-paid classification", async () => {
  const submit = vi.fn();
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={2} firstAnalysis
    isRelaunch={false} onClose={vi.fn()} onSubmit={submit} />);
  expect(await screen.findByText(/il faut GPT‑6\.3 Astra.*Plafond de 5,00 € \(5,41 \$ US\) pour tout le lot/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
});

it("keeps launch disabled if the default source is unavailable and another personal source is ready", async () => {
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...options, keyConnectionId: null,
    sources: { ...options.sources, personal_api_key: { available: false, message: "Clé indisponible" } } });
  render(<IntakeAnalysisLaunch canManage onReload={vi.fn()} workspace={{
    projectId: "affaire-fictive", uploadId: "lot-fictif", documents: [], briefPreparationDue: true, missingPieces: [], briefDraft: null,
  }} />);

  await screen.findByText(/Source IA par défaut indisponible/);
  expect(screen.getByRole("button", { name: "Préparer le brief" })).toBeDisabled();
  expect(launchAffaireIntakeAnalysis).not.toHaveBeenCalled();
});

it("can classify a selection of new deposits with the dossier rules and no personal source", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...options, defaultSource: null, sources: {} });
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={2} firstAnalysis
    isRelaunch={false} onClose={vi.fn()} onSubmit={submit} />);
  const button = await screen.findByRole("button", { name: "Lancer l'analyse" });
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  expect(submit).toHaveBeenCalledExactlyOnceWith({ source: "rules_only" });
});

it("shows one selection for the entire retry and explains the independent Decisions classification", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...options, defaultSource: "chatgpt_plan", decisionsSelected: true });
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={3} isRelaunch onClose={vi.fn()} onSubmit={submit} />);
  const dialog = within(await screen.findByRole("dialog", { name: "Relancer l'analyse" }));
  expect(dialog.getByText(/3 pièces à réanalyser/)).toBeVisible();
  const source = await dialog.findByLabelText("Source de l'IA");
  expect(source).toHaveValue("chatgpt_plan");
  expect(dialog.getByText(/Classement des pièces par Decisions/)).toBeVisible();
  expect(dialog.getByText(/sont transcrits avec cette source/)).toBeVisible();
  await user.selectOptions(source, "personal_api_key");
  expect(source).toHaveAccessibleDescription(/5,00 € \(5,41 \$ US\)/);
  expect(dialog.getByText(/non transcrits : il faut GPT‑6\.3 Astra, effort élevé/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await user.click(dialog.getByRole("button", { name: "Démarrer la relance" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    source: "personal_api_key", model: "gpt-6.1-terra", effort: "low", expectedConnectionId: "connexion-fictive",
  });
});

it("submits the displayed plan grant with the confirmed retry settings", async () => {
  const user = userEvent.setup();
  const submit = vi.fn();
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...options, defaultSource: "chatgpt_plan" });
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={1} isRelaunch onClose={vi.fn()} onSubmit={submit} />);
  const dialog = within(await screen.findByRole("dialog", { name: "Relancer l'analyse" }));
  await dialog.findByLabelText("Source de l'IA");
  await user.selectOptions(dialog.getByLabelText("Effort de raisonnement"), "high");
  await user.click(dialog.getByRole("button", { name: "Démarrer la relance" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    source: "chatgpt_plan", model: "gpt-6.2-sol", effort: "high", expectedConnectionId: options.planConnectionId,
  });
});

it.each([true, false])("asks before reviewing Drive and defaults to rules even with a paid key (first analysis %s)", async firstAnalysis => {
  const submit = vi.fn();
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={1} driveOnly firstAnalysis={firstAnalysis}
    isRelaunch={!firstAnalysis} onClose={vi.fn()} onSubmit={submit} />);
  expect(await screen.findByText(/Classement par règles, sans IA/)).toBeVisible();
  expect(submit).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: firstAnalysis ? "Lancer l'analyse" : "Démarrer la relance" }));
  expect(submit).toHaveBeenCalledExactlyOnceWith({ source: "rules_only" });
});

it.each([true, false])("only offers a rules retry without personal sources for Drive (driveOnly %s)", async driveOnly => {
  vi.mocked(readAffaireIntakeAiOptions).mockResolvedValue({ ...options, defaultSource: null, sources: {} });
  render(<IntakeAnalysisRetryDialog projectId="affaire-fictive" count={1} driveOnly={driveOnly} isRelaunch onClose={vi.fn()} onSubmit={vi.fn()} />);
  const button = await screen.findByRole("button", { name: "Démarrer la relance" });
  if (driveOnly) expect(button).toBeEnabled();
  else expect(button).toBeDisabled();
});

it("offers one explicit retry of the due brief without requesting a fresh budget", async () => {
  const user = userEvent.setup();
  const reload = vi.fn();
  const workspace = { projectId: "affaire", uploadId: "other", documents: [], missingPieces: [], briefDraft: null,
    launchRunning: true, briefRetry: { id: "brief", reason: "temporary" as const, exhausted: false, due: true } };
  vi.mocked(resumeLocalBrief).mockResolvedValue({ message: null });
  const view = render(<IntakeAnalysisLaunch canManage={false} onReload={reload} workspace={workspace} />);
  expect(screen.queryByRole("button", { name: "Reprendre le brief" })).toBeNull();
  view.rerender(<IntakeAnalysisLaunch canManage onReload={reload} workspace={{ ...workspace, briefRetry: { id: "brief", reason: "temporary" as const, exhausted: false, due: false } }} />);
  expect(screen.getByText(/interrompue/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reprendre le brief" })).toBeNull();
  view.rerender(<IntakeAnalysisLaunch canManage onReload={reload} workspace={workspace} />);
  await user.click(screen.getByRole("button", { name: "Reprendre le brief" }));
  expect(resumeLocalBrief).toHaveBeenCalledExactlyOnceWith("affaire", "brief");
  expect(launchAffaireIntakeAnalysis).not.toHaveBeenCalled();
  expect(readAffaireIntakeAiOptions).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
});
