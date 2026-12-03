import type { FeeStructure, Payment, Reversal, Student, Term } from './types';

export interface Account {
  due: number;
  paid: number;
  balance: number; // due - paid (negative = overpaid)
  lines: { category: string; amount: number }[];
}

/** A payment is "dead" once an APPROVED reversal exists for it. Pending reversals don't change money yet. */
export function reversedPaymentIds(reversals: Reversal[]): Set<string> {
  return new Set(reversals.filter((r) => r.status === 'approved').map((r) => r.payment_offline_id));
}

/** True if the payment already has a pending or approved reversal (so a new request is pointless). */
export function hasActiveReversal(paymentOfflineId: string, reversals: Reversal[]): boolean {
  return reversals.some(
    (r) => r.payment_offline_id === paymentOfflineId && (r.status === 'pending' || r.status === 'approved'),
  );
}

/**
 * The student's "fee account" for one term. There is no stored account row: it is always
 * derived from (fee structures for the class) minus (non-reversed payments). That makes it
 * impossible for the balance to drift away from the payment records.
 */
export function computeAccount(args: {
  student: Pick<Student, 'id' | 'class_id'>;
  feeStructures: FeeStructure[];
  payments: Payment[];
  reversals: Reversal[];
  year: string;
  term: Term;
}): Account {
  const { student, feeStructures, payments, reversals, year, term } = args;
  const lines = feeStructures
    .filter((f) => f.class_id === student.class_id && f.academic_year === year && f.term === term)
    .map((f) => ({ category: f.category, amount: f.amount }));
  const due = lines.reduce((s, l) => s + l.amount, 0);
  const dead = reversedPaymentIds(reversals);
  const paid = payments
    .filter((p) => p.student_id === student.id && p.academic_year === year && p.term === term && !dead.has(p.offline_id))
    .reduce((s, p) => s + p.amount, 0);
  return { due, paid, balance: due - paid, lines };
}
