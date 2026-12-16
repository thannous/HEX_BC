/**
 * What the assistant's reading line says while a page tool runs, and under an answer when it was refused. A table of
 * fixed sentences: the interface catalogue collects it, and the conversation translates each one where it shows it.
 */
export const PAGE_TOOL_ACTIVITY_LABELS = {
  openPage: "Lecture de la page ouverte",
  cctpRequirements: "Lecture des exigences du CCTP",
  materialRequest: "Préparation de la demande de matériel",
  materialDraftRead: "Lecture du brouillon de matériel",
  materialDraftFix: "Correction du brouillon de matériel",
  takeoffGaps: "Lecture des écarts du métré",
  gapReview: "Ouverture de la revue des écarts",
  nextItem: "Poste suivant",
  itemDecision: "Préparation d’une décision sur le poste",
  itemDpgf: "Lecture de la référence DPGF du poste",
  nextLine: "Ligne suivante à chiffrer",
  lineOffers: "Lecture des offres de la ligne",
  lineProposal: "Préparation d’une proposition sur la ligne",
  templateList: "Liste des gabarits de postes",
  templateRead: "Lecture d’un gabarit de postes",
  templatePreview: "Aperçu d’un gabarit dans l’affaire",
  templateItems: "Préparation de postes dans le gabarit",
  planSheet: "Lecture de la feuille de plan",
  planCommand: "Demande sur la feuille affichée",
  roomOutline: "Proposition d’un contour de pièce",
  surfaceRead: "Lecture de la surface mesurée",
  surfaceDeduction: "Proposition d’une zone à déduire",
  countSheet: "Lecture de la feuille de comptage",
  countExample: "Proposition d’un symbole d’exemple",
} as const;
