/** One CSV cell. A leading = + - @ would run as a formula in a spreadsheet, so it is quoted away. */
export function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const csvLine = (cells: unknown[]): string => `${cells.map(csvCell).join(",")}\n`;
