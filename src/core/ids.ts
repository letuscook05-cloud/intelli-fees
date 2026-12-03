/** Offline-safe identifiers and search helpers. No external dependencies. */

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 'OFF-<timestamp>-<random>' (per the product spec). Unique per record; used as the sync idempotency key. */
export function makeOfflineId(now: number = Date.now()): string {
  return `OFF-${now}-${randomHex(5)}`;
}

export function makeDeviceId(): string {
  return `DEV-${randomHex(8)}`;
}

/** Lowercase, strip accents (names like "Élise"), collapse spaces. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Key searched locally: normalised name + digits of the guardian phone. */
export function buildSearchKey(fullName: string, phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  return `${normalizeText(fullName)} ${digits}`.trim();
}

/** Every whitespace-separated token must appear somewhere in the key. */
export function matchesQuery(searchKey: string, query: string): boolean {
  const tokens = normalizeText(query.replace(/[+\-()]/g, '')).split(' ').filter(Boolean);
  return tokens.every((t) => searchKey.includes(t));
}
