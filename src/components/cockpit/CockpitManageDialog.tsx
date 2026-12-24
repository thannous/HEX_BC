"use client";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";

const CHOICE = "flex min-h-8 cursor-pointer items-center gap-2 pointer-coarse:min-h-11";

/** Which of the estimate's suggested actions show, and which come first. Each choice is saved as it is made. */
export function CockpitManageDialog({ open, onOpenChange, suggestions, onToggle }: Readonly<{
  open: boolean;
  onOpenChange: (open: boolean) => void;
  suggestions: CockpitSuggestion[];
  onToggle: (input: { actionId: string; isHidden?: boolean; isPinned?: boolean }) => void;
}>) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Actions proposées</DialogTitle>
        </DialogHeader>
        <ul className="divide-y divide-border">
          {suggestions.map((suggestion) => (
            <li key={suggestion.actionId} className="py-2 text-sm">
              <p className="min-w-0 break-words">{suggestion.label}</p>
              <div className="flex items-center gap-6 text-muted-foreground">
                <label className={CHOICE}>
                  <input type="checkbox" aria-label={`Visible : ${suggestion.label}`} checked={!suggestion.isHidden}
                    onChange={(event) => onToggle({ actionId: suggestion.actionId, isHidden: !event.target.checked })} />
                  Visible
                </label>
                <label className={CHOICE}>
                  <input type="checkbox" aria-label={`Épinglée : ${suggestion.label}`} checked={suggestion.isPinned}
                    onChange={(event) => onToggle({ actionId: suggestion.actionId, isPinned: event.target.checked })} />
                  Épinglée
                </label>
              </div>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
