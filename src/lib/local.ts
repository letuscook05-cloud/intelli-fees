/**
 * Local-first operations used by the Bursar UI. Everything here touches ONLY IndexedDB.
 * Saving a payment never waits for, or depends on, the network.
 */
import { computeAccount, hasActiveReversal, type Account } from '@/core/balance';
import { makeOfflineId, matchesQuery } from '@/core/ids';
import { formatFCFA } from '@/core/money';
import { takeFromPool, type ReceiptPool } from '@/core/receipt-number';
import type { Method, Payment, Profile, Reversal, School, SchoolClass, Student } from '@/core/types';
import { db, getMeta, setMeta } from './db';

export class PaymentError extends Error {
  constructor(
    public code: 'NO_PROFILE' | 'NO_SCHOOL' | 'NO_FEES' | 'BAD_AMOUNT' | 'EXCEEDS_BALANCE' | 'NEED_REFERENCE' | 'NO_RECEIPT_NUMBERS',
    message: string,
  ) {
    super(message);
  }
}

export async function searchStudents(query: string, limit = 30): Promise<Student[]> {
  const q = query.trim();
  // search_key is indexed alphabetically (it starts with the normalised name).
  return db.students
    .orderBy('search_key')
    .filter((s) => s.status === 'active' && (q === '' || matchesQuery(s.search_key ?? '', q)))
    .limit(limit)
    .toArray();
}

export interface StudentView {
  student: Student;
  className: string;
  account: Account;
  school: School;
  payments: (Payment & { reversal?: Reversal })[];
}

/** Everything the student screen needs, computed from local data only. */
export async function loadStudentView(studentId: string): Promise<StudentView | null> {
  const [student, school] = await Promise.all([db.students.get(studentId), getMeta<School>('school')]);
  if (!student || !school) return null;
  const [cls, feeStructures, payments] = await Promise.all([
    db.classes.get(student.class_id),
    db.fee_structures.where('class_id').equals(student.class_id).toArray(),
    db.payments.where('student_id').equals(studentId).toArray(),
  ]);
  const reversals = payments.length
    ? await db.reversals.where('payment_offline_id').anyOf(payments.map((p) => p.offline_id)).toArray()
    : [];
  const account = computeAccount({
    student,
    feeStructures,
    payments,
    reversals,
    year: school.current_year,
    term: school.current_term,
  });
  payments.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return {
    student,
    className: (cls as SchoolClass | undefined)?.name ?? '',
    account,
    school,
    payments: payments.map((p) => ({
      ...p,
      reversal: reversals.find((r) => r.payment_offline_id === p.offline_id && r.status !== 'rejected'),
    })),
  };
}

export interface RecordPaymentInput {
  studentId: string;
  amount: number;
  method: Method;
  reference?: string;
}

/**
 * RECORD A PAYMENT (offline-safe).
 * In ONE IndexedDB transaction (all-or-nothing, even if the battery dies mid-write):
 *   1. take the next receipt number from this device's reserved block
 *   2. re-check the balance against local data (guards against typos like an extra zero)
 *   3. insert the payment with sync_status 'pending'
 *   4. append it to the FIFO sync queue
 * No network call anywhere. The sync engine picks the queue row up later.
 */
export async function recordPayment(input: RecordPaymentInput): Promise<Payment> {
  const [profile, school, deviceId] = await Promise.all([
    getMeta<Profile>('profile'),
    getMeta<School>('school'),
    getMeta<string>('device_id'),
  ]);
  if (!profile || !deviceId) throw new PaymentError('NO_PROFILE', 'Not signed in on this device.');
  if (!school) throw new PaymentError('NO_SCHOOL', 'School data not downloaded yet. Connect once to set up.');
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new PaymentError('BAD_AMOUNT', 'Enter a valid amount.');
  const reference = (input.reference ?? '').trim();
  if (input.method !== 'Cash' && !reference) {
    throw new PaymentError('NEED_REFERENCE', `Enter the ${input.method === 'Bank' ? 'bank slip number' : 'transaction ID'}.`);
  }

  return db.transaction('rw', [db.payments, db.reversals, db.fee_structures, db.students, db.sync_queue, db.meta], async () => {
    const student = await db.students.get(input.studentId);
    if (!student) throw new PaymentError('NO_PROFILE', 'Student not found.');

    const pool = (await getMeta<ReceiptPool>('receipt_pool')) ?? [];
    const taken = takeFromPool(pool);
    if (!taken) {
      throw new PaymentError(
        'NO_RECEIPT_NUMBERS',
        'This device has run out of receipt numbers. Connect to the internet once to get more.',
      );
    }

    const [fees, payments] = await Promise.all([
      db.fee_structures.where('class_id').equals(student.class_id).toArray(),
      db.payments.where('student_id').equals(student.id).toArray(),
    ]);
    const reversals = payments.length
      ? await db.reversals.where('payment_offline_id').anyOf(payments.map((p) => p.offline_id)).toArray()
      : [];
    const account = computeAccount({
      student, feeStructures: fees, payments, reversals, year: school.current_year, term: school.current_term,
    });
    if (account.due === 0) throw new PaymentError('NO_FEES', 'No fees are set for this class and term yet.');
    if (input.amount > account.balance) {
      throw new PaymentError('EXCEEDS_BALANCE', `Amount is more than the balance (${formatFCFA(account.balance)}).`);
    }

    const now = new Date().toISOString();
    const payment: Payment = {
      offline_id: makeOfflineId(),
      school_id: school.id,
      student_id: student.id,
      amount: input.amount,
      method: input.method,
      reference: input.method === 'Cash' ? null : reference,
      receipt_no: taken.receiptNo,
      academic_year: school.current_year,
      term: school.current_term,
      balance_after: account.balance - input.amount,
      bursar_id: profile.id,
      bursar_name: profile.name,
      device_id: deviceId,
      created_at: now,
      sync_status: 'pending',
    };
    await setMeta('receipt_pool', taken.pool);
    await db.payments.add(payment);
    await db.sync_queue.add({ entity: 'payment', key: payment.offline_id, status: 'pending', attempts: 0, created_at: now });
    return payment;
  });
}

/**
 * Corrections are REVERSALS, never edits. A bursar/cashier REQUESTS one (with a reason);
 * the principal approves it online. Until then the payment still counts.
 */
export async function requestReversal(paymentOfflineId: string, reason: string): Promise<Reversal> {
  const [profile, school, deviceId] = await Promise.all([
    getMeta<Profile>('profile'),
    getMeta<School>('school'),
    getMeta<string>('device_id'),
  ]);
  if (!profile || !school || !deviceId) throw new Error('Not signed in on this device.');
  const why = reason.trim();
  if (why.length < 3) throw new Error('Please give a reason (at least 3 characters).');

  return db.transaction('rw', [db.reversals, db.sync_queue], async () => {
    const existing = await db.reversals.where('payment_offline_id').equals(paymentOfflineId).toArray();
    if (hasActiveReversal(paymentOfflineId, existing)) throw new Error('A reversal for this payment already exists.');
    const now = new Date().toISOString();
    const rev: Reversal = {
      offline_id: makeOfflineId(),
      school_id: school.id,
      payment_offline_id: paymentOfflineId,
      reason: why,
      requested_by: profile.id,
      device_id: deviceId,
      status: 'pending',
      decided_by: null,
      decided_at: null,
      created_at: now,
      sync_status: 'pending',
    };
    await db.reversals.add(rev);
    await db.sync_queue.add({ entity: 'reversal', key: rev.offline_id, status: 'pending', attempts: 0, created_at: now });
    return rev;
  });
}

export async function pendingCount(): Promise<{ pending: number; blocked: number }> {
  const [pending, blocked] = await Promise.all([
    db.sync_queue.where('status').equals('pending').count(),
    db.sync_queue.where('status').equals('blocked').count(),
  ]);
  return { pending, blocked };
}
