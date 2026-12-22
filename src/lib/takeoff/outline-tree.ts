import { foldText } from "@/lib/text/fold";
import type { OutlineSection } from "./estimate-outline";

// Read by the browser too: keep this module free of the hashing that estimate-outline.ts needs.

export const normalizedTitle = (title: string) => foldText(title.trim().replace(/\s+/gu, " "));

/** Every chapter of the structure, each before its own sub-chapters. */
export const sectionNodes = (nodes: OutlineSection[]): OutlineSection[] => nodes.flatMap(node => [node, ...sectionNodes(node.children)]);
