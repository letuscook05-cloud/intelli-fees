// Shared domain types. Mirrors supabase/schema.sql and the Dexie schema in src/lib/db.ts.

export type Role = 'principal' | 'bursar' | 'cashier' | 'admin';
export type Method = 'Cash' | 'MoMo' | 'OM' | 'Bank';
export type Term = '1st Term' | '2nd Term' | '3rd Term';
export type SyncStatus = 'pending' | 'synced' | 'blocked';
export type ReversalStatus = 'pending' | 'approved' | 'rejected';

export const METHODS: Method[] = ['Cash', 'MoMo', 'OM', 'Bank'];
export const TERMS: Term[] = ['1st Term', '2nd Term', '3rd Term'];
export const ROLES: Role[] = ['principal', 'bursar', 'cashier', 'admin'];

export interface Profile {
  id: string;
  school_id: string;
  name: string;
  role: Role;
  phone?: string | null;
}

export interface School {
  id: string;
  name: string;
  current_year: string; // academic year label, e.g. "2026-2027"
  current_term: Term;
}

export interface SchoolClass {
  id: string;
  school_id: string;
  name: string; // e.g. "Form 4 Science"
  level?: number | null;
}

export interface Student {
  id: string;
  school_id: string;
  full_name: string;
  phone_guardian: string | null;
  class_id: string;
  status: 'active' | 'left';
  created_at: string;
  updated_at: string;
  /** Local-only: normalised "name + phone digits" used for instant offline search. */
  search_key?: string;
}

export interface FeeStructure {
  id: string;
  school_id: string;
  class_id: string;
  academic_year: string;
  term: Term;
  category: string; // Tuition / PTA / Uniform ...
  amount: number; // FCFA, integer
  due_date: string | null;
}

export interface Payment {
  /** Natural key, generated on the device. Idempotency key for sync. */
  offline_id: string;
  /** Server uuid. Only present once pulled/synced. */
  id?: string;
  school_id: string;
  student_id: string;
  amount: number; // FCFA, integer > 0
  method: Method;
  /** MoMo/OM transaction id or bank slip number. Mandatory unless Cash. */
  reference: string | null;
  receipt_no: string;
  academic_year: string;
  term: Term;
  /** Student's balance for the term right after this payment (printed on the receipt). */
  balance_after: number;
  bursar_id: string;
  bursar_name: string;
  device_id: string;
  created_at: string; // device time (ISO)
  sync_status: SyncStatus;
}

export interface Reversal {
  offline_id: string;
  id?: string;
  school_id: string;
  payment_offline_id: string;
  reason: string;
  requested_by: string;
  device_id: string;
  status: ReversalStatus;
  decided_by: string | null;
  decided_at: string | null;
  created_at: string;
  updated_at?: string;
  sync_status: SyncStatus;
}

export type QueueEntity = 'payment' | 'reversal';

export interface QueueItem {
  seq: number; // autoincrement => FIFO order
  entity: QueueEntity;
  key: string; // offline_id of the record
  status: 'pending' | 'blocked';
  attempts: number;
  last_error?: string;
  created_at: string;
}
