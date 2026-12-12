/** « A » for column 0, « Z » for 25, « AA » for 26. */
export function workbookColumnLetter(column: number): string {
  let letters = "";
  for (let value = column + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    letters = String.fromCharCode(65 + (value - 1) % 26) + letters;
  }
  return letters;
}
