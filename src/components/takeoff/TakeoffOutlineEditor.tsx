"use client";

import { ArrowDown, ArrowUp, FolderPlus } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TakeoffActionError } from "@/lib/takeoff/action-result";
import type { OutlineSection } from "@/lib/takeoff/estimate-outline";
import type { OutlineCommand } from "@/lib/takeoff/estimate-outline-draft";

export type OutlineEdit =
  | { kind: "section"; node: OutlineSection }
  | { kind: "new"; parent: OutlineSection | null }
  | { kind: "line"; key: string; title: string; parent: string };
export type OpenOutlineEditor = (edit: OutlineEdit) => void;

function choices(sections: OutlineSection[], exclude?: string, prefix = ""): { key: string; label: string }[] {
  return sections.flatMap(node => {
    if (node.key === exclude) return [];
    const label = prefix + node.title;
    return [{ key: node.key, label }, ...choices(node.children, exclude, label + " › ")];
  });
}
function family(sections: OutlineSection[], key: string, parent: string | null = null):
  { siblings: OutlineSection[]; parent: string | null } | undefined {
  for (const section of sections) {
    if (section.key === key) return { siblings: sections, parent };
    const nested = family(section.children, key, section.key);
    if (nested) return nested;
  }
}

export function TakeoffOutlineEditor({ edit, sections, save, open, close }: {
  edit: OutlineEdit; sections: OutlineSection[]; save: (command: OutlineCommand) => Promise<void>;
  open: OpenOutlineEditor; close: () => void;
}) {
  const section = edit.kind === "section" ? edit.node : null;
  const group = section ? family(sections, section.key) : null;
  const position = group?.siblings.findIndex(node => node.key === section?.key) ?? -1;
  const [name, setName] = useState(section?.title ?? "");
  const [destination, setDestination] = useState(edit.kind === "line" ? edit.parent : group?.parent ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const heading = edit.kind === "line" ? "Déplacer l’ouvrage" : edit.kind === "section" ? "Organiser la rubrique"
    : edit.parent ? "Nouveau sous-chapitre" : "Nouveau chapitre";
  const description = edit.kind === "line" ? edit.title : edit.kind === "section" ? edit.node.title
    : edit.parent?.title ?? "Structure provisoire du devis";
  async function submit(command: OutlineCommand) {
    setSaving(true);
    try {
      await save(command);
      close();
    } catch (error) {
      setMessage(error instanceof TakeoffActionError ? error.message : "Modification non enregistrée. Réessayez.");
      setSaving(false);
    }
  }
  return <Dialog open onOpenChange={next => { if (!next && !saving) close(); }}>
    <DialogContent size="sm">
      <DialogTitle>{heading}</DialogTitle>
      <DialogDescription className="wrap-anywhere">{description}</DialogDescription>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {edit.kind !== "line" && <form className="space-y-2" onSubmit={event => {
          event.preventDefault();
          void submit(edit.kind === "new" ? { kind: "create", title: name, parent: edit.parent?.key ?? null }
            : { kind: "rename", key: edit.node.key, title: name });
        }}>
          <label className="block space-y-1"><span>Nom de la rubrique</span>
            <Input required maxLength={100} value={name} onChange={event => setName(event.target.value)} />
          </label>
          <Button type="submit" disabled={!name.trim() || name.trim() === section?.title}>{section ? "Renommer" : "Créer"}</Button>
        </form>}
        {section && <div className="flex flex-wrap gap-2 border-t border-border-subtle pt-4">
          <Button variant="outline" onClick={() => open({ kind: "new", parent: section })}>
            <FolderPlus aria-hidden="true" />Ajouter un sous-chapitre
          </Button>
          <Button variant="outline" disabled={position <= 0} onClick={() => void submit({ kind: "order", key: section.key, direction: -1 })}>
            <ArrowUp aria-hidden="true" />Monter
          </Button>
          <Button variant="outline" disabled={!group || position < 0 || position >= group.siblings.length - 1}
            onClick={() => void submit({ kind: "order", key: section.key, direction: 1 })}>
            <ArrowDown aria-hidden="true" />Descendre
          </Button>
        </div>}
        {edit.kind !== "new" && <div className="space-y-2">
          <label className="block space-y-1"><span>Classer dans</span>
            <NativeSelect value={destination} onChange={event => setDestination(event.target.value)}>
              {section && <option value="">Premier niveau</option>}
              {choices(sections, section?.key).map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
            </NativeSelect>
          </label>
          <Button variant={section ? "outline" : "primary"} disabled={!!section && destination === (group?.parent ?? "")}
            onClick={() => void submit(edit.kind === "line" ? { kind: "assign", key: edit.key, parent: destination }
              : { kind: "move", key: edit.node.key, parent: destination || null })}>
            {edit.kind === "line" && destination === edit.parent ? "Confirmer le classement" : "Déplacer"}
          </Button>
        </div>}
        {saving && <p role="status">Enregistrement…</p>}
        {message && <p role="alert" className="text-danger">{message}</p>}
      </fieldset>
    </DialogContent>
  </Dialog>;
}
