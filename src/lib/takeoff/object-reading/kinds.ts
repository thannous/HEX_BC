import type { OrganCode } from "@/lib/takeoff/bench/keys";

/**
 * The kinds of objects a book starts from: a name, the rule the person who measures confirms, and the organs whose items
 * may receive the count. Trade words only, nothing of how one office draws. The rules are those the trials were run with,
 * but for the valves: there, « vanne » also took the small stop valves, a kind of their own here. A result on `vanne`
 * alone does not compare with the published figures.
 */
export type ObjectKind = {
  key: string;
  label: string;
  counts: string;
  excludes: string;
  /** Codes of an item's reading (`readItemKey`) this kind may feed; empty when the person must choose the item. */
  organs: readonly OrganCode[];
  /** Read unless the person turns it off. */
  enabled: boolean;
};

/** Words in the singular: a poste is often named « Lavabos », « Siphons de sol ». */
export const inSingular = (text: string) => text.replace(/(\p{L}{3,})[sx](?!\p{L})/giu, "$1");

export const OBJECT_KIND_KEY = /^[a-z][a-z0-9-]{1,39}$/;

export const OBJECT_KINDS: readonly ObjectKind[] = [
  { key: "wc", label: "WC", organs: ["wc"], enabled: true,
    counts: "cuvette de WC, sur pied ou suspendue, avec ou sans bâti-support", excludes: "l'urinoir, le bâti seul sans cuvette" },
  { key: "lavabo", label: "Lavabo", organs: ["lavabo", "lave-mains"], enabled: true,
    counts: "lavabo, lave-mains, vasque individuelle : un par cuve", excludes: "l'auge ou le plan vasque collectif d'un seul tenant" },
  { key: "urinoir", label: "Urinoir", organs: ["urinoir"], enabled: true,
    counts: "un par urinoir, même en rangée", excludes: "la cloison entre deux urinoirs" },
  { key: "douche", label: "Douche", organs: ["douche"], enabled: true,
    counts: "le receveur ou l'emplacement de douche : un par douche",
    excludes: "la baignoire, la bonde de la douche (elle n'est pas un siphon de sol)" },
  { key: "evier", label: "Évier", organs: ["evier", "vidoir"], enabled: true,
    counts: "évier, vidoir, évier de kitchenette : un par meuble, même à deux bacs", excludes: "la paillasse sans cuve" },
  { key: "siphon-de-sol", label: "Siphon de sol", organs: ["siphon-sol"], enabled: true,
    counts: "siphon de sol, grille ou avaloir ponctuel, souvent avec « SS » écrit à côté : vise la grille, pas le texte",
    excludes: "le caniveau en longueur, l'arrivée d'une évacuation sans grille, la bouche d'air" },
  { key: "chauffe-eau", label: "Chauffe-eau", organs: ["chauffe-eau", "ballon"], enabled: true,
    counts: "chauffe-eau ou ballon électrique individuel, souvent noté CE, CEE, BECS ou Ballon ECS : un par appareil dessiné",
    excludes: "le texte seul, sans appareil dessiné" },
  { key: "radiateur", label: "Radiateur", organs: ["radiateur"], enabled: true,
    counts: "radiateur à eau ou électrique : un par corps de chauffe", excludes: "le panneau rayonnant, le ventilo-convecteur, le collecteur" },
  { key: "prise-incendie", label: "Prise ou robinet d'incendie", organs: [], enabled: true,
    counts: "prise ou raccord de colonne sèche, robinet d'incendie armé : un par raccord dessiné",
    excludes: "l'extincteur, le déclencheur manuel" },
  { key: "robinet-de-puisage", label: "Robinet de puisage", organs: ["robinet-puisage"], enabled: true,
    counts: "robinet de puisage, souvent noté RP ou « Robinet de puisage »",
    excludes: "la robinetterie d'un lavabo ou d'un évier, le robinet de vidange d'un appareil" },
  { key: "vanne", label: "Vanne", organs: ["vanne"], enabled: true,
    counts: "vanne d'arrêt ou d'isolement, manette, levier ou nœud papillon dessiné : une par vanne",
    excludes: "le clapet anti-retour, le filtre, le robinet de manomètre, la vanne motorisée, le flexible" },
  // Most of the gain on one building, false valves on another: a kind of its own, off until the person asks for it, and
  // never linked in advance to the item of the valves.
  { key: "petit-robinet-arret", label: "Petit robinet d'arrêt", organs: [], enabled: false,
    counts: "petit robinet d'arrêt, avec ou sans clapet incorporé, simple renflement sur le tube qui alimente un appareil : un par robinet",
    excludes: "la vanne à manette ou à levier, le clapet anti-retour seul, le flexible" },
];
