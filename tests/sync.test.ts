// Run with: npm test   (node:test via tsx). Covers the three acceptance tests at the logic level.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncEngine, type SyncPorts } from '../src/core/sync-engine';
import { classifyPushError, type PushResult } from '../src/core/classify';
import { makeBlock, takeFromPool, type ReceiptPool } from '../src/core/receipt-number';
import { makeOfflineId } from '../src/core/ids';
import type { QueueItem } from '../src/core/types';

interface Rec { offline_id: string; receipt_no: string; amount: number; status: 'pending' | 'synced' | 'blocked' }

/** In-memory stand-in for Supabase: unique(offline_id), unique(receipt_no), claimable receipt blocks. */
class FakeServer {
  online = true;
  dropAckAfterSave = false; // simulate: server saved the row but the network died before we heard back
  rows = new Map<string, Rec>();
  lastNo = 0;
  claim(size: number) {
    const start = this.lastNo + 1;
    this.lastNo += size;
    return makeBlock(2026, start, this.lastNo);
  }
}

class FakeDevice {
  pool: ReceiptPool = [];
  recs: Rec[] = [];
  queue: QueueItem[] = [];
  private seq = 0;
  pulls = 0;
  ports: SyncPorts;
  engine: SyncEngine;
  constructor(public server: FakeServer, blockSize = 1000) {
    this.pool = [server.claim(blockSize)];
    this.ports = {
      checkOnline: async () => server.online,
      nextPending: async (after) => this.queue.find((q) => q.status === 'pending' && q.seq > after) ?? null,
      push: async (item): Promise<PushResult> => {
        if (!server.online) return classifyPushError({ message: 'Failed to fetch' });
        const rec = this.recs.find((r) => r.offline_id === item.key)!;
        const dupReceipt = [...server.rows.values()].find((r) => r.receipt_no === rec.receipt_no && r.offline_id !== rec.offline_id);
        if (dupReceipt) return classifyPushError({ code: '23505', message: 'duplicate receipt_no' });
        if (!server.rows.has(rec.offline_id)) server.rows.set(rec.offline_id, { ...rec, status: 'synced' }); // ON CONFLICT DO NOTHING
        if (server.dropAckAfterSave) return classifyPushError({ message: 'network error' });
        return { kind: 'ok' };
      },
      markSynced: async (item) => {
        this.recs.find((r) => r.offline_id === item.key)!.status = 'synced';
        this.queue = this.queue.filter((q) => q.seq !== item.seq);
      },
      markBlocked: async (item, err) => {
        this.recs.find((r) => r.offline_id === item.key)!.status = 'blocked';
        const q = this.queue.find((x) => x.seq === item.seq)!;
        q.status = 'blocked';
        q.last_error = err;
      },
      markAttempt: async (item, err) => {
        const q = this.queue.find((x) => x.seq === item.seq)!;
        q.attempts++;
        q.last_error = err;
      },
      counts: async () => ({
        pending: this.queue.filter((q) => q.status === 'pending').length,
        blocked: this.queue.filter((q) => q.status === 'blocked').length,
      }),
      pull: async () => { this.pulls++; },
    };
    this.engine = new SyncEngine(this.ports, 30_000);
  }
  /** What recordPayment() does locally: number it, save it, queue it. Never touches the network. */
  record(amount: number): Rec {
    const taken = takeFromPool(this.pool);
    if (!taken) throw new Error('receipt pool exhausted');
    this.pool = taken.pool;
    const rec: Rec = { offline_id: makeOfflineId(), receipt_no: taken.receiptNo, amount, status: 'pending' };
    this.recs.push(rec);
    this.queue.push({ seq: ++this.seq, entity: 'payment', key: rec.offline_id, status: 'pending', attempts: 0, created_at: new Date().toISOString() });
    return rec;
  }
}

test('Test 1+2: 10 payments offline are all kept, then all reach the server once online', async () => {
  const server = new FakeServer();
  const phone = new FakeDevice(server);
  server.online = false;
  for (let i = 0; i < 10; i++) phone.record(1000 * (i + 1));
  await phone.engine.runOnce();
  assert.equal(phone.engine.getState().online, false);
  assert.equal(phone.engine.getState().pending, 10);
  assert.equal(server.rows.size, 0);

  server.online = true;
  const report = await phone.engine.runOnce();
  assert.equal(report.pushed, 10);
  assert.equal(server.rows.size, 10);
  assert.equal(phone.engine.getState().pending, 0);
  assert.equal(phone.pulls, 1, 'pull runs after a clean push');
});

test('FIFO: oldest payment is pushed first', async () => {
  const server = new FakeServer();
  const d = new FakeDevice(server);
  const a = d.record(100), b = d.record(200), c = d.record(300);
  await d.engine.runOnce();
  assert.deepEqual([...server.rows.keys()], [a.offline_id, b.offline_id, c.offline_id]);
});

test('Network cut mid-send: nothing is lost, retry is idempotent (no duplicates)', async () => {
  const server = new FakeServer();
  const d = new FakeDevice(server);
  d.record(5000);
  d.record(7000);
  server.dropAckAfterSave = true; // server stores row #1 but the ack never arrives
  const r1 = await d.engine.runOnce();
  assert.equal(r1.stoppedEarly, true);
  assert.equal(d.queue.length, 2, 'both still queued');
  assert.equal(d.recs[0].status, 'pending', 'still pending locally');
  assert.equal(d.pulls, 0, 'no pull after a failed push');

  server.dropAckAfterSave = false;
  const r2 = await d.engine.runOnce();
  assert.equal(r2.pushed, 2);
  assert.equal(server.rows.size, 2, 'exactly 2 rows server-side, no duplicate of #1');
  assert.equal(d.queue.length, 0);
});

test('Test 3: phone and laptop both offline at once -> disjoint receipt numbers, nothing duplicated or lost', async () => {
  const server = new FakeServer();
  const phone = new FakeDevice(server, 1000);
  const laptop = new FakeDevice(server, 1000);
  server.online = false;
  for (let i = 0; i < 25; i++) {
    phone.record(1000);
    laptop.record(2000);
  }
  server.online = true;
  await Promise.all([phone.engine.runOnce(), laptop.engine.runOnce()]);
  assert.equal(server.rows.size, 50);
  const nums = [...server.rows.values()].map((r) => r.receipt_no);
  assert.equal(new Set(nums).size, 50, 'all receipt numbers unique');
  assert.equal(phone.engine.getState().blocked + laptop.engine.getState().blocked, 0);
});

test('A permanently-failing item is flagged, kept, and does not stall the queue', async () => {
  const server = new FakeServer();
  const d = new FakeDevice(server);
  const bad = d.record(100);
  d.record(200);
  // A different payment already owns the same receipt number on the server.
  server.rows.set('OTHER', { offline_id: 'OTHER', receipt_no: bad.receipt_no, amount: 1, status: 'synced' });
  const rep = await d.engine.runOnce();
  assert.equal(rep.blocked, 1);
  assert.equal(rep.pushed, 1);
  assert.equal(d.recs[0].status, 'blocked');
  assert.ok(d.recs.includes(d.recs[0]), 'blocked record is retained locally');
  assert.equal(d.engine.getState().blocked, 1);
});

test('Auth failure stops the run, keeps everything, and asks for login', async () => {
  const server = new FakeServer();
  const d = new FakeDevice(server);
  d.record(100);
  const orig = d.ports.push;
  d.ports.push = async () => classifyPushError({ code: '42501', message: 'new row violates row-level security policy' });
  await d.engine.runOnce();
  assert.equal(d.engine.getState().needsLogin, true);
  assert.equal(d.queue.length, 1);
  d.ports.push = orig;
  await d.engine.runOnce();
  assert.equal(d.engine.getState().needsLogin, false);
  assert.equal(d.queue.length, 0);
});

test('Concurrent runOnce calls do not double-send', async () => {
  const server = new FakeServer();
  const d = new FakeDevice(server);
  for (let i = 0; i < 5; i++) d.record(100);
  await Promise.all([d.engine.runOnce(), d.engine.runOnce(), d.engine.runOnce()]);
  assert.equal(server.rows.size, 5);
  assert.equal(d.queue.length, 0);
});

test('error classification', () => {
  assert.equal(classifyPushError({ message: 'TypeError: Failed to fetch' }).kind, 'retry');
  assert.equal(classifyPushError({ status: 503, message: 'bad gateway' }).kind, 'retry');
  assert.equal(classifyPushError({ code: '23505', message: 'dup' }).kind, 'blocked');
  assert.equal(classifyPushError({ code: '23503', message: 'fk' }).kind, 'defer');
  assert.equal(classifyPushError({ code: '42501', message: 'rls' }).kind, 'auth');
  assert.equal(classifyPushError({ status: 401, message: 'JWT expired' }).kind, 'auth');
  assert.equal(classifyPushError({ code: '23514', message: 'check violation' }).kind, 'blocked');
});
