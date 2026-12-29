export const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const chapters = {
  identity: "Identité et présentation",
  clients: "Communications clients",
  suppliers: "Consultations fournisseurs",
  orders: "Bons de commande",
  drafts: "Brouillons par affaire",
} as const;
export type Chapter = keyof typeof chapters;
export const chapterOrder = Object.keys(chapters) as Chapter[];

export type Block = { label: string; text: string } | { rows: string[][]; header?: boolean };
export type Entry = {
  chapter: Chapter;
  title: string;
  detail: string;
  blocks: Block[];
  logo?: { src: string; width: number; height: number };
};
export type Sheet = Entry & { id: string };
export type Contents = { sheets: Sheet[]; notice?: string };

export function contentsOf(sheets: Sheet[]) {
  return chapterOrder.map(chapter => ({
    chapter, title: chapters[chapter], items: sheets.filter(s => s.chapter === chapter),
  })).filter(group => group.items.length);
}
