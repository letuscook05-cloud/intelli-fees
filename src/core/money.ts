/** FCFA has no minor unit: every amount in the system is an integer. */

export function formatFCFA(n: number): string {
  const sign = n < 0 ? '-' : '';
  const digits = String(Math.abs(Math.round(n)));
  // Manual grouping: avoids locale differences between devices (e.g. "25 000" vs "25,000").
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')} FCFA`;
}

/** Parses user input like "25,000", "25 000" or "25000". Returns null if not a positive integer. */
export function parseAmount(input: string): number | null {
  const cleaned = input.replace(/[,\s]/g, '');
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}
