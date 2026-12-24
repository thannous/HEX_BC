"use client";

import {
  type RefObject,
  useId,
  useLayoutEffect,
  useRef,
} from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { type UseEstimateSectionDialogsResult } from "@/components/estimates/hooks/useEstimateSectionDialogs";

type SectionContextMeta = {
  sectionLevel: number;
  hasChildren: boolean;
  canAddSection: boolean;
  canAddLine: boolean;
  addSectionLabel: string;
  addLineLabel: string;
};

const CONTEXT_MENU_VIEWPORT_PADDING = 8;

export function resolveSectionContextMenuTop(
  preferredTop: number,
  menuHeight: number,
  viewportHeight: number,
  viewportPadding = CONTEXT_MENU_VIEWPORT_PADDING
): number {
  const minimumTop = viewportPadding;
  const maximumTop = Math.max(
    minimumTop,
    viewportHeight - Math.max(0, menuHeight) - viewportPadding
  );

  return Math.max(minimumTop, Math.min(preferredTop, maximumTop));
}

type EstimateEditorTableSectionDialogsProps = {
  isViewerMode?: boolean;
  isReadOnly: boolean;
  isItemConversionPending: boolean;
  sectionContextMenu: UseEstimateSectionDialogsResult["sectionContextMenu"];
  sectionContextMeta: SectionContextMeta | null;
  onCloseSectionContextMenu: () => void;
  onAddLine: (sectionId: string) => void;
  onAddSection: (sectionId: string) => void;
  onConvertSectionToLine: (sectionId: string) => void;
  onDuplicateSectionInPlace: () => void | Promise<void>;
  onOpenDuplicateSectionDialog: () => void;
  onOpenSaveAsAssemblyDialog: () => void;
  onDeleteSection: (sectionId: string) => void;
  onDuplicateSection?: (sectionId: string) => Promise<void>;
  onDuplicateSectionToVersion?: (input: {
    sectionId: string;
    targetVersionId: string;
  }) => Promise<void>;
  availableSectionDuplicateTargets: Array<{
    versionId: string;
    label: string;
  }>;
  duplicateSectionDialogSectionId: UseEstimateSectionDialogsResult["duplicateSectionDialogSectionId"];
  duplicateSectionTargetVersionId: string;
  onDuplicateSectionTargetVersionIdChange: (value: string) => void;
  isDuplicateSectionPending: boolean;
  onCloseDuplicateSectionDialog: () => void;
  onConfirmDuplicateSectionToVersion: () => void | Promise<void>;
  saveAsAssemblyDialogSectionId: UseEstimateSectionDialogsResult["saveAsAssemblyDialogSectionId"];
  saveAsAssemblyName: string;
  onSaveAsAssemblyNameChange: (value: string) => void;
  saveAsAssemblyNameInputRef: RefObject<HTMLInputElement | null>;
  isSaveAsAssemblyPending: boolean;
  onCloseSaveAsAssemblyDialog: () => void;
  onConfirmSaveAsAssembly: () => void | Promise<void>;
};

export function EstimateEditorTableSectionDialogs({
  isViewerMode,
  isReadOnly,
  isItemConversionPending,
  sectionContextMenu,
  sectionContextMeta,
  onCloseSectionContextMenu,
  onAddLine,
  onAddSection,
  onConvertSectionToLine,
  onDuplicateSectionInPlace,
  onOpenDuplicateSectionDialog,
  onOpenSaveAsAssemblyDialog,
  onDeleteSection,
  onDuplicateSection,
  onDuplicateSectionToVersion,
  availableSectionDuplicateTargets,
  duplicateSectionDialogSectionId,
  duplicateSectionTargetVersionId,
  onDuplicateSectionTargetVersionIdChange,
  isDuplicateSectionPending,
  onCloseDuplicateSectionDialog,
  onConfirmDuplicateSectionToVersion,
  saveAsAssemblyDialogSectionId,
  saveAsAssemblyName,
  onSaveAsAssemblyNameChange,
  saveAsAssemblyNameInputRef,
  isSaveAsAssemblyPending,
  onCloseSaveAsAssemblyDialog,
  onConfirmSaveAsAssembly,
}: EstimateEditorTableSectionDialogsProps) {
  const targetId = useId();
  const nameId = useId();
  const sectionContextMenuRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const menu = sectionContextMenuRef.current;
    if (!sectionContextMenu || !menu) return;

    const top = resolveSectionContextMenuTop(
      sectionContextMenu.y,
      menu.getBoundingClientRect().height,
      window.innerHeight
    );

    menu.style.top = `${top}px`;
  }, [sectionContextMenu, sectionContextMeta?.canAddSection]);

  return (
    <>
      {sectionContextMenu && !isViewerMode ? (
        <div
          ref={sectionContextMenuRef}
          className="estimate-supplier-comparison-context-menu estimate-section-context-menu"
          role="menu"
          aria-label="Actions de section"
          data-testid="estimate-section-context-menu"
          style={{
            right: `${sectionContextMenu.right}px`,
            top: `${sectionContextMenu.y}px`,
          }}
        >
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action"
            role="menuitem"
            onClick={() => {
              onCloseSectionContextMenu();
              onAddLine(sectionContextMenu.sectionId);
            }}
            disabled={isReadOnly || !sectionContextMeta?.canAddLine}
            data-testid="estimate-section-context-add-line-button"
          >
            {sectionContextMeta?.addLineLabel ?? "+ Ligne"}
          </button>
          {sectionContextMeta?.canAddSection ? (
            <button
              type="button"
              className="estimate-supplier-comparison-context-menu__action"
              role="menuitem"
              onClick={() => {
                onCloseSectionContextMenu();
                onAddSection(sectionContextMenu.sectionId);
              }}
              disabled={isReadOnly}
              data-testid="estimate-section-context-add-section-button"
            >
              {sectionContextMeta.addSectionLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action"
            role="menuitem"
            onClick={() => void onConvertSectionToLine(sectionContextMenu.sectionId)}
            disabled={
              isReadOnly ||
              isItemConversionPending ||
              Boolean(sectionContextMeta?.hasChildren)
            }
            title={
              sectionContextMeta?.hasChildren
                ? "Conversion impossible: la section contient des enfants."
                : undefined
            }
            data-testid="estimate-section-context-convert-to-line-button"
          >
            Convertir en ligne
          </button>
          <div className="estimate-section-context-menu__separator" />
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action"
            role="menuitem"
            onClick={() => void onDuplicateSectionInPlace()}
            disabled={!onDuplicateSection}
            data-testid="estimate-section-context-duplicate-button"
          >
            Dupliquer la section
          </button>
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action"
            role="menuitem"
            onClick={onOpenDuplicateSectionDialog}
            disabled={
              !onDuplicateSectionToVersion ||
              availableSectionDuplicateTargets.length === 0
            }
            data-testid="estimate-section-context-duplicate-to-version-button"
          >
            Dupliquer vers un autre devis
          </button>
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action"
            role="menuitem"
            onClick={onOpenSaveAsAssemblyDialog}
            data-testid="estimate-section-context-save-as-assembly-button"
          >
            Enregistrer comme ouvrage
          </button>
          <div className="estimate-section-context-menu__separator" />
          <button
            type="button"
            className="estimate-supplier-comparison-context-menu__action estimate-supplier-comparison-context-menu__action--danger"
            role="menuitem"
            onClick={() => {
              onCloseSectionContextMenu();
              onDeleteSection(sectionContextMenu.sectionId);
            }}
            disabled={isReadOnly}
            data-testid="estimate-section-context-delete-button"
          >
            Supprimer la section
          </button>
        </div>
      ) : null}

      <Dialog
        open={duplicateSectionDialogSectionId !== null}
        closeOnOutsidePress={false}
        onOpenChange={(open) => {
          if (!open && !isDuplicateSectionPending) onCloseDuplicateSectionDialog();
        }}
      >
        <DialogContent
          size="md"
          showCloseButton={!isDuplicateSectionPending}
          data-testid="estimate-duplicate-section-dialog"
        >
          <DialogHeader>
            <DialogTitle>Dupliquer vers un autre devis</DialogTitle>
            <DialogDescription>Choisissez une version en brouillon.</DialogDescription>
          </DialogHeader>
          {availableSectionDuplicateTargets.length === 0 ? (
            <Alert variant="info">Aucun devis brouillon disponible en cible.</Alert>
          ) : (
            <div className="grid gap-2">
              <FieldLabel htmlFor={targetId}>Devis cible</FieldLabel>
              <NativeSelect
                id={targetId}
                value={duplicateSectionTargetVersionId}
                onChange={(event) => onDuplicateSectionTargetVersionIdChange(event.target.value)}
                disabled={isDuplicateSectionPending}
              >
                {availableSectionDuplicateTargets.map((target) => (
                  <option key={target.versionId} value={target.versionId}>
                    {target.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={onCloseDuplicateSectionDialog} disabled={isDuplicateSectionPending}>
              Annuler
            </Button>
            <Button
              onClick={() => void onConfirmDuplicateSectionToVersion()}
              loading={isDuplicateSectionPending}
              disabled={!duplicateSectionTargetVersionId || availableSectionDuplicateTargets.length === 0}
            >
              Dupliquer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={saveAsAssemblyDialogSectionId !== null}
        closeOnOutsidePress={false}
        onOpenChange={(open) => {
          if (!open && !isSaveAsAssemblyPending) onCloseSaveAsAssemblyDialog();
        }}
      >
        <DialogContent
          size="md"
          showCloseButton={!isSaveAsAssemblyPending}
          initialFocus={saveAsAssemblyNameInputRef}
          data-testid="estimate-save-as-assembly-dialog"
        >
          <DialogHeader>
            <DialogTitle>Enregistrer comme ouvrage</DialogTitle>
          </DialogHeader>
          <div className="grid gap-2">
            <FieldLabel htmlFor={nameId}>Nom de l&apos;ouvrage</FieldLabel>
            <Input
              id={nameId}
              ref={saveAsAssemblyNameInputRef}
              type="text"
              value={saveAsAssemblyName}
              onChange={(event) => onSaveAsAssemblyNameChange(event.target.value)}
              disabled={isSaveAsAssemblyPending}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onCloseSaveAsAssemblyDialog} disabled={isSaveAsAssemblyPending}>
              Annuler
            </Button>
            <Button
              onClick={() => void onConfirmSaveAsAssembly()}
              loading={isSaveAsAssemblyPending}
              disabled={!saveAsAssemblyName.trim()}
            >
              Enregistrer
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
