# Intelli-Fees (Stage 1)

Offline-first school fee management for Cameroon. The bursar records payments with **no internet**; when the
connection returns everything syncs automatically; the principal sees the money **live** from any phone.

Stack (as specified): Next.js 14 (App Router) · TypeScript · Tailwind · PWA (next-pwa) · Dexie.js (offline DB) ·
Supabase (Postgres, Auth, Realtime) · jsPDF + QR receipts · Vercel.

## What Stage 1 includes

| Area | Status |
|---|---|
| Bursar/cashier app: instant offline search, balance, record payment (Cash / MoMo / OM / Bank), mandatory reference for non-cash | Built |
| Offline receipt PDF with QR, collision-free receipt numbers (per-device blocks) | Built |
| Sync engine: FIFO queue, idempotent push, retry, pull, conflict rules, 30 s checks | Built + unit-tested |
| Audit trail (DB triggers) and reversal-only corrections with principal approval | Built |
| Roles + Row Level Security: principal, bursar, cashier, admin | Built |
| Admin: academic year/term, classes, fee structures, Excel/CSV import, add student, create staff logins | Built |
| Principal dashboard (minimum): today, term progress, by method, live feed, reversal approvals | Built |
| Receipt verification page (`/verify`, target of the QR code) | Built |
| Defaulters, by-class / by-cashier, cash-up, exports, gap flags | **Stage 2** |
| Parent portal and SMS | **Stage 3** |
| Daily CSV backup to Storage, multi-school admin, billing, French | **Stage 4** |

## Setup (about 20 minutes)

1. **Supabase project** (supabase.com, free tier is fine to pilot).
   - SQL Editor: run `supabase/schema.sql`, then `supabase/seed.sql` (demo school, classes, fees).
   - Authentication -> Users -> *Add user* (your admin email + password). Copy its UUID.
   - Run the commented `insert into profiles ...` line at the bottom of `seed.sql` with that UUID.
   - Project Settings -> API: copy the URL, `anon` key and `service_role` key.
2. **Local run**
   ```bash
   npm install
   cp .env.example .env.local     # fill in the 4 values
   npm run dev                    # http://localhost:3000
   npm test                       # unit tests for sync / receipts / balances
   ```
   The service worker is disabled in `dev`. To test offline behaviour use `npm run build && npm start`.
3. **Deploy**: push to GitHub, import in Vercel, add the same 4 environment variables
   (`NEXT_PUBLIC_APP_URL` = your Vercel URL, it is printed in receipt QR codes).
4. **First use**: sign in as admin -> *Admin* -> set year/term, create classes, add fees, import students,
   create the bursar and principal logins.

## Installing on devices

Open the URL in Chrome (Android/Windows/Mac) or Safari (iPhone) -> *Install app* / *Add to Home Screen*.
**Each device must sign in once while online** (this downloads students and fees and reserves its receipt numbers).
After that it works in Airplane Mode.

## How offline + sync works (the important bits)

- Every write goes to IndexedDB (Dexie) **first** plus a row in a local FIFO `sync_queue`. The UI never waits for the network.
- The engine (`src/core/sync-engine.ts`) checks connectivity every 30 s, on the browser `online` event, and right after each save. If online it pushes the oldest item first, one at a time.
- **Idempotent**: each payment has a unique `offline_id`; the server ignores a repeated insert. If the network dies after the server saved but before the app heard back, the retry is a harmless no-op and the item is then marked synced.
- **Append-only**: payments are only ever inserted. No update/delete is granted to any role (enforced in Postgres). Student edits: newest `updated_at` wins.
- **Never lose data**: a queue item is deleted only after the server confirms. Network/server errors keep it pending. A permanent error (e.g. a duplicate receipt number) is flagged red "Need attention" in the top bar and kept; it does not block other items.
- **Receipt numbers**: a device reserves a block (default 1,000 numbers) from the server while online via the atomic `claim_receipt_block` function, then numbers payments from its block offline. Blocks never overlap, so two devices can never issue the same number. It tops up automatically when below 100 left. **Numbers are therefore unique but the school-wide sequence has gaps** (unused numbers in blocks); the Stage 2 gap report works on block ranges.
- **Pull**: after a clean push, the device downloads classes, fee structures, students, and everyone's payments/reversals (cursor + 2-minute look-back so a late-committed row is never missed). That is why a balance is correct even if another device took a payment.
- **Reversals**: payments are never edited. A bursar/cashier requests a reversal with a reason (works offline); the principal approves online; only an *approved* reversal removes the amount from the balance.
- **Sign-out is blocked** while unsynced records exist (without a session they could not be pushed).

## Decisions I made where the documents differed

- Methods: Cash / MoMo / OM / **Bank** (Build Plan). Reference mandatory for all except Cash, also enforced by a DB check constraint.
- Roles: principal, bursar, **cashier**, admin. Cashiers can record payments; admin can too.
- "Void" (tech doc) and "reversal" (Build Plan) are one mechanism: a reversal row with a reason. The principal's own reversal is approved instantly.
- `school_id` on every table from day one (multi-school is Stage 4, but retrofitting it later is painful).
- `sync_queue` exists only on the device (it has no meaning on the server).
- The bursar app is a single page with in-page screens, so no page has to be downloaded mid-session while offline.
- State uses a tiny subscribe store (`useSyncExternalStore`) + Dexie live queries instead of Zustand (one fewer dependency; allowed by the spec's "Zustand or Context").

## Known limitations (be aware before the pilot)

1. **Not yet run end-to-end.** The pure logic (sync engine, receipt numbers, balances, import) is unit-tested and strictly type-checked. The Next.js/Dexie/Supabase/PDF layers were written without being able to install packages in the build environment, so expect a few small compile fixes on the first `npm run build`. Run the three acceptance tests on real devices before trusting it.
2. A device must be online **once** after sign-in before it can take payments (to get students, fees and receipt numbers).
3. Admin setup, the principal dashboard and reversal approval need internet.
4. Balances are for the **current term** only (no carry-over of previous-term arrears yet).
5. Fee-structure deletions are not supported yet (edit amounts instead); devices refresh fee structures fully on each pull.
6. If one device exhausts its 1,000 receipt numbers while offline, it must reconnect to continue (rare; raise `DEFAULT_BLOCK_SIZE` if needed).
7. App size: the main bundle is small; jsPDF and the QR library load only when a receipt is generated. Check the final size with `next build`.

## Acceptance tests (run on real devices)

1. Airplane Mode on -> record 10 payments -> all save instantly and receipts open -> close and reopen the app -> payments still there.
2. Airplane Mode off -> within ~10 s all 10 are in Supabase (Table Editor -> payments) and the principal dashboard updates live.
3. Phone and laptop both offline, record payments on each -> reconnect both -> no duplicates, no loss, receipt numbers all different.

## Project map

```
src/core/      pure logic, no browser/DB imports (tested):  sync-engine, classify, receipt-number, balance, money, ids, import-students
src/lib/       Dexie db, local operations, Supabase + sync adapters, auth, receipt PDF
src/components TopBar (sync badge, offline banner), BursarApp (search -> student -> pay)
src/app/       /login  /  (bursar)  /principal  /admin  /verify  /api/admin/users
supabase/      schema.sql (tables, RLS, triggers, RPCs)  seed.sql
tests/         node:test via tsx
```
