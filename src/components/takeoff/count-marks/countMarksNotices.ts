import { COUNT_MARKS_EDIT_LIMIT } from "@/lib/takeoff/count-marks-contracts";

/** What the count tells a member when a gesture cannot be taken as it is. */
export const IN_FLIGHT_NOTICE = "Ce geste est en cours d’enregistrement : modifiez-le une fois enregistré.";
export const SESSION_FULL_NOTICE = `Un enregistrement porte au plus ${COUNT_MARKS_EDIT_LIMIT} gestes : enregistrez-les, puis continuez.`;
export const PAGE_NOT_SHOWN_NOTICE = "Une page se vérifie sur son plan affiché : ouvrez-la avant de la déclarer vérifiée.";
export const PAGE_NOT_DRAWN_NOTICE = "Le plan de cette page n’est pas encore dessiné : déclarez-la vérifiée une fois affichée.";
export const NOTHING_IN_FRAME_NOTICE = "Aucune partie de la page n’est dans le cadre : ramenez-la pour y pointer un repère au clavier.";
export const UNSAVED_REATTRIBUTION_NOTICE = "Enregistrez d’abord cet ajout : un repère non enregistré ne s’affecte pas à un autre poste.";
