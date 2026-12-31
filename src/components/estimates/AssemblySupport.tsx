import { supportQuantities } from "@/lib/estimates/pipe-support";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { plural } from "@/lib/text/plural";
import { type AssemblyDraftItem, type AssemblyDraftMember } from "./assembly-editor-draft";
import { applySupport, manualTimeInexact, savedSupport } from "./assembly-support";

type Props = {
  items: AssemblyDraftItem[];
  members: AssemblyDraftMember[];
  unit: string;
  description: string;
  memberName: (id: string) => string;
  disabled: boolean;
  apply: (result: NonNullable<ReturnType<typeof applySupport>>) => void;
};

const decimal = (text: string) => /^\d+(?:[,.]\d+)?$/.test(text.trim()) ? Number(text.replace(",", ".")) : NaN;
const fr = (n: number) => String(n).replace(".", ",");

export function AssemblySupport(props: Props) {
  const [open, setOpen] = useState(false);
  if (!/^(ml|m)$/i.test(props.unit.trim())) return null;
  const clamps = props.items.filter(i => i.productId && i.costType === "material" &&
    i.unit.trim().toLowerCase() === "u" && (savedSupport(i) || /\bcolliers?\b/i.test(i.title)));
  const points = props.members.filter(m => m.childAssemblyId);
  if (!clamps.length || !points.length) return null;
  const lined = clamps.find(i => savedSupport(i)?.kind === "lined");
  const insulated = clamps.find(i => savedSupport(i)?.kind === "insulated");
  const saved = (lined && savedSupport(lined)) || (insulated && savedSupport(insulated));
  const point = points.find(m => m.childAssemblyId === saved?.child);
  const q = saved && supportQuantities(saved.layout);
  const matches = saved && q && Number(point?.quantity) === q.point && Number(lined?.defaultQuantity ?? 0) === q.lined &&
    Number(insulated?.defaultQuantity ?? 0) === q.insulated && clamps.every(item => {
      const mark = savedSupport(item);
      return !mark || (mark.child === saved.child && (mark.kind === "lined" ? item === lined : item === insulated) &&
        mark.layout.spacing === saved.layout.spacing && mark.layout.tubes === saved.layout.tubes &&
        mark.layout.insulated === saved.layout.insulated);
    });
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-control border border-border bg-surface px-4 py-2 text-sm">
      <Button type="button" variant="outline" size="sm" disabled={props.disabled} onClick={() => setOpen(true)}>
        Régler le supportage
      </Button>
      {saved && matches
        ? <span>Entraxe {fr(saved.layout.spacing)} m - {plural(saved.layout.tubes, "tube")} par support - {fr(saved.layout.insulated)} % isolés</span>
        : <span className="text-muted-foreground">Quantités manuelles - Calculer par mètre</span>}
      {open && <Settings {...props} clamps={clamps} points={points} close={() => setOpen(false)} />}
    </div>
  );
}

function Settings({ items, members, description, clamps, points, memberName, close, apply, disabled }: Props & {
  clamps: AssemblyDraftItem[]; points: AssemblyDraftMember[]; close: () => void;
}) {
  const paired = clamps.find(i => savedSupport(i)?.kind === "lined");
  const cold = clamps.find(i => savedSupport(i)?.kind === "insulated");
  const saved = (paired && savedSupport(paired)) || (cold && savedSupport(cold));
  const [linedKey, setLinedKey] = useState(paired?.key ?? "");
  const [coldKey, setColdKey] = useState(cold?.key ?? "");
  const [child, setChild] = useState(points.some(p => p.childAssemblyId === saved?.child) ? saved?.child ?? "" : "");
  const [spacing, setSpacing] = useState(saved ? fr(saved.layout.spacing) : "");
  const [tubes, setTubes] = useState(saved ? fr(saved.layout.tubes) : "");
  const [share, setShare] = useState(saved ? fr(saved.layout.insulated) : "");
  const layout = { spacing: decimal(spacing), tubes: decimal(tubes), insulated: decimal(share) };
  const q = supportQuantities(layout);
  const lined = clamps.find(i => i.key === linedKey);
  const insulated = clamps.find(i => i.key === coldKey);
  const point = points.find(m => m.childAssemblyId === child);
  const result = point &&
    applySupport(items, members, description, { lined, insulated, point }, layout);
  const removed = q && (q.lined === 0 ? lined : q.insulated === 0 ? insulated : null);
  const unassigned = clamps.filter(i => savedSupport(i) && i !== lined && i !== insulated).map(i => i.title);
  if (saved && child !== saved.child && points.some(p => p.childAssemblyId === saved.child)) {
    unassigned.push(memberName(saved.child));
  }
  const options = clamps.map(i => <option key={i.key} value={i.key}>{i.title}</option>);
  return (
    <Dialog open onOpenChange={value => { if (!value) close(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>Supportage par mètre de tube</DialogTitle>
          <DialogDescription>Un collier par tube à chaque point. Le coût et le temps du point viennent du sous-kit.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 overflow-y-auto p-1 text-sm">
          <label>Point de fixation
            <NativeSelect value={child} onChange={e => setChild(e.target.value)}>
              <option value="">Choisir un sous-kit</option>
              {points.map(m => <option key={m.key} value={m.childAssemblyId}>{memberName(m.childAssemblyId)}</option>)}
            </NativeSelect>
          </label>
          <label>Collier garni
            <NativeSelect value={linedKey} onChange={e => setLinedKey(e.target.value)}>
              <option value="">Choisir un article</option>{options}
            </NativeSelect>
          </label>
          <label>Collier isolé
            <NativeSelect value={coldKey} onChange={e => setColdKey(e.target.value)}>
              <option value="">Choisir un article</option>{options}
            </NativeSelect>
          </label>
          <div className="grid gap-4 sm:grid-cols-3">
            <label>Entraxe (m)<Input inputMode="decimal" value={spacing} onChange={e => setSpacing(e.target.value)} /></label>
            <label>Tubes par support<Input inputMode="numeric" value={tubes} onChange={e => setTubes(e.target.value)} /></label>
            <label>Colliers isolés (%)<Input inputMode="decimal" value={share} onChange={e => setShare(e.target.value)} /></label>
          </div>
          <p aria-live="polite" className="rounded-control bg-surface-subtle p-4 tabular-nums">
            {q ? `Par mètre - Garnis ${fr(q.lined)} - Isolés ${fr(q.insulated)} - Points ${fr(q.point)}`
              : "Entraxe positif, nombre entier de tubes, pourcentage de 0 à 100."}
          </p>
          {lined && insulated && lined.productId === insulated.productId &&
            <p role="alert">Choisissez deux articles distincts.</p>}
          {q && ((!lined && q.lined > 0) || (!insulated && q.insulated > 0)) &&
            <p>Choisissez un collier pour chaque part. Ajoutez d&apos;abord les articles manquants.</p>}
          {q && (manualTimeInexact(lined, q.lined) || manualTimeInexact(insulated, q.insulated)) &&
            <p role="alert">Ce temps donne plus de quatre décimales par unité. Ajustez-le avant un usage en devis.</p>}
          {unassigned.length > 0 && <p className="text-warning">Restent comptés séparément dans l&apos;ouvrage - {unassigned.join(", ")}.</p>}
          {saved && q && layout.tubes !== saved.layout.tubes &&
            <p className="text-warning">Vérifiez que le sous-kit convient au nouveau nombre de tubes.</p>}
          {removed && <p className="text-warning">La ligne « {removed.title} » sera retirée de cet ouvrage.</p>}
          <p className="text-xs text-muted-foreground">Les temps saisis à la main sont conservés. Enregistrez ensuite l&apos;ouvrage.</p>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={close}>Annuler</Button>
          <Button type="button" disabled={disabled || !result} onClick={() => {
            if (result) { apply(result); close(); }
          }}>{removed ? "Retirer la ligne et appliquer" : "Appliquer aux lignes"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
