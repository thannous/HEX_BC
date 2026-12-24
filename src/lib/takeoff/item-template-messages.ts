/**
 * Every message the template import says (row notes, refusals, the reading of a JSON definition): its French text is
 * the key of the interface catalogs, written here as a `label` the catalogue scan reads (scripts/i18n/catalogue.cjs).
 * The reading and merging code says them through a `Translate` function: the dialog passes its language's, tests and
 * servers the identity, so the French stays the reference wording.
 */

/** Turns a catalogue key into the member's language; the identity in French. */
export type Translate = (key: string) => string;
export const frenchText: Translate = (key) => key;

export const ITEM_TEMPLATE_MESSAGES = {
  tooLong: { label: "{field} : {max} caractères au plus" },
  invalidLineId: { label: "ID poste « {id} » invalide : lettres minuscules, chiffres et tirets, 64 caractères au plus" },
  invalidFamilyId: { label: "ID famille « {id} » invalide : lettres minuscules, chiffres et tirets, 64 caractères au plus" },
  tooManySynonyms: { label: "Synonymes : 20 au plus" },
  synonymTooLong: { label: "Synonymes : 120 caractères au plus chacun" },
  noLabelColumn: { label: "Aucune colonne de désignation : choisissez la colonne « Désignation »." },
  missingFamily: { label: "Famille manquante : la colonne « Famille » est vide." },
  pastHeadings: { label: "La ligne continue après la dernière colonne titrée : donnez un titre à la colonne en plus, ou vérifiez les guillemets et les séparateurs de la ligne." },
  missingLabel: { label: "Désignation manquante." },
  familyInError: { label: "Non repris : famille de la ligne {row} en erreur." },
  lineIdUsed: { label: "ID poste « {id} » déjà employé ligne {row}." },
  conflictingId: { label: "Même ID poste que la ligne {row} avec une autre définition." },
  conflictingRow: { label: "Même poste que la ligne {row} avec une autre définition." },
  collapsed: { label: "Même poste que la ligne {row} : regroupé." },
  retiredId: { label: "ID poste « {id} » retiré du gabarit : un nouvel identifiant est attribué." },
  nothingToTake: { label: "Aucun poste à reprendre dans ce fichier." },
  emptyTemplateSheet: { label: "L’onglet « {sheet} » est vide : collez-y votre liste, puis importez de nouveau." },
  onlyGuideSheets: { label: "Ce classeur ne contient que les onglets « Exemple » et « Mode d’emploi », qui ne sont jamais importés : collez votre liste dans un onglet « Gabarit », puis importez de nouveau." },
  nothingReadable: { label: "Aucune ligne lisible : corrigez les lignes en erreur ou le choix des colonnes." },
  replaceWithErrors: { label: "« Remplacer » est indisponible tant que des lignes du fichier sont en erreur : leurs postes seraient retirés. Rien n’a été repris." },
  replaceIncomplete: { label: "« Remplacer » est indisponible : le fichier n’a peut-être pas été lu en entier, et les postes des lignes non lues seraient retirés. Rien n’a été repris." },
  tooManyLines: { label: "Le gabarit compterait {count} postes : 1 000 au plus. Rien n’a été repris." },
  tooManyFamilies: { label: "Le gabarit compterait {count} familles : 50 au plus. Rien n’a été repris." },
  nothingTaken: { label: "{reason} Rien n’a été repris." },
  invalidTemplate: { label: "Gabarit invalide" },
  fileTooHeavy: { label: "Fichier trop lourd : 5 Mo au plus." },
  fileKind: { label: "Choisissez un fichier .xlsx, .csv ou .json." },
  jsonUnreadable: { label: "Ce fichier JSON est illisible : exportez-le depuis un gabarit MergeOne." },
  csvUnclosedQuote: { label: "Le fichier CSV contient un guillemet non refermé (à partir de la ligne {row}) : corrigez-le puis réessayez." },
  noRows: { label: "Ce fichier ne contient aucune ligne." },
  workbookUnreadable: { label: "Ce fichier est illisible : vérifiez qu’il s’ouvre dans Excel." },
  noSheet: { label: "Ce fichier ne contient aucune feuille lisible." },
  unknownKey: { label: "Clé inconnue : {keys}" },
  expectedType: { label: "{field} : {type} est attendu." },
  tooLongSentence: { label: "{field} : {max} caractères au plus." },
  required: { label: "{field} : champ obligatoire." },
  atLeast: { label: "{field} : {min} au moins." },
  atMost: { label: "{field} : {max} au plus." },
  contractVersion: { label: "Version du contrat non prise en charge : exportez de nouveau le gabarit." },
  unsupportedValue: { label: "{field} : valeur non prise en charge." },
  invalidValue: { label: "{field} : valeur invalide." },
  invalidIdentifier: { label: "Identifiant invalide : lettres minuscules, chiffres et tirets." },
  duplicateFamily: { label: "Famille « {id} » en double." },
  duplicateLine: { label: "Poste « {id} » en double : chaque poste garde un identifiant unique." },
  lineCount: { label: "Le gabarit compte de 1 à 1 000 postes." },
  whereFamilyLine: { label: "Famille {family}, poste {line}" },
  whereFamily: { label: "Famille {family}" },
  whereDefinition: { label: "Définition" },
} as const;
export type ItemTemplateMessageKey = keyof typeof ITEM_TEMPLATE_MESSAGES;

/** The names of a line's fields and of a definition's parts, and of the value types a JSON definition expects. */
export const ITEM_TEMPLATE_WORDS = {
  label: { label: "Désignation" }, unit: { label: "Unité" }, basis: { label: "Base de mesure" }, reference: { label: "Référence" },
  network: { label: "Réseau" }, material: { label: "Matériau" }, diameter: { label: "DN" }, convention: { label: "Convention" },
  scope: { label: "Périmètre" }, family: { label: "Famille" }, synonyms: { label: "Synonymes" }, synonym: { label: "Synonyme" },
  contract: { label: "Version du contrat" }, title: { label: "Titre" }, families: { label: "Familles" }, id: { label: "Identifiant" },
  lines: { label: "Postes" }, qualifiers: { label: "Discriminants" }, value: { label: "Valeur" },
  typeString: { label: "un texte" }, typeNumber: { label: "un nombre" }, typeArray: { label: "une liste" },
  typeObject: { label: "un objet" }, typeBoolean: { label: "un booléen" }, typeOther: { label: "une autre valeur" },
} as const;
export type ItemTemplateWord = keyof typeof ITEM_TEMPLATE_WORDS;

/** A word in the member's language. */
export const word = (t: Translate, key: ItemTemplateWord) => t(ITEM_TEMPLATE_WORDS[key].label);

/** A translated text with its `{placeholders}` filled with the values given; an unknown placeholder stays as written. */
export function fillPlaceholders(text: string, values: Readonly<Record<string, string | number>>) {
  return text.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(values, name) ? String(values[name]) : token);
}

/** A message in the member's language, its `{placeholders}` filled with the values given (already in that language). */
export function say(t: Translate, key: ItemTemplateMessageKey, values: Readonly<Record<string, string | number>> = {}) {
  return fillPlaceholders(t(ITEM_TEMPLATE_MESSAGES[key].label), values);
}
