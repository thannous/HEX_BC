/** Ponctuation de lecture uniquement. Ne pas modifier les données ni les unités techniques (N·m). */
export function clientText(value: string): string {
  return value.replace(/[‘’ʼ]/gu, "'").replace(/[–—]/gu, "-").replace(/[^\S\r\n]+·[^\S\r\n]+/gu, ", ");
}
