// What the text operators of a pdf.js operator list show in each font: read by the browser (glyph-index-reader.ts) and by
// the server's extraction process (extraction-child/texts.mjs), which Node runs as it is.

/**
 * For each font, for each code under 256, the character of the font file pdfjs draws (-1 when one code draws two), and
 * whether every glyph came with its own code as its character. The font is followed through Tf, an ExtGState's Font and
 * the saved states (q/Q, forms, groups).
 *
 * @param {ArrayLike<number>} fnArray
 * @param {ArrayLike<unknown>} argsArray
 * @param {Record<"save" | "restore" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "beginGroup" | "endGroup" | "setFont" | "setGState" | "showText", number>} OPS
 * @param {Map<string, Map<number, number>>} [times] filled with how many times each font shows each code
 * @returns {Map<string, { draws: Record<string, number>, codeAsText: boolean }>}
 */
export function readFontShows(fnArray, argsArray, OPS, times) {
  const shows = new Map(), stack = [];
  let font = null;
  for (let index = 0; index < fnArray.length; index += 1) {
    const args = argsArray[index], first = Array.isArray(args) ? args[0] : undefined;
    switch (fnArray[index]) {
      case OPS.save: case OPS.paintFormXObjectBegin: case OPS.beginGroup: stack.push(font); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: case OPS.endGroup: if (stack.length) font = stack.pop(); break;
      case OPS.setFont: font = typeof first === "string" ? first : null; break;
      case OPS.setGState:
        if (!Array.isArray(first)) break;
        for (const entry of first) {
          if (!Array.isArray(entry)) continue;
          const [key, value] = entry;
          if (key === "Font" && Array.isArray(value)) font = typeof value[0] === "string" ? value[0] : null;
        }
        break;
      case OPS.showText: {
        if (!font || !Array.isArray(first)) break;
        let seen = shows.get(font), counts = times?.get(font);
        if (!seen) shows.set(font, seen = { draws: {}, codeAsText: true });
        if (times && !counts) times.set(font, counts = new Map());
        for (const glyph of first) {
          if (!glyph || typeof glyph !== "object") continue;
          const { originalCharCode: code, unicode, fontChar } = glyph;
          if (typeof code !== "number" || unicode !== String.fromCharCode(code)) {
            seen.codeAsText = false;
            continue;
          }
          counts?.set(code, (counts.get(code) ?? 0) + 1);
          if (code >= 256) continue;
          const drawn = typeof fontChar === "string" ? fontChar.codePointAt(0) ?? -1 : -1;
          seen.draws[code] = seen.draws[code] === undefined || seen.draws[code] === drawn ? drawn : -1;
        }
        break;
      }
    }
  }
  return shows;
}

/**
 * Whether the operator list shows at least what the page's texts hold in a font whose characters are its codes. pdfjs
 * gives without a word the start of the list of a page it stopped reading (issue #1675): what follows could draw a code
 * otherwise, so such a font is not decided on.
 *
 * @param {Map<number, number> | undefined} counts the `times` of the font
 * @param {readonly string[]} texts the texts of the page in that font
 */
export function showsEveryText(counts, texts) {
  const held = new Map();
  for (const text of texts) for (let at = 0; at < text.length; at += 1) held.set(text.charCodeAt(at), (held.get(text.charCodeAt(at)) ?? 0) + 1);
  // pdfjs adds spaces of its own between words.
  return [...held].every(([code, count]) => code === 32 || (counts?.get(code) ?? 0) >= count);
}
