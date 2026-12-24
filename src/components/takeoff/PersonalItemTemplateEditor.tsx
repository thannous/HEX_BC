"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Trash2 } from "lucide-react";
import { deletePersonalTemplateAction, savePersonalTemplateAction } from "@/app/dashboard/takeoff/gabarits/actions";
import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { itemTemplateEditorFamilies, prepareItemTemplateLines, type ItemTemplateAgentLine } from "@/lib/assistant/item-template-contract";
import { type ItemTemplateDefinition, itemTemplateDefinitionSchema } from "@/lib/takeoff/item-template";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import { ItemTemplateFamilies } from "./ItemTemplateFamilies";
import { ItemTemplateFileActions } from "./ItemTemplateFileActions";
import { itemTemplateImportedNotice } from "./ItemTemplateImportDialog";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { itemTemplatePrepareWebMcpTool, itemTemplateReadWebMcpTools } from "./item-template-webmcp";

const path = "/dashboard/takeoff/gabarits";

export function PersonalItemTemplateEditor({ tenantId, userId, target, initialDefinition, webMcp = false }: {
  tenantId: string;
  userId: string;
  target: { id: string; revision: number } | null;
  initialDefinition: ItemTemplateDefinition;
  /** The page's WebMCP tools (MERGEONE_WEBMCP): list and read the templates, prepare items in this editor. */
  webMcp?: boolean;
}) {
  const router = useRouter();
  const { text: uiText } = useUiLanguage();
  const pathname = usePathname();
  const [definition, setDefinition] = useState(initialDefinition);
  /** The items the assistant or the browser's agent added (TI-741): marked until the member saves. */
  const [prepared, setPrepared] = useState<ReadonlySet<string>>(() => new Set());
  const [notice, setNotice] = useState<string | null>(null);
  const creationIntent = useRef<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** Remounts the families after an import: a line updated in place shows the file's values, not its fields' own. */
  const [formReset, setFormReset] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const validation = itemTemplateDefinitionSchema.safeParse(definition);
  const dirty = !target || JSON.stringify(initialDefinition) !== JSON.stringify(definition);
  const latest = useRef(definition);

  /**
   * Items an agent prepares (TI-741): added to the editor all or none, at the end of their family, and saved only by the
   * member's « Enregistrer mon gabarit ». Refused while a save or a deletion is under way; the refusal shows on the page.
   */
  function prepareLines(postes: readonly ItemTemplateAgentLine[]): string | null {
    const refuse = (refusal: string) => {
      setNotice(refusal);
      return refusal;
    };
    if (pending) return refuse("Un enregistrement est en cours : rien n’a été ajouté.");
    if (confirmDelete) return refuse("La suppression du gabarit attend votre décision : rien n’a été ajouté.");
    const result = prepareItemTemplateLines(latest.current, postes, () => crypto.randomUUID());
    if ("refusal" in result) return refuse(result.refusal);
    latest.current = result.definition;
    setDefinition(result.definition);
    setPrepared(current => new Set([...current, ...result.added]));
    setNotice(`${result.added.length} poste${result.added.length > 1 ? "s" : ""} préparé${result.added.length > 1 ? "s" : ""} par l’assistant : vérifiez-les, puis enregistrez votre gabarit.`);
    return null;
  }
  const agentPrepare = useRef(prepareLines);
  useEffect(() => {
    latest.current = definition;
    agentPrepare.current = prepareLines;
  });
  const templateId = target?.id ?? null;
  const tools = useMemo(() => [
    ...itemTemplateReadWebMcpTools(tenantId, userId),
    itemTemplatePrepareWebMcpTool(postes => agentPrepare.current(postes)),
  ], [tenantId, userId]);
  useWebMcpTools(webMcp, tools);
  // The written assistant and the voice: their request runs in this editor only, the one the question named.
  const registerTemplates = useDashboardAssistant()?.registerItemTemplatePage;
  useEffect(() => {
    if (!registerTemplates) return;
    const editorId = crypto.randomUUID();
    return registerTemplates({
      pathname,
      // Its families as shown, unsaved: the server checks the items' families against them before sending anything.
      editor: () => ({ templateId, editorId, familles: itemTemplateEditorFamilies(latest.current) }),
      run(workflow) {
        if (workflow.kind !== "item_template_lines" || workflow.templateId !== templateId || workflow.editorId !== editorId) return false;
        agentPrepare.current(workflow.postes);
        return true;
      },
    });
  }, [registerTemplates, pathname, templateId]);

  function submit(operation: "save" | "delete") {
    setError(null);
    if (!target && !creationIntent.current) creationIntent.current = crypto.randomUUID();
    startTransition(async () => {
      try {
        const result = operation === "delete"
          ? await deletePersonalTemplateAction(tenantId, target)
          : await savePersonalTemplateAction(tenantId, target, definition, creationIntent.current);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        router.replace(path);
      } catch {
        setError("Impossible de joindre le serveur. Rechargez vos gabarits pour vérifier l’enregistrement.");
      }
    });
  }

  return (
    <section aria-label="Édition du gabarit personnel" className="space-y-4">
      <fieldset disabled={pending} className="min-w-0 space-y-4">
        <Field>
          <FieldLabel htmlFor="personal-template-title">Nom du gabarit</FieldLabel>
          <Input id="personal-template-title" value={definition.title} maxLength={120} required
            onChange={event => setDefinition({ ...definition, title: event.target.value })} />
        </Field>
        <ItemTemplateFileActions definition={definition} disabled={pending || confirmDelete} onImport={(file) => {
          const imported = file.definition;
          latest.current = imported;
          setDefinition(imported);
          setFormReset(reset => reset + 1);
          setNotice(itemTemplateImportedNotice(file, "personal", uiText));
        }} />
        <ItemTemplateFamilies key={formReset} definition={definition} setDefinition={setDefinition} prepared={prepared} />
      </fieldset>
      {!validation.success && definition.title.trim() && <p className="text-sm text-muted-foreground" role="status">
        {validation.error.issues[0]?.message}
      </p>}
      {error && !confirmDelete && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Link href={path} className={buttonVariants({ variant: "outline" })}>Annuler</Link>
        {target && <PageActionsMenu label="Autres actions du gabarit">
          <DropdownMenuItem variant="destructive" disabled={pending}
            data-agent-confirm="Demande la suppression du gabarit personnel" onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden="true" />Supprimer mon gabarit
          </DropdownMenuItem>
        </PageActionsMenu>}
        <Button type="button" disabled={pending || !dirty || !validation.success || confirmDelete}
          data-agent-confirm="Enregistre le gabarit personnel" onClick={() => submit("save")}>Enregistrer mon gabarit</Button>
      </div>
      <AlertDialog open={confirmDelete} onOpenChange={open => { if (!pending) setConfirmDelete(open); }}>
        <AlertDialogContent className="data-[size=default]:sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Supprimer « {initialDefinition.title} » de vos gabarits ?</AlertDialogTitle>
            <AlertDialogDescription>Les listes déjà créées dans les affaires conservent leurs postes.</AlertDialogDescription>
          </AlertDialogHeader>
          {error && <Alert variant="danger"><AlertDescription>{error}</AlertDescription></Alert>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Conserver le gabarit</AlertDialogCancel>
            <AlertDialogAction variant="danger-solid" disabled={pending} loading={pending} data-agent-confirm="Supprime le gabarit personnel"
              onClick={() => submit("delete")}>Confirmer la suppression</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
