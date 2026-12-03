/**
 * Wires the environment-agnostic SyncEngine (src/core/sync-engine.ts) to the real
 * Dexie database and the real Supabase backend. Also exports the app-wide singleton.
 */
import { classifyPushError, type PushResult } from '@/core/classify';
import { buildSearchKey, makeDeviceId } from '@/core/ids';
import { DEFAULT_BLOCK_SIZE, makeBlock, needsTopUp, type ReceiptPool } from '@/core/receipt-number';
import { SyncEngine, type SyncPorts } from '@/core/sync-engine';
import type { FeeStructure, Payment, QueueItem, Reversal, School, SchoolClass, Student } from '@/core/types';
import { db, getMeta, setMeta } from './db';
import { pendingCount } from './local';
import { pingServer, supabase } from './supabase';

interface Cursor {
  ts: string;
  id: string;
}
const EPOCH: Cursor = { ts: '1970-01-01T00:00:00.000Z', id: '00000000-0000-0000-0000-000000000000' };
const PAGE = 1000;
/**
 * Pull cursors look back this far on every pull. Two transactions can commit out of timestamp
 * order, so a row stamped slightly in the past can appear after our cursor moved on. Re-reading
 * the last couple of minutes is cheap because every local upsert is idempotent.
 */
const LOOKBACK_MS = 120_000;

function remoteErr(e: { code?: string; message?: string; status?: number }): PushResult {
  return classifyPushError({ code: e.code, message: e.message, status: e.status });
}

/** Insert one queued record. Server ignores duplicates of the same offline_id (idempotent). */
async function pushItem(item: QueueItem): Promise<PushResult> {
  const sb = supabase();
  if (item.entity === 'payment') {
    const p = await db.payments.get(item.key);
    if (!p) return { kind: 'ok' }; // record vanished (should never happen); nothing to send
    const { sync_status: _s, id: _i, ...row } = p;
    void _s; void _i;
    const { error, status } = await sb
      .from('payments')
      .upsert(row, { onConflict: 'school_id,offline_id', ignoreDuplicates: true });
    return error ? remoteErr({ code: error.code, message: error.message, status }) : { kind: 'ok' };
  }
  const r = await db.reversals.get(item.key);
  if (!r) return { kind: 'ok' };
  const { sync_status: _s, id: _i, status: _st, decided_by: _d, decided_at: _da, updated_at: _u, ...row } = r;
  void _s; void _i; void _st; void _d; void _da; void _u; // server decides status; device only requests
  const { error, status } = await sb
    .from('reversals')
    .upsert(row, { onConflict: 'school_id,offline_id', ignoreDuplicates: true });
  return error ? remoteErr({ code: error.code, message: error.message, status }) : { kind: 'ok' };
}

/** Keyset-paginated incremental pull of one table, applying each page locally. */
async function pullTable<T extends object>(
  table: string,
  cursorCol: string,
  apply: (rows: T[]) => Promise<void>,
): Promise<void> {
  const sb = supabase();
  const metaKey = `cursor:${table}`;
  const stored = (await getMeta<Cursor>(metaKey)) ?? EPOCH;
  // Start a little in the past (see LOOKBACK_MS), then page forward by (cursorCol, id).
  let cur: Cursor = { ts: new Date(Math.max(0, Date.parse(stored.ts) - LOOKBACK_MS)).toISOString(), id: EPOCH.id };
  let high: Cursor = stored;

  for (;;) {
    const { data, error } = await sb
      .from(table)
      .select('*')
      .or(`${cursorCol}.gt."${cur.ts}",and(${cursorCol}.eq."${cur.ts}",id.gt."${cur.id}")`)
      .order(cursorCol, { ascending: true })
      .order('id', { ascending: true })
      .limit(PAGE);
    if (error) throw new Error(`${table}: ${error.message}`);
    const rows = (data ?? []) as unknown as (T & Record<string, string>)[];
    if (rows.length === 0) break;
    await apply(rows);
    const last = rows[rows.length - 1];
    cur = { ts: last[cursorCol], id: last.id };
    if (cur.ts > high.ts || (cur.ts === high.ts && cur.id > high.id)) high = cur;
    if (rows.length < PAGE) break;
  }
  await setMeta(metaKey, high);
}

/** Pull reference data + everyone's payments/reversals into Dexie. Never overwrites un-synced local rows. */
async function pullAll(): Promise<void> {
  const sb = supabase();
  const profile = await getMeta<{ school_id: string }>('profile');
  if (!profile) return;

  const { data: school, error } = await sb.from('schools').select('id,name,current_year,current_term').single();
  if (error) throw new Error(`school: ${error.message}`);
  await setMeta<School>('school', school as School);

  // Classes / fee structures are small: full refresh keeps deletions in sync too.
  const classes = await sb.from('classes').select('*');
  if (classes.error) throw new Error(`classes: ${classes.error.message}`);
  const fees = await sb.from('fee_structures').select('*');
  if (fees.error) throw new Error(`fee_structures: ${fees.error.message}`);
  await db.transaction('rw', db.classes, db.fee_structures, async () => {
    await db.classes.clear();
    await db.classes.bulkPut(classes.data as SchoolClass[]);
    await db.fee_structures.clear();
    await db.fee_structures.bulkPut(fees.data as FeeStructure[]);
  });

  // Students: newest updated_at wins (server stamps updated_at).
  await pullTable<Student>('students', 'updated_at', async (rows) => {
    await db.students.bulkPut(rows.map((s) => ({ ...s, search_key: buildSearchKey(s.full_name, s.phone_guardian) })));
  });

  // Payments are append-only: insert if missing; if we hold the same offline_id, it is now synced.
  await pullTable<Payment & { synced_at?: string }>('payments', 'synced_at', async (rows) => {
    await db.transaction('rw', db.payments, async () => {
      for (const r of rows) {
        const { synced_at: _s, ...rest } = r;
        void _s;
        const existing = await db.payments.get(r.offline_id);
        if (!existing) await db.payments.put({ ...rest, sync_status: 'synced' });
        else if (existing.sync_status !== 'synced') await db.payments.update(r.offline_id, { id: r.id });
      }
    });
  });

  // Reversals change status (pending -> approved/rejected), so the server's copy wins on status fields.
  await pullTable<Reversal>('reversals', 'updated_at', async (rows) => {
    await db.transaction('rw', db.reversals, async () => {
      for (const r of rows) {
        const existing = await db.reversals.get(r.offline_id);
        if (existing && existing.sync_status === 'pending') continue; // our own un-pushed request
        await db.reversals.put({ ...r, sync_status: 'synced' });
      }
    });
  });

  await topUpReceiptPool();
}

/** While online, keep this device stocked with receipt numbers for the next power cut. */
export async function topUpReceiptPool(): Promise<void> {
  const [pool, deviceId] = await Promise.all([getMeta<ReceiptPool>('receipt_pool'), getMeta<string>('device_id')]);
  const year = new Date().getFullYear();
  if (!deviceId || !needsTopUp(pool ?? [], year)) return;
  const { data, error } = await supabase().rpc('claim_receipt_block', {
    p_device_id: deviceId,
    p_year: year,
    p_size: DEFAULT_BLOCK_SIZE,
  });
  if (error) {
    // Principals/others are not allowed to claim; that is fine. Real errors surface on the next cycle.
    if (error.code === '42501') return;
    throw new Error(`receipt block: ${error.message}`);
  }
  const row = (Array.isArray(data) ? data[0] : data) as { o_start: number; o_end: number; o_year: number } | undefined;
  if (!row) return;
  // Re-read inside a transaction so a payment saved a millisecond ago can't be clobbered.
  await db.transaction('rw', db.meta, async () => {
    const latest = (await getMeta<ReceiptPool>('receipt_pool')) ?? [];
    await setMeta('receipt_pool', [...latest, makeBlock(row.o_year, row.o_start, row.o_end)]);
  });
}

export async function ensureDeviceId(): Promise<string> {
  const existing = await getMeta<string>('device_id');
  if (existing) return existing;
  const id = makeDeviceId();
  await setMeta('device_id', id);
  return id;
}

const ports: SyncPorts = {
  checkOnline: () => pingServer(),
  nextPending: async (afterSeq) =>
    (await db.sync_queue.where('seq').above(afterSeq).filter((q) => q.status === 'pending').first()) ?? null,
  push: pushItem,
  markSynced: async (item) => {
    await db.transaction('rw', db.payments, db.reversals, db.sync_queue, async () => {
      if (item.entity === 'payment') await db.payments.update(item.key, { sync_status: 'synced' });
      else await db.reversals.update(item.key, { sync_status: 'synced' });
      await db.sync_queue.delete(item.seq); // removed ONLY after the server confirmed
    });
  },
  markBlocked: async (item, error) => {
    await db.transaction('rw', db.payments, db.reversals, db.sync_queue, async () => {
      if (item.entity === 'payment') await db.payments.update(item.key, { sync_status: 'blocked' });
      else await db.reversals.update(item.key, { sync_status: 'blocked' });
      await db.sync_queue.update(item.seq, { status: 'blocked', last_error: error });
    });
  },
  markAttempt: async (item, error) => {
    await db.sync_queue.update(item.seq, { attempts: item.attempts + 1, last_error: error });
  },
  counts: pendingCount,
  pull: pullAll,
};

/** App-wide singleton (browser only). */
export const syncEngine = new SyncEngine(ports, 30_000);

/** Put a blocked item back in the queue (admin/support action after fixing the cause). */
export async function retryBlocked(): Promise<void> {
  await db.transaction('rw', db.payments, db.reversals, db.sync_queue, async () => {
    const blocked = await db.sync_queue.where('status').equals('blocked').toArray();
    for (const q of blocked) {
      await db.sync_queue.update(q.seq, { status: 'pending' });
      if (q.entity === 'payment') await db.payments.update(q.key, { sync_status: 'pending' });
      else await db.reversals.update(q.key, { sync_status: 'pending' });
    }
  });
  syncEngine.notifyLocalWrite();
}
