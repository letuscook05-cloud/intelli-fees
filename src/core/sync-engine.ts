/**
 * SYNC ENGINE  (environment-agnostic: all I/O goes through `SyncPorts`, so it is unit-tested
 * with in-memory fakes and wired to Dexie + Supabase in src/lib/sync-adapters.ts).
 *
 * THE RULES (from the product spec)
 * 1. Write local first. Nothing in this file is on the "record payment" path; saving a
 *    payment only writes Dexie + a queue row. The engine runs separately, in the background.
 * 2. FIFO. The queue is ordered by an autoincrement `seq`, oldest first, one item at a time.
 *    (A reversal is queued after its payment, so the payment always reaches the server first.)
 * 3. Append-only. We only ever INSERT payments/reversals on the server; we never update or
 *    overwrite a payment. That removes almost every possible sync conflict.
 * 4. Idempotent. Each record carries a unique `offline_id`; the server ignores a second insert
 *    of the same id. So "network died after the server saved it but before we heard back"
 *    is harmless: the retry is a no-op and we then mark it synced.
 * 5. Never lose data. A failed push never deletes anything. Items are removed from the queue
 *    ONLY after the server confirms. See classify.ts for what each failure means.
 * 6. Check connectivity every 30s, on the browser 'online' event, and right after local writes.
 * 7. Pull after push: refresh students / fee structures / classes (and everyone's payments,
 *    so balances are correct across devices) into the local database.
 */
import type { PushResult } from './classify';
import type { QueueItem } from './types';

export interface SyncPorts {
  /** navigator.onLine AND a real round-trip to the server. */
  checkOnline(): Promise<boolean>;
  /** Oldest queue item with status 'pending' and seq > afterSeq. */
  nextPending(afterSeq: number): Promise<QueueItem | null>;
  /** Send one record to the server. Must NOT throw for expected failures; return a PushResult. */
  push(item: QueueItem): Promise<PushResult>;
  /** Server confirmed: mark the record 'synced' and remove it from the queue (atomically). */
  markSynced(item: QueueItem): Promise<void>;
  /** Permanent failure: keep the record, flag it for a human, take it out of the active queue. */
  markBlocked(item: QueueItem, error: string): Promise<void>;
  /** Transient failure: keep it pending, remember the error + attempt count. */
  markAttempt(item: QueueItem, error: string): Promise<void>;
  counts(): Promise<{ pending: number; blocked: number }>;
  /** Download fresh reference data and other devices' payments. */
  pull(): Promise<void>;
}

export interface SyncState {
  online: boolean;
  syncing: boolean;
  pending: number;
  blocked: number;
  lastSyncAt: string | null;
  lastError: string | null;
  /** True when the server rejected our session; user must sign in again (data is safe). */
  needsLogin: boolean;
}

export interface SyncReport {
  pushed: number;
  deferred: number;
  blocked: number;
  stoppedEarly: boolean;
}

type Listener = (s: SyncState) => void;

export class SyncEngine {
  private state: SyncState = {
    online: false,
    syncing: false,
    pending: 0,
    blocked: 0,
    lastSyncAt: null,
    lastError: null,
    needsLogin: false,
  };
  private running = false;
  private rerun = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<Listener>();
  private readonly onNet = () => void this.runOnce();

  constructor(
    private readonly ports: SyncPorts,
    private readonly pingEveryMs = 30_000,
  ) {}

  getState(): SyncState {
    return this.state;
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private patch(p: Partial<SyncState>) {
    this.state = { ...this.state, ...p };
    this.listeners.forEach((l) => l(this.state));
  }

  private async refreshCounts() {
    try {
      const c = await this.ports.counts();
      this.patch({ pending: c.pending, blocked: c.blocked });
    } catch {
      /* counts are cosmetic; never let them break syncing */
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.runOnce(), this.pingEveryMs);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onNet);
      window.addEventListener('offline', this.onNet);
    }
    void this.runOnce();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onNet);
      window.removeEventListener('offline', this.onNet);
    }
  }

  /** Call right after a local write so a connected device syncs immediately instead of waiting 30s. */
  notifyLocalWrite() {
    void this.runOnce();
  }

  /** One full cycle: check connection -> push queue (FIFO) -> pull. Safe to call any time, any number of times. */
  async runOnce(): Promise<SyncReport> {
    const report: SyncReport = { pushed: 0, deferred: 0, blocked: 0, stoppedEarly: false };
    if (this.running) {
      this.rerun = true; // something changed mid-run; go again when this run finishes
      return report;
    }
    this.running = true;
    this.patch({ syncing: true });
    try {
      let online = false;
      try {
        online = await this.ports.checkOnline();
      } catch {
        online = false;
      }
      this.patch({ online });
      if (!online) return report;

      await this.drain(report);
      if (!report.stoppedEarly) {
        try {
          await this.ports.pull();
          this.patch({ lastSyncAt: new Date().toISOString(), lastError: null });
        } catch (e) {
          this.patch({ lastError: errMsg(e) });
        }
      }
      return report;
    } finally {
      this.running = false;
      this.patch({ syncing: false });
      await this.refreshCounts();
      if (this.rerun) {
        this.rerun = false;
        void this.runOnce();
      }
    }
  }

  private async drain(report: SyncReport) {
    let afterSeq = 0;
    for (;;) {
      const item = await this.ports.nextPending(afterSeq);
      if (!item) return;
      afterSeq = item.seq; // never re-pick an item within one run (prevents infinite loops)

      let result: PushResult;
      try {
        result = await this.ports.push(item);
      } catch (e) {
        result = { kind: 'retry', error: errMsg(e) }; // unexpected throw == treat as transient
      }

      switch (result.kind) {
        case 'ok':
          await this.ports.markSynced(item);
          report.pushed++;
          this.patch({ needsLogin: false, lastError: null });
          break;
        case 'defer':
          await this.ports.markAttempt(item, result.error);
          report.deferred++;
          break; // keep going: later items may be independent of this one
        case 'blocked':
          await this.ports.markBlocked(item, result.error);
          report.blocked++;
          this.patch({ lastError: result.error });
          break; // flagged for a human; does not stall the queue
        case 'auth':
          await this.ports.markAttempt(item, result.error);
          report.stoppedEarly = true;
          this.patch({ needsLogin: true, lastError: result.error });
          return;
        case 'retry':
          await this.ports.markAttempt(item, result.error);
          report.stoppedEarly = true; // connection is bad: stop, try again next cycle
          this.patch({ online: false, lastError: result.error });
          return;
      }
      await this.refreshCounts();
    }
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
