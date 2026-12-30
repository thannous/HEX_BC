/** A doubt whose line was opened from the check: its key, that line, the places of its strokes on the sheet, and its sentence. */
export type OpenedDoubt = { key: string; line: string; at: readonly number[]; said: string };
