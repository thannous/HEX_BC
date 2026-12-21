import type { EstimateOutline, OutlineSection } from "./estimate-outline";

export function reviewDecisions(outline: EstimateOutline, job: string) {
  function branches(nodes: OutlineSection[]): OutlineSection[] {
    return nodes.flatMap(node => [node, ...branches(node.children)]);
  }
  const seen = new Set<string>();
  return branches(outline.sections).flatMap(node => (node.dialogue?.questions ?? []).flatMap(q => {
    const reply = q.answer;
    if (q.job !== job || !reply) return [];
    const line = node.lines.find(l => l.key === reply.lineKey);
    if (!reply.reviewed && (!line?.provisional || reply.conflict || seen.has(line.key))) return [];
    if (line) seen.add(line.key);
    return [{ key: q.key, section: node.key, title: line?.title ?? q.work, source: q.source,
      page: q.page, work: q.work, text: reply.text, reviewed: reply.reviewed }];
  }));
}

export type ReviewDecision = ReturnType<typeof reviewDecisions>[number];

// Only replace the decision prompt for the same document, page and unique equipment tag.
export function remainingWarnings(messages: string[], decisions: ReviewDecision[]) {
  return messages.filter(message => {
    const [label] = message.split(" : ");
    const tags = label.split(" — À préciser · ").at(-1)?.toUpperCase().match(/\b[A-Z]{1,6}-[A-Z]?\d{1,5}[A-Z]?\b/gu);
    return !decisions.some(q => q.source && q.page && label.startsWith(q.source + " · page " + q.page + " — À préciser · ")
      && tags?.length === 1 && q.work.toUpperCase().match(/\b[A-Z]{1,6}-[A-Z]?\d{1,5}[A-Z]?\b/gu)?.join() === tags[0]);
  });
}
