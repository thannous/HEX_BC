import { Button } from "@/components/ui/button";
import type { QuoteScopeNote } from "@/lib/affaires/accepted-quote-notes";

export function QuoteNoteList({ notes, openPdf, pdfHref }: {
  notes: QuoteScopeNote[]; openPdf?: (page: number) => void; pdfHref?: string;
}) {
  return <ul className="grid gap-1 text-left text-xs font-normal">
    {notes.map((note, index) => {
      const page = note.source.match(/^P\. (\d+)/)?.[1];
      return <li key={`${note.source}-${index}`} className="break-words">
        <strong>{note.code}</strong> - {note.text}
        <span className="ml-2 text-muted-foreground">{page && openPdf
          ? <Button type="button" size="xs" variant="link" className="font-normal underline" onClick={() => openPdf(Number(page))}>{note.source.replaceAll(" · ", " - ")}</Button>
          : page && pdfHref ? <a href={`${pdfHref}#page=${page}`} target="_blank" rel="noopener noreferrer" className="text-primary underline">{note.source.replaceAll(" · ", " - ")}</a>
            : note.source.replaceAll(" · ", " - ")}</span>
      </li>;
    })}
  </ul>;
}

export function QuoteNoteSections({ groups, openPdf, pdfHref }: {
  groups: Map<string, { title: string; notes: QuoteScopeNote[] }>; openPdf?: (page: number) => void; pdfHref?: string;
}) {
  return <div className="grid gap-4">
    {[...groups].map(([key, group]) => <div key={key} className="grid gap-2">
      <h3 className="text-sm font-medium">{group.title}</h3>
      <QuoteNoteList notes={group.notes} openPdf={openPdf} pdfHref={pdfHref} />
    </div>)}
  </div>;
}
