import { Activity, FolderOpen, Ruler } from "lucide-react";

import { Button } from "@/components/ui/button";

const spaces = [
  { key: "dossier", label: "Dossier", Icon: FolderOpen },
  { key: "preparation", label: "Préparation", Icon: Ruler },
  { key: "suivi", label: "Suivi", Icon: Activity },
] as const;

type Space = (typeof spaces)[number]["key"];

/** Navigation is owned by the hub, including checks before leaving an unsaved preparation. */
export function DirectNavigation({ current, onDossier, onPreparation, onSuivi, hint }: {
  current: Space;
  onDossier?: () => void;
  onPreparation?: () => void;
  onSuivi?: () => void;
  hint?: string;
}) {
  const actions = { dossier: onDossier, preparation: onPreparation, suivi: onSuivi };
  return <div className="@container mb-2">
    <nav aria-label="Direct · de l’affaire au métré"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border">
      <span className="hidden text-sm font-semibold text-muted-foreground @[36rem]:inline">Direct</span>
      <div className="flex w-full justify-between gap-1 @[28rem]:w-auto @[28rem]:gap-2">
        {spaces.map(({ key, label, Icon }) => {
          const active = current === key;
          return <Button variant="ghost" key={key} type="button" aria-current={active ? "page" : undefined}
            disabled={!actions[key]} onClick={actions[key]}
            className="inline-flex rounded-none min-h-11 items-center gap-1 border-b-2 border-transparent px-1 text-xs font-medium text-muted-foreground enabled:hover:text-primary disabled:opacity-55 aria-[current=page]:border-primary aria-[current=page]:text-primary aria-[current=page]:opacity-100 @[23rem]:px-2 @[23rem]:text-sm">
            <Icon aria-hidden className="hidden size-4 @[23rem]:inline" />{label}
          </Button>;
        })}
      </div>
      {hint && <span className="mb-2 ml-auto text-xs text-muted-foreground @[42rem]:mb-0">{hint}</span>}
    </nav>
  </div>;
}
