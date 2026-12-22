"use client";

import { useState } from "react";

import { cn } from "@/lib/utils";
import { uiString } from "@/components/i18n/ui-copy";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { CalculatorIcon, KeyboardIcon, ScanSearch, SearchIcon, SquareDashedIcon } from "lucide-react";

type Shortcut = {
  keys: string[];
  label: string;
};

type ShortcutGroup = {
  id: string;
  title: string;
  icon: React.ReactNode;
  shortcuts: Shortcut[];
};

type ShortcutContext = "navigation" | "editor" | "selection" | "takeoff";

function useIsMac() {
  const [isMac] = useState(() =>
    typeof navigator !== "undefined"
      ? /mac|iphone|ipad|ipod/i.test(navigator.userAgent)
      : false
  );
  return isMac;
}

function modKey(isMac: boolean) {
  return isMac ? "⌘" : "Ctrl";
}

function buildShortcutGroups(isMac: boolean, activeContext: ShortcutContext): ShortcutGroup[] {
  const mod = modKey(isMac);
  const alt = isMac ? "⌥" : "Alt";

  return [
    {
      id: "navigation",
      title: "Navigation",
      icon: <SearchIcon aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: [mod, "K"], label: "Recherche rapide" },
        { keys: [mod, "J"], label: "Ouvrir ou réduire l’assistant" },
        { keys: ["Échap"], label: "Fermer le panneau ou la fenêtre" },
        { keys: ["?"], label: "Raccourcis clavier" },
      ],
    },
    {
      id: "editor",
      title: "Éditeur de chiffrage",
      icon: <CalculatorIcon aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: [mod, "S"], label: "Enregistrer" },
        { keys: [mod, "Z"], label: "Annuler" },
        { keys: [mod, "Y"], label: "Rétablir" },
        { keys: [mod, "Entrée"], label: "Ajouter une ligne sous la ligne active" },
        { keys: [mod, "Maj", "Entrée"], label: "Ajouter une section après la section active" },
        { keys: [mod, "Maj", "D"], label: "Dupliquer la ligne active" },
        { keys: [alt, "Maj", "↑"], label: "Monter la ligne active" },
        { keys: [alt, "Maj", "↓"], label: "Descendre la ligne active" },
        { keys: ["Tab"], label: "Cellule suivante" },
        { keys: ["Entrée"], label: "Cellule du dessous" },
        { keys: ["F2"], label: "Modifier la cellule" },
        { keys: [mod, "D"], label: "Recopier la cellule du dessus" },
        { keys: ["Suppr"], label: "Vider les cellules ou supprimer les lignes cochées" },
        { keys: [mod, "C"], label: "Copier les lignes cochées" },
        { keys: [mod, "Maj", "A"], label: "Insérer un ouvrage" },
      ],
    },
    ...(activeContext === "takeoff" ? [{
      // The tool frame's own keys (src/components/workspace), on every screen that shows a plan.
      id: "workspace",
      title: "Métré · écrans de plan",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["M"], label: "Plan seul : masquer ou afficher l’interface" },
        { keys: ["F6"], label: "Volet suivant (Maj pour le précédent)" },
        { keys: ["S"], label: uiString("Symboles identiques : touchez un symbole pour voir ses semblables (S de nouveau pour quitter)") },
        { keys: ["F"], label: uiString("Forme : poser un cercle, un losange ou un rectangle sur le plan (F de nouveau pour quitter)") },
        { keys: ["B"], label: uiString("Ouvrir ou fermer les annotations personnelles du plan") },
        { keys: [uiString("Clic molette")], label: uiString("Maintenir et glisser : déplacer le plan, même avec un outil actif") },
        { keys: [mod, uiString("Molette")], label: uiString("Zoomer sur le plan") },
      ],
    }, {
      // The list of postes of the poste's screen (ItemDetailPostesPanel, onListKey): its foot said these keys before the end
      // rail took its place from 64rem.
      id: "postes",
      title: "Métré · liste des postes",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["↑", "↓"], label: "Poste précédent ou suivant" },
        { keys: ["Entrée"], label: "Aller à la preuve du poste" },
        { keys: ["Échap"], label: "Revenir au tableau des postes" },
      ],
    }, {
      // The hand measures of a poste in a metric length or in m² (src/components/takeoff/hand-measures): every one also
      // has a visible control. The keys are HAND_MEASURES_KEYS.
      id: "hand-measures",
      title: "Métré · mesure à la main",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["L"], label: "Tracer une longueur, ou une surface sur un poste en m²" },
        { keys: ["U"], label: "Suivre un trait du plan (poste en longueur)" },
        { keys: ["Z"], label: "Remplir une zone d’un clic (poste en m²)" },
        { keys: ["Espace"], label: "Poser un point au pointeur, sélectionner le trait ou trouver la zone" },
        { keys: ["←", "↑", "→", "↓"], label: "Déplacer le pointeur sur le plan (Maj : 10 points)" },
        { keys: ["Entrée"], label: "Terminer le tracé ou fermer la surface, prendre la sélection ou enregistrer la zone" },
        { keys: [mod, "Z"], label: "Annuler le dernier point" },
        { keys: ["Tab"], label: "Trait suivant sous le point" },
        { keys: ["Échap"], label: "Annuler le tracé ou la zone, puis quitter l’outil" },
      ],
    }, {
      // The marks of a counted poste (src/components/takeoff/count-marks), from their list or the plan: every one also has
      // a labelled button in « Repères du poste ».
      id: "count-marks",
      title: "Métré · repères du poste",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["↑", "↓"], label: "Repère précédent ou suivant (Début, Fin : premier ou dernier)" },
        { keys: ["R"], label: "Retenir le repère" },
        { keys: ["Suppr"], label: "Retirer le repère, avec son motif" },
        { keys: ["T"], label: "Rétablir un repère retiré" },
        { keys: ["D"], label: "Déplacer le repère sur le plan" },
        { keys: ["A"], label: "Affecter le repère à un autre poste" },
        { keys: ["N"], label: "Ajouter un repère" },
        { keys: ["P"], label: "Déclarer la page vérifiée" },
        { keys: ["←", "↑", "→", "↓"], label: "Pendant un pointage : déplacer le réticule d’un point (Maj : 10 points)" },
        { keys: ["Entrée"], label: "Pendant un pointage : poser le repère" },
        { keys: ["Échap"], label: "Pendant un pointage : quitter sans poser" },
      ],
    }, {
      id: "count-zones",
      title: "Métré · revue par zones",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["G"], label: "Garder les repères sûrs de la zone" },
        { keys: ["X"], label: "Écarter les repères de la zone" },
        { keys: ["←", "→"], label: "Zone précédente ou suivante" },
        { keys: ["↑", "↓"], label: "Repère à vérifier précédent ou suivant" },
        { keys: [mod, "Z"], label: "Annuler la dernière zone gardée ou écartée" },
        { keys: ["Échap"], label: "Quitter la revue par zones" },
      ],
    }, {
      id: "takeoff",
      title: "Métré · revue des symboles",
      icon: <ScanSearch aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: ["R"], label: "Retenir le candidat" },
        { keys: ["Suppr"], label: "Retirer le candidat" },
        { keys: [mod, "Z"], label: "Annuler la dernière décision du brouillon de revue" },
      ],
    }] : []),
    {
      id: "selection",
      title: "Sélection",
      icon: <SquareDashedIcon aria-hidden="true" className="size-3.5" />,
      shortcuts: [
        { keys: [mod, "A"], label: "Tout sélectionner" },
        { keys: ["Maj", "Clic"], label: "Sélectionner une plage" },
        { keys: [mod, "Clic"], label: "Basculer une ligne" },
        { keys: ["Échap"], label: "Tout désélectionner" },
      ],
    },
  ];
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      className={cn(
        "inline-flex h-6 min-w-6 items-center justify-center rounded-control",
        "border border-border bg-muted",
        "px-2 font-mono text-micro font-medium text-foreground-secondary",
        "shadow-xs"
      )}
    >
      {children}
    </kbd>
  );
}

type KeyboardShortcutsModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Current context to highlight the relevant group */
  activeContext?: ShortcutContext;
};

export function KeyboardShortcutsModal({
  open,
  onOpenChange,
  activeContext = "navigation",
}: KeyboardShortcutsModalProps) {
  const isMac = useIsMac();
  const groups = buildShortcutGroups(isMac, activeContext);

  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <DialogContent size="lg" className="gap-0 overflow-hidden p-0 sm:max-w-xl sm:p-0">
        <DialogHeader className="flex-row items-center gap-2 border-b border-border px-6 py-4 pr-(--reserve-dialog-close)">
          <span
            aria-hidden="true"
            className="flex size-8 shrink-0 items-center justify-center rounded-control bg-primary/10 text-primary"
          >
            <KeyboardIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle className="text-base font-semibold">Raccourcis clavier</DialogTitle>
            <DialogDescription className="text-xs">
              Retrouvez les commandes clavier de MergeOne.
            </DialogDescription>
          </div>
        </DialogHeader>

        <div className="max-h-[60vh] space-y-6 overflow-y-auto overscroll-contain px-6 py-4">
          {groups.map((group) => {
            const isHighlighted = group.id === activeContext;
            const headingId = `keyboard-shortcuts-${group.id}`;

            return (
              <section
                key={group.id}
                aria-labelledby={headingId}
                className={cn(
                  "rounded-card border p-4 transition-colors",
                  isHighlighted
                    ? "border-brand-accent/30 bg-brand-accent/5"
                    : "border-border bg-transparent"
                )}
              >
                <div className="mb-4 flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex size-6 items-center justify-center rounded-control",
                      isHighlighted
                        ? "bg-brand-accent/10 text-brand-accent-dark"
                        : "bg-muted text-muted-foreground"
                    )}
                  >
                    {group.icon}
                  </span>
                  <h3
                    id={headingId}
                    className={cn(
                      "text-xs font-semibold uppercase tracking-wider",
                      isHighlighted ? "text-brand-accent-dark" : "text-muted-foreground"
                    )}
                  >
                    {group.title}
                  </h3>
                  {isHighlighted ? (
                    <Badge variant="accent" size="sm" className="ml-auto">
                      Contexte actif
                    </Badge>
                  ) : null}
                </div>

                <dl className="space-y-2">
                  {group.shortcuts.map((shortcut) => (
                    <div
                      key={shortcut.label}
                      className="flex items-center justify-between gap-4 rounded-control px-2 py-2 transition-colors hover:bg-muted/50"
                    >
                      <dt className="text-sm text-foreground">{shortcut.label}</dt>
                      <dd className="flex shrink-0 items-center gap-1">
                        {shortcut.keys.map((key, i) => (
                          <span key={`${shortcut.label}-${key}-${i}`} className="flex items-center gap-1">
                            {i > 0 ? (
                              <span aria-hidden="true" className="text-micro text-muted-foreground">
                                +
                              </span>
                            ) : null}
                            <Kbd>{key}</Kbd>
                          </span>
                        ))}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            );
          })}
        </div>

        <DialogFooter className="mt-0 flex-row items-center justify-between gap-4 border-t border-border px-6 py-4 sm:justify-between">
          <p className="text-micro text-muted-foreground">
            Appuyez sur <Kbd>?</Kbd> pour ouvrir ce panneau
          </p>
          <DialogClose render={<Button variant="ghost" size="sm" />}>Fermer</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
