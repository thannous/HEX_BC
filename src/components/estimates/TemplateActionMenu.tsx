"use client";

import { CopyIcon, PencilIcon, Trash2Icon } from "lucide-react";

import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";

type TemplateActionMenuProps = {
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  disabled?: boolean;
  itemName: string;
};

export function TemplateActionMenu({ onRename, onDuplicate, onDelete, disabled, itemName }: TemplateActionMenuProps) {
  return (
    <RowActionsMenu
      name={itemName}
      disabled={disabled}
      actions={[
        { label: "Renommer", icon: <PencilIcon />, onSelect: onRename },
        { label: "Dupliquer", icon: <CopyIcon />, onSelect: onDuplicate },
        { label: "Supprimer", icon: <Trash2Icon />, destructive: true, onSelect: onDelete },
      ]}
    />
  );
}
