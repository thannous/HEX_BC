/**
 * Clipboard text as a matrix. Spreadsheets end the block with a line break and
 * quote the cells that hold a tab, a line break or a quote.
 */
export function parseClipboardMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let index = 0;
  const source = text.replace(/\r\n?/g, "\n");

  const endCell = () => {
    row.push(cell);
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };

  while (index < source.length) {
    const char = source[index];
    if (char === '"' && cell === "") {
      // Quoted cell: read up to the closing quote, « "" » is a literal quote.
      let end = index + 1;
      let value = "";
      let closed = false;
      while (end < source.length) {
        if (source[end] === '"') {
          if (source[end + 1] === '"') {
            value += '"';
            end += 2;
            continue;
          }
          closed = true;
          break;
        }
        value += source[end];
        end += 1;
      }
      const after = source[end + 1];
      if (closed && (after === undefined || after === "\t" || after === "\n")) {
        cell = value;
        index = end + 1;
        continue;
      }
    }
    if (char === "\t") endCell();
    else if (char === "\n") endRow();
    else cell += char;
    index += 1;
  }
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
