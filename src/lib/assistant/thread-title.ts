/** A conversation is named after its first question, cut at a word: the saved title and the header use the same rule. */
export function assistantThreadTitle(question: string) {
  const line = question.replace(/\s+/g, " ").trim();
  if (line.length <= 80) return line;
  const cut = line.slice(0, 80);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : 80)}…`;
}
