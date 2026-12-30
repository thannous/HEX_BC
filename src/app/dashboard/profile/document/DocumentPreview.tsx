import Image from "next/image";
import { useEffect, useRef, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, List, Maximize2, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { chapters, contentsOf, type Sheet } from "@/lib/profile-export/document/contents";
import styles from "./document.module.css";

export function Modal({ titleId, close, children }: { titleId: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className={styles.dialog} aria-labelledby={titleId} ref={ref}
    onClose={event => { if (event.target === event.currentTarget && !event.currentTarget.open) close(); }}>
    {children}
  </dialog>;
}

function Paper({ sheet, prefix }: { sheet: Sheet; prefix: string }) {
  return <>
    <div className={styles.kicker}>{prefix}{chapters[sheet.chapter]}</div>
    <h3>{sheet.title}</h3>
    <p className={styles.detail}>{sheet.detail}</p>
    {sheet.logo && <Image src={sheet.logo.src} alt="Logo" unoptimized width={sheet.logo.width} height={sheet.logo.height}
      className="my-4 h-auto max-h-20 w-auto max-w-48 object-contain" />}
    {sheet.blocks.map((block, i) => "text" in block ? <div key={i}>
      {block.label && <h4>{block.label}</h4>}
      <p className={block.label ? undefined : styles.detail}>{block.text}</p>
    </div> : <table key={i}><tbody>{block.rows.map((row, j) =>
      <tr key={j} className={block.header && j === 0 ? styles.heading : undefined}>
        {row.map((cell, k) => <td key={k}>{cell}</td>)}
      </tr>)}</tbody></table>)}
  </>;
}

export function DocumentPreview({ sheets, active, jump, enlarge, close }: {
  sheets: Sheet[]; active: string | null; jump: (id: string | null) => void; enlarge?: () => void; close?: () => void;
}) {
  const multi = sheets.length > 1;
  const pages = multi ? [null, ...sheets] : sheets;
  const index = Math.max(0, pages.findIndex(page => page?.id === active));
  const current = pages[index];
  const go = (i: number) => jump(pages[i]?.id ?? null);
  const groups = contentsOf(sheets);
  const number = (i: number) => String(i).padStart(2, "0");
  const positions = new Map(sheets.map((sheet, i) => [sheet.id, number(i + 1)]));
  return <section className={styles.preview} aria-label="Aperçu du document">
    <div className={styles.bar}>
      <h2 id={close ? "document-full" : undefined}>Aperçu</h2>
      <div className={styles.tools}>
        {multi && <Button type="button" variant="ghost" size="icon-sm" onClick={() => go(0)} disabled={!index} aria-label="Sommaire" title="Sommaire"><List /></Button>}
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => go(index - 1)} disabled={!index} aria-label="Page précédente"><ChevronLeft /></Button>
        <span aria-live="polite">{multi ? index ? "Fiche " + number(index) + " / " + sheets.length : "Sommaire" : current ? "1 / 1" : "0 / 0"}</span>
        <Button type="button" variant="ghost" size="icon-sm" onClick={() => go(index + 1)} disabled={index >= pages.length - 1} aria-label="Page suivante"><ChevronRight /></Button>
        {close ? <Button type="button" variant="ghost" size="icon-sm" onClick={close} aria-label="Fermer l’aperçu"><X /></Button>
          : <Button type="button" variant="ghost" size="icon-sm" disabled={!pages.length} onClick={enlarge} aria-label="Agrandir l’aperçu"><Maximize2 /></Button>}
      </div>
    </div>
    <div className={styles.canvas} key={current?.id ?? "index"} tabIndex={0} role="region" aria-label="Contenu du document">
      {!sheets.length ? <p className="m-auto text-sm text-muted-foreground">Sélectionnez un élément à exporter.</p>
        : <article className={styles.page}>
          <div className={styles.letterhead}>MergeOne</div>
          {current ? <>
            <Paper sheet={current} prefix={multi ? number(index) + "    /    " : ""} />
            {multi && <Button type="button" variant="ghost" size="xs" className={styles.back} onClick={() => go(0)}><ArrowLeft />Retour au sommaire</Button>}
          </> : <>
            <h3>Modèles et communications</h3>
            <h4>Sommaire</h4>
            {groups.map(group => <div key={group.chapter}>
              <h5>{group.title}</h5>
              {group.items.map(item => <Button type="button" variant="ghost" size="xs" className={styles.toc} key={item.id} onClick={() => jump(item.id)}>
                <span>{item.title}{item.chapter === "drafts" && " · " + item.detail}</span>
                <b>{positions.get(item.id)}</b>
              </Button>)}
            </div>)}
          </>}
        </article>}
    </div>
  </section>;
}
