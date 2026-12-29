"use client";

import { useState } from "react";
import { ChevronDown, ClipboardList, Download, Eye, Files, FileText, IdCard, Mails, RotateCcw, Truck, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { chapterOrder, chapters, type Chapter, type Sheet } from "@/lib/profile-export/document/contents";
import { toggle, type ExportOwner } from "@/lib/profile-export/selection";
import { DocumentPreview, Modal } from "./DocumentPreview";
import { useDocumentRequest } from "./useDocumentRequest";
import styles from "./document.module.css";

const groups = {
  identity: [IdCard, "bg-warning-light text-warning", "Coordonnées, signature et mise en page"],
  clients: [Mails, "bg-info-light text-primary", "Préchiffrage et envoi de devis"],
  suppliers: [Truck, "bg-success-light text-success", "Modèles de demande de prix"],
  orders: [ClipboardList, "bg-violet-subtle text-violet", "Modèles de l’entreprise"],
  drafts: [Files, "bg-danger-light text-danger", "Mes consultations enregistrées et non envoyées"],
} as const;

export default function ModelDocument({ owner, close }: { owner: ExportOwner; close: () => void }) {
  const request = useDocumentRequest(owner);
  const { models, drafts, selected, setSelected, busy, error, withDrafts } = request;
  const [expanded, setExpanded] = useState<Chapter[]>(["clients"]);
  const [active, setActive] = useState<string | null>(null);
  const [large, setLarge] = useState(false);
  const allowDrafts = canWriteEstimateWorkflows(owner.role);
  const all = [...models, ...(drafts?.sheets ?? [])];
  const chosen = new Set(selected);
  const sheets = all.filter(s => chosen.has(s.id));
  const n = sheets.length;
  const count = sheets.filter(s => s.chapter === "drafts").length;
  const preview = { sheets, active, jump: setActive };
  function change(ids: string[]) {
    setSelected(ids);
    setActive(null);
  }
  function selectAll() {
    const select = (extra: Sheet[]) => change([...models, ...extra].map(s => s.id));
    if (allowDrafts) withDrafts(select);
    else select([]);
  }
  function group(key: Chapter) {
    if (key === "drafts" && !allowDrafts) return null;
    const [Icon, color, desc] = groups[key];
    const items = all.filter(sheet => sheet.chapter === key);
    const ids = items.map(s => s.id);
    const checked = ids.filter(id => chosen.has(id)).length;
    const pending = key === "drafts" && !drafts;
    const open = expanded.includes(key);
    const disabled = !pending && items.length === 0;
    const title = chapters[key];
    function visit(action: (keys: string[]) => void) {
      if (pending) withDrafts(results => action(results.map(s => s.id)));
      else action(ids);
    }
    function expand() {
      visit(() => setExpanded(toggle(expanded, [key], !open)));
    }
    return <div key={key} className={styles.group}>
      <div className={styles.row}>
        <label className={styles.checkbox}>
          <input type="checkbox" aria-label={title} disabled={disabled || !!busy}
            ref={el => { if (el) el.indeterminate = checked > 0 && checked < items.length; }}
            checked={checked > 0 && checked === items.length}
            onChange={() => visit(keys => {
              if (keys.length) change(toggle(selected, keys, checked < keys.length));
              else setExpanded(toggle(expanded, [key], true));
            })} />
        </label>
        <Button type="button" variant="ghost" size="xs" className={styles.name} aria-expanded={open} aria-controls={"items-" + key}
          onClick={expand} disabled={!!busy}>
          <span className={color}><Icon /></span>
          <span><strong>{title}</strong><small>{key === "drafts" && busy === "drafts" ? "Lecture des brouillons…" :
            disabled && key === "drafts" ? "Aucun brouillon disponible" : desc}</small></span>
        </Button>
        <Button type="button" variant="ghost" size="xs" className={styles.only} aria-label={"Ce volet seul · " + title} disabled={!!busy || disabled}
          onClick={() => visit(keys => { change(keys); setExpanded([key]); })}>Ce volet seul</Button>
        <span className={styles.amount} data-checked={checked > 0}>{pending ? "—" : checked + " / " + items.length}</span>
        <Button type="button" variant="ghost" size="icon-sm" className={styles.icon} onClick={expand} disabled={!!busy}
          aria-expanded={open} aria-label={"Détail · " + title} aria-controls={"items-" + key}><ChevronDown /></Button>
      </div>
      <div hidden={!open} className={styles.children} id={"items-" + key}>
        {items.map(item => <div key={item.id} className={styles.child}>
          <label>
            <input type="checkbox" checked={chosen.has(item.id)} disabled={!!busy}
              onChange={event => change(toggle(selected, [item.id], event.target.checked))} />
            <span>{item.title}{key === "drafts" && <small>{item.detail}</small>}</span>
          </label>
          {chosen.has(item.id) && <Button type="button" variant="ghost" size="icon-sm" className={styles.icon} aria-label={"Voir " + item.title}
            onClick={() => {
              setActive(item.id);
              if (window.matchMedia("(max-width: 760px)").matches) setLarge(true);
            }}><Eye /></Button>}
        </div>)}
      </div>
    </div>;
  }

  return <Modal titleId="models-title" close={close}>
    <div className={styles.frame}>
      <header className={styles.header}>
        <div><h1 id="models-title">Modèles et communications</h1>
          <p>Choisissez les éléments à réunir dans un seul document modifiable.</p></div>
        <Button type="button" variant="ghost" size="sm" className={styles.reset} aria-label="Réinitialiser" disabled={!!busy}
          onClick={() => { setExpanded(["clients"]); change(models.map(s => s.id)); }}>
          <RotateCcw /><span>Réinitialiser</span>
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" className={styles.icon} aria-label="Fermer" onClick={close}><X /></Button>
      </header>
      {!models.length ? <div className="p-6" role="status">{busy ? "Lecture des modèles…" :
        <Button type="button" variant="outline" onClick={() => void request.loadModels()}>Réessayer</Button>}</div> :
        <div className={styles.board}>
          <section aria-label="Sélection" className={styles.pane}>
            <div className={styles.bar}>
              <h2>Contenu <span className={styles.amount}>{n}{allowDrafts && !drafts ? "" : " / " + all.length}</span></h2>
              <div className={styles.actions}>
                <Button type="button" variant="link" size="xs" disabled={!!busy || (n === all.length && (!allowDrafts || !!drafts))}
                  onClick={selectAll}>Tout sélectionner</Button>
                <Button type="button" variant="link" size="xs" disabled={!n || !!busy} onClick={() => change([])}>Tout désélectionner</Button>
              </div>
            </div>
            <div className={styles.scroll}>
              {chapterOrder.map(group)}
              {drafts?.notice && <p className="py-2 text-xs text-warning" role="status">{drafts.notice}</p>}
            </div>
          </section>
          <DocumentPreview {...preview} enlarge={() => setLarge(true)} />
        </div>}
      {error && <p role="alert" className="border-t border-border px-4 py-2 text-sm text-danger">{error}</p>}
      <footer className={styles.footer}>
        <FileText aria-hidden />
        <div role="status">
          <strong>Document Word (.docx)</strong>
          <small>{n ? n + (n > 1 ? " éléments" : " élément") : "Aucun élément sélectionné"}
            {count > 0 && <b> dont {count} brouillon{count > 1 ? "s" : ""}</b>}
            {n > 1 && <span> · Sommaire cliquable</span>}
          </small>
        </div>
        <Button type="button" variant="outline" className={styles.glance} disabled={!n} onClick={() => setLarge(true)}><Eye />Aperçu</Button>
        <Button type="button" size="lg" loading={busy === "download"} disabled={!n || !!busy}
          onClick={() => void request.download()}><Download />Télécharger le document</Button>
      </footer>
    </div>
    {large && <Modal titleId="document-full" close={() => setLarge(false)}>
      <DocumentPreview {...preview} close={() => setLarge(false)} />
    </Modal>}
  </Modal>;
}
