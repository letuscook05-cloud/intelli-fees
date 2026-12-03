/**
 * After the first online visit, fetch every page once so the service worker stores it.
 * Without this, a page the user never opened while online would fail to load in Airplane Mode.
 */
const PAGES = ['/', '/login', '/principal', '/admin', '/verify'];

export async function warmCache(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.onLine) return;
  try {
    if (sessionStorage.getItem('warm-cache-done')) return;
  } catch {
    /* storage may be blocked; just proceed */
  }
  await Promise.allSettled(PAGES.map((p) => fetch(p, { credentials: 'same-origin' })));
  try {
    sessionStorage.setItem('warm-cache-done', '1');
  } catch {
    /* ignore */
  }
}
