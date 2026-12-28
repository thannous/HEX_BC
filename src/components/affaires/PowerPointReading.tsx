import { LEGACY_PPT_NOTICE, type AffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";

export function PowerPointReading({ format, presentation, issues }: {
  format: "ppt" | "pptx";
  presentation?: AffaireIntakeExtractedMetadata["presentation"];
  issues: string[];
}) {
  if (format === "ppt" || !presentation) {
    return <div className="document-preview-empty">
      {format === "ppt" ? LEGACY_PPT_NOTICE : issues.find(issue => /^(Présentation|Aucun texte|La présentation)/.test(issue))
        ?? "Le texte et les tableaux seront disponibles après l'analyse. Téléchargez l'original pour voir les diapositives."}
    </div>;
  }
  return <section aria-label="Lecture PowerPoint" tabIndex={0}
    className="min-w-0 flex-1 overflow-y-auto bg-surface px-4 text-sm wrap-anywhere">
    <header className="border-b border-border py-2">
      <h3 className="font-semibold">Extraits par diapositive</h3>
      {issues.filter(issue => /^(Lecture partielle du PPTX|Visuels partiels|Lecture du texte et des tableaux)/.test(issue))
        .map(issue => <p key={issue} className="mt-1 text-xs text-warning">{issue}</p>)}
    </header>
    {presentation.slides.map(slide => <article key={slide.number} className="border-b border-border py-4 last:border-0">
      <h4 className="mb-2 text-xs font-semibold text-primary">Diapositive {slide.number} sur {presentation.count}</h4>
      {slide.text && <p className="whitespace-pre-wrap">{slide.text}</p>}
      {slide.observations.length > 0 ? <div className="mt-2 rounded-control bg-surface-subtle p-2">
        <p className="text-xs font-semibold">Lecture IA à vérifier</p>
        <ul className="mt-1 list-disc pl-4">{slide.observations.map((text, i) => <li key={i}>{text}</li>)}</ul>
      </div> : !slide.text && <p>Image sans texte extrait.</p>}
    </article>)}
  </section>;
}
