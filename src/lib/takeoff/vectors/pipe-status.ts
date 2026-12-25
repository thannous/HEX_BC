// What a plan says of a network that nobody has to lay: it is there already (« existant », « conservé », « maintenu »), it
// goes away (« à déposer », « démoli », « abandonné ») or it is another's (« hors lot », « hors marché », « hors projet »).
// One list of words for the layers, the legend rows and the labels. Every function reads normalised text (vocabulary.ts
// normalizeToken: capitals, without accents).

/** Work to do on a pipe, whatever else is said of it. */
const TO_LAY = String.raw`(?:A +)?(?:NEU(?:F|FS|VE|VES)|NOUVEAUX?|NOUVELLES?|CREE?E?S?|CREER|CREATIONS?|POSER|PROJETE?E?S?|FUTURE?S?|REMPLAC\w+|RENOUVEL\w+`
  + String.raw`|PREVUE?S?|REALISER|CONSTRUIRE|INSTALLER)`;
/** With the ways offices cut these words that can mean nothing else (« EXI », « EXST », « DEMOL »), and new work denied (« non remplacé »). */
const STATUS = String.raw`(?:A +)?(?:DEPOSER|CONSERVER|MAINTENIR|SUPPRIMER|ABANDONNER|DEMOLIR)|EXI(?:S|ST(?:ANTE?S?|ING)?)?|EXST|DEPOSEE?S?|CONSERV(?:EE?S?|ATION)?|MAINTENUE?S?`
  + String.raw`|SUPPR(?:IMEE?S?|ESSIONS?)?|ABAND\w*|DESAFFECTE\w*|DEMO(?:L\w*)?|HORS[ -]+(?:LOT|SERVICE|PROJET|MARCHE|PERIMETRE)|NON +${TO_LAY}`;
/**
 * The codes offices shorten them to that mean something else as often: « DEP » is « départ » or « descente d'eaux pluviales »,
 * « EX » an extraction or an execution, « CONS » a consumption, « DEM » a « départ » too, « HL » a height, « HS » the height of a
 * trap. On the name of a pipe's layer or legend row they are asked about, never decided (pipeStatus).
 */
const SHORT_STATUS = "EX|CONS|DEP|DEM|HL|HS";
const words = (source: string, flags = "") => new RegExp(String.raw`(?<![A-Z0-9])(?:${source})(?![A-Z0-9])\.?`, flags);

const SAYS_STATUS = words(STATUS), EACH_STATUS = words(STATUS, "g"), SAYS_SHORT = words(SHORT_STATUS), EACH_SHORT = words(SHORT_STATUS, "g"), SAYS_TO_LAY = words(TO_LAY), EACH_TO_LAY = words(TO_LAY, "g");
/** What a new pipe does with one that is there: « raccordement au réseau existant ». The same word may name an existing pipe (« branchement EU existant »). */
const CONNECTS = words(String.raw`(?:RACCORD\w*|(?:RE)?PIQU\w+|BRANCH\w*|CONNE[CX]\w*|JONCTIONS?|LIAISONS?)(?: \w+)* (?:SUR|VERS|AUX?|A)`);
/** What a pipe leads to, up to the words read last. */
const LEADS_TO = /(?<![A-Z0-9])(?:SUR|VERS) ((?:\w+ )*)$/;
/** Numbers, sizes and link words: « lot 2 », « DN 100 ». */
export const SAYS_NOTHING = /^(?:(?:DN|D)?\d+|DN|LOT|LA|LE|ET)$/;

/** Whether a text holds a word of status, or of work to do, whatever it speaks of. */
export const saysStatus = (text: string) => SAYS_STATUS.test(text);
export const saysToLay = (text: string) => SAYS_TO_LAY.test(text);
export const withoutStatus = (text: string) => text.replace(EACH_STATUS, "");
/** Without the codes that may mean something else either. */
export const withoutAnyStatus = (text: string) => withoutStatus(text).replace(EACH_SHORT, "");
export const withoutToLay = (text: string) => text.replace(EACH_TO_LAY, "");
/** Whether a text holds a status, even by a code that may mean something else, or the start of one that the next text ends (« hors », then « lot »). */
export const mayStartStatus = (text: string) => saysStatus(text) || SAYS_SHORT.test(text) || /(?<![A-Z0-9])HORS\.?$/.test(text);

/**
 * What the words of a layer's name or of a legend row say of its network, one blank between two words: « out », nobody has to
 * lay it; null, nothing, or a pipe to lay, for a word of new work, or of a connection to what is there, is said of it;
 * « unclear », anything else. A word this reading does not know may speak of works (« déviation EU existant », « EF dépose puis
 * repose ») or of a place around a new pipe (« EU bâtiment existant »), wherever it stands; and so may a status told by a short
 * code alone (SHORT_STATUS: « EU DEP »). `ofPipe`: whether a word can only speak of a pipe.
 */
export function pipeStatus(text: string, ofPipe: (word: string) => boolean): "out" | "unclear" | null {
  const sure = saysStatus(text);
  if ((!sure && !SAYS_SHORT.test(text)) || saysToLay(withoutStatus(text))) return null;
  const known = (part: string) => part.split(" ").every((word) => word === "" || SAYS_NOTHING.test(word) || ofPipe(word));
  const joined = [...text.matchAll(sure ? EACH_STATUS : EACH_SHORT)].every(({ index }) => {
    const before = text.slice(0, index), towards = LEADS_TO.exec(before)?.[1];
    return CONNECTS.test(before) || (towards !== undefined && known(towards));
  });
  return joined ? null : sure && known(withoutStatus(text)) ? "out" : "unclear";
}
