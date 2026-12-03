/**
 * Offline-safe receipt numbers.
 *
 * A device can't ask the server "what's the next number?" when it is offline, and two
 * devices that invent numbers independently WILL collide. So numbers are reserved in
 * BLOCKS: while online, a device claims a range (e.g. 1-1000) from the server through an
 * atomic RPC (claim_receipt_block). The server never hands the same range to two devices,
 * so any number taken from a block is globally unique with zero coordination afterwards.
 *
 * Consequence (by design): numbers are unique and increasing PER DEVICE, but the school-wide
 * sequence has gaps where blocks are unused. Stage 2's gap report works on block ranges.
 */

export interface ReceiptBlock {
  year: number;
  start: number;
  end: number; // inclusive
  next: number; // next unused number; > end means exhausted
}

export type ReceiptPool = ReceiptBlock[];

export const DEFAULT_BLOCK_SIZE = 1000;
export const LOW_WATERMARK = 100;

export function formatReceiptNo(year: number, n: number): string {
  return `RCPT-${year}-${String(n).padStart(4, '0')}`;
}

export function blockRemaining(b: ReceiptBlock): number {
  return Math.max(0, b.end - b.next + 1);
}

export function poolRemaining(pool: ReceiptPool): number {
  return pool.reduce((sum, b) => sum + blockRemaining(b), 0);
}

export function makeBlock(year: number, start: number, end: number): ReceiptBlock {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    throw new Error(`Invalid receipt block ${start}-${end}`);
  }
  return { year, start, end, next: start };
}

/**
 * Takes the next number. Prefers the newest year that still has numbers (so receipts roll
 * into the new year as soon as a block for it has been claimed). Pure: returns a NEW pool;
 * the caller must persist it in the SAME transaction as the payment it numbers.
 * Returns null when every block is exhausted.
 */
export function takeFromPool(pool: ReceiptPool): { receiptNo: string; pool: ReceiptPool } | null {
  let idx = -1;
  for (let i = 0; i < pool.length; i++) {
    if (blockRemaining(pool[i]) === 0) continue;
    if (idx === -1 || pool[i].year > pool[idx].year) idx = i;
  }
  if (idx === -1) return null;
  const b = pool[idx];
  const receiptNo = formatReceiptNo(b.year, b.next);
  const next = pool.map((x, i) => (i === idx ? { ...x, next: x.next + 1 } : x));
  // Drop fully used blocks so the pool stays tiny.
  return { receiptNo, pool: next.filter((x) => blockRemaining(x) > 0) };
}

/** Should the device try to claim another block (when online)? */
export function needsTopUp(pool: ReceiptPool, currentYear: number, low = LOW_WATERMARK): boolean {
  const hasCurrentYear = pool.some((b) => b.year === currentYear && blockRemaining(b) > 0);
  return !hasCurrentYear || poolRemaining(pool) < low;
}
