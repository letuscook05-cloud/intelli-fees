import test from 'node:test';
import assert from 'node:assert/strict';
import { formatFCFA, parseAmount } from '../src/core/money';
import { blockRemaining, formatReceiptNo, makeBlock, needsTopUp, poolRemaining, takeFromPool } from '../src/core/receipt-number';
import { computeAccount, hasActiveReversal } from '../src/core/balance';
import { buildSearchKey, matchesQuery, makeOfflineId } from '../src/core/ids';
import { parseCsv, rowsToStudents, normalizePhone } from '../src/core/import-students';
import type { FeeStructure, Payment, Reversal } from '../src/core/types';

test('money formatting and parsing', () => {
  assert.equal(formatFCFA(25000), '25,000 FCFA');
  assert.equal(formatFCFA(1234567), '1,234,567 FCFA');
  assert.equal(formatFCFA(0), '0 FCFA');
  assert.equal(parseAmount('25,000'), 25000);
  assert.equal(parseAmount(' 25 000 '), 25000);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('12.5'), null);
  assert.equal(parseAmount('-5'), null);
  assert.equal(parseAmount(''), null);
});

test('receipt numbers: format, sequence, exhaustion, year preference', () => {
  assert.equal(formatReceiptNo(2026, 45), 'RCPT-2026-0045');
  assert.equal(formatReceiptNo(2026, 12345), 'RCPT-2026-12345');
  let pool = [makeBlock(2026, 1, 3)];
  const got: string[] = [];
  for (;;) {
    const t = takeFromPool(pool);
    if (!t) break;
    got.push(t.receiptNo);
    pool = t.pool;
  }
  assert.deepEqual(got, ['RCPT-2026-0001', 'RCPT-2026-0002', 'RCPT-2026-0003']);
  assert.equal(takeFromPool(pool), null);

  const mixed = [makeBlock(2026, 10, 12), makeBlock(2027, 1, 5)];
  assert.equal(takeFromPool(mixed)!.receiptNo, 'RCPT-2027-0001', 'newest year first');
});

test('receipt pool: take is pure and top-up logic', () => {
  const pool = [makeBlock(2026, 1, 1000)];
  const t = takeFromPool(pool)!;
  assert.equal(pool[0].next, 1, 'input not mutated');
  assert.equal(blockRemaining(t.pool[0]), 999);
  assert.equal(needsTopUp(pool, 2026), false);
  assert.equal(needsTopUp([makeBlock(2026, 1, 50)], 2026), true, 'low');
  assert.equal(needsTopUp(pool, 2027), true, 'no block for the new year');
  assert.equal(poolRemaining([]), 0);
  assert.throws(() => makeBlock(2026, 5, 4));
});

const fees: FeeStructure[] = [
  { id: 'f1', school_id: 's', class_id: 'c4', academic_year: '2026-2027', term: '1st Term', category: 'Tuition', amount: 120000, due_date: null },
  { id: 'f2', school_id: 's', class_id: 'c4', academic_year: '2026-2027', term: '1st Term', category: 'PTA', amount: 10000, due_date: null },
  { id: 'f3', school_id: 's', class_id: 'c4', academic_year: '2026-2027', term: '2nd Term', category: 'Tuition', amount: 100000, due_date: null },
  { id: 'f4', school_id: 's', class_id: 'c5', academic_year: '2026-2027', term: '1st Term', category: 'Tuition', amount: 999, due_date: null },
];
const pay = (id: string, amount: number, term: Payment['term'] = '1st Term'): Payment => ({
  offline_id: id, school_id: 's', student_id: 'st1', amount, method: 'Cash', reference: null, receipt_no: id,
  academic_year: '2026-2027', term, balance_after: 0, bursar_id: 'b', bursar_name: 'B', device_id: 'd',
  created_at: '2026-12-01T10:00:00Z', sync_status: 'pending',
});
const rev = (pid: string, status: Reversal['status']): Reversal => ({
  offline_id: 'r-' + pid, school_id: 's', payment_offline_id: pid, reason: 'wrong amount', requested_by: 'b', device_id: 'd',
  status, decided_by: null, decided_at: null, created_at: '2026-12-01T11:00:00Z', sync_status: 'pending',
});

test('account: due, paid, balance; term isolation; reversals', () => {
  const base = { student: { id: 'st1', class_id: 'c4' }, feeStructures: fees, year: '2026-2027', term: '1st Term' as const };
  const a = computeAccount({ ...base, payments: [pay('p1', 105000), pay('p2', 5000, '2nd Term')], reversals: [] });
  assert.deepEqual([a.due, a.paid, a.balance], [130000, 105000, 25000]);
  assert.equal(a.lines.length, 2);

  const pendingRev = computeAccount({ ...base, payments: [pay('p1', 105000)], reversals: [rev('p1', 'pending')] });
  assert.equal(pendingRev.paid, 105000, 'pending reversal does not change the money');
  const approved = computeAccount({ ...base, payments: [pay('p1', 105000)], reversals: [rev('p1', 'approved')] });
  assert.equal(approved.paid, 0, 'approved reversal removes the payment');
  const rejected = computeAccount({ ...base, payments: [pay('p1', 105000)], reversals: [rev('p1', 'rejected')] });
  assert.equal(rejected.paid, 105000);
  assert.equal(hasActiveReversal('p1', [rev('p1', 'pending')]), true);
  assert.equal(hasActiveReversal('p1', [rev('p1', 'rejected')]), false);
});

test('search: accents, phone digits, multi-token', () => {
  const key = buildSearchKey('Élise Acha Ebenezer', '+237 677 12 34 56');
  assert.ok(matchesQuery(key, 'elise'));
  assert.ok(matchesQuery(key, 'acha eben'));
  assert.ok(matchesQuery(key, '677123'));
  assert.ok(matchesQuery(key, '+237 677'));
  assert.ok(!matchesQuery(key, 'zzz'));
  assert.match(makeOfflineId(1700000000000), /^OFF-1700000000000-[0-9a-f]{10}$/);
  assert.notEqual(makeOfflineId(), makeOfflineId());
});

test('student import: csv parsing, class matching, errors, dedupe', () => {
  const classes = [{ id: 'c4', name: 'Form 4 Science' }, { id: 'c5', name: 'Form 5' }];
  const csv = 'Name,Class,Phone\n"Acha, Emmanuel",form 4 science,677 12 34 56\nMary Ndi,Form 5,\n,Form 5,1\nBob,Form 9,1\nMary Ndi,Form 5,2\n';
  const rows = parseCsv(csv);
  assert.equal(rows.length, 6);
  const r = rowsToStudents(rows, classes);
  assert.equal(r.valid.length, 2);
  assert.equal(r.valid[0].full_name, 'Acha, Emmanuel');
  assert.equal(r.valid[0].phone_guardian, '237677123456');
  assert.equal(r.errors.length, 3);
  assert.equal(rowsToStudents([['x']], classes).errors.length, 1);
  assert.equal(rowsToStudents([['foo', 'bar'], ['a', 'b']], classes).errors[0].row, 1);
  assert.equal(normalizePhone('abc'), null);
});
