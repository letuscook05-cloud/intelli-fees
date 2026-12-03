/**
 * Dexie (IndexedDB) = the LOCAL SOURCE OF TRUTH on each device.
 * The UI reads from here only, so it responds instantly and works with no internet.
 */
import Dexie, { type Table } from 'dexie';
import type { FeeStructure, Payment, QueueItem, Reversal, SchoolClass, Student } from '@/core/types';

export interface MetaRow {
  key: string;
  value: unknown;
}

class FeesDB extends Dexie {
  students!: Table<Student, string>;
  classes!: Table<SchoolClass, string>;
  fee_structures!: Table<FeeStructure, string>;
  payments!: Table<Payment, string>; // key: offline_id
  reversals!: Table<Reversal, string>; // key: offline_id
  sync_queue!: Table<QueueItem, number, Omit<QueueItem, 'seq'>>; // ++seq => FIFO
  meta!: Table<MetaRow, string>;

  constructor() {
    super('intelli-fees');
    this.version(1).stores({
      students: 'id, class_id, status, search_key',
      classes: 'id',
      fee_structures: 'id, class_id',
      payments: 'offline_id, student_id, sync_status, created_at, receipt_no',
      reversals: 'offline_id, payment_offline_id, sync_status',
      sync_queue: '++seq, status, key',
      meta: 'key',
    });
  }
}

export const db = new FeesDB();

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}
export async function setMeta<T>(key: string, value: T): Promise<void> {
  await db.meta.put({ key, value });
}

/** Wipes ALL local data. Only used when a different user signs in on a device with nothing pending. */
export async function wipeLocal(): Promise<void> {
  await db.transaction('rw', db.tables, async () => {
    await Promise.all(db.tables.map((t) => t.clear()));
  });
}
