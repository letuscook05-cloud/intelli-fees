'use client';
/**
 * The bursar/cashier experience. ONE route, with in-page screens (search -> student -> pay).
 * No route changes means nothing to fetch when the phone is in Airplane Mode: every screen is
 * already in memory and every datum comes from IndexedDB.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { formatFCFA, parseAmount } from '@/core/money';
import { METHODS, type Method, type Payment, type Profile } from '@/core/types';
import { db } from '@/lib/db';
import { loadStudentView, PaymentError, recordPayment, requestReversal, searchStudents } from '@/lib/local';
import { buildReceiptPdf, deliverPdf } from '@/lib/receipt-pdf';
import { syncEngine } from '@/lib/sync-adapters';
import { warmCache } from '@/lib/warm-cache';
import { TopBar } from './TopBar';

export default function BursarApp({ profile }: { profile: Profile }) {
  const [studentId, setStudentId] = useState<string | null>(null);
  useEffect(() => void warmCache(), []);
  return (
    <div className="min-h-screen bg-slate-50">
      <TopBar profile={profile} />
      <main className="mx-auto max-w-2xl p-4">
        {studentId ? <StudentScreen id={studentId} onBack={() => setStudentId(null)} /> : <SearchScreen onPick={setStudentId} />}
      </main>
    </div>
  );
}

/* ------------------------------ Search ------------------------------ */

function SearchScreen({ onPick }: { onPick: (id: string) => void }) {
  const [q, setQ] = useState('');
  const results = useLiveQuery(() => searchStudents(q), [q]);
  const classes = useLiveQuery(() => db.classes.toArray(), []);
  const total = useLiveQuery(() => db.students.count(), []);
  const className = useMemo(() => new Map((classes ?? []).map((c) => [c.id, c.name])), [classes]);

  return (
    <div className="space-y-3">
      <input
        className="input"
        autoFocus
        inputMode="search"
        placeholder="Search student name or parent phone"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="Search students"
      />
      {total === 0 && (
        <div className="card text-center text-slate-700">
          No students on this device yet. Connect to the internet once so the student list can download.
        </div>
      )}
      <ul className="space-y-2">
        {(results ?? []).map((s) => (
          <li key={s.id}>
            <button onClick={() => onPick(s.id)} className="card flex w-full items-center justify-between text-left active:bg-brand-light">
              <span>
                <span className="block text-lg font-bold">{s.full_name}</span>
                <span className="text-sm text-slate-600">
                  {className.get(s.class_id) ?? ''}
                  {s.phone_guardian ? ` · ${s.phone_guardian}` : ''}
                </span>
              </span>
              <span className="text-2xl text-brand">›</span>
            </button>
          </li>
        ))}
      </ul>
      {results && results.length === 0 && total ? <p className="p-4 text-center text-slate-600">No student matches “{q}”.</p> : null}
    </div>
  );
}

/* ------------------------------ Student ------------------------------ */

function StudentScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const view = useLiveQuery(() => loadStudentView(id), [id]);
  const [paying, setPaying] = useState(false);
  const [saved, setSaved] = useState<Payment | null>(null);
  const [reverseFor, setReverseFor] = useState<Payment | null>(null);

  if (view === undefined) return <p className="p-6 text-center text-slate-600">Loading…</p>;
  if (view === null) {
    return (
      <div className="space-y-3">
        <button className="btn-ghost" onClick={onBack}>‹ Back</button>
        <p className="card">Student data is not on this device yet. Connect once to download it.</p>
      </div>
    );
  }
  const { student, className, account, school, payments } = view;

  async function openReceipt(p: Payment) {
    const blob = await buildReceiptPdf({ payment: p, studentName: student.full_name, className, schoolName: school.name });
    await deliverPdf(blob, `${p.receipt_no}.pdf`);
  }

  if (saved) {
    return (
      <div className="space-y-4 text-center">
        <div className="card border-green-600 bg-green-50 py-8">
          <div className="mx-auto mb-3 flex h-20 w-20 items-center justify-center rounded-full bg-green-600 text-5xl text-white">✓</div>
          <div className="text-2xl font-extrabold text-green-800">Saved</div>
          <div className="mt-1 text-lg font-semibold text-green-900">
            {saved.sync_status === 'pending' ? 'Saved Offline - Will Sync' : 'Saved'}
          </div>
          <div className="mt-3 text-xl font-bold">{formatFCFA(saved.amount)}</div>
          <div className="text-slate-700">{saved.receipt_no}</div>
          <div className="mt-1 text-slate-700">Balance now: {formatFCFA(Math.max(0, saved.balance_after))}</div>
        </div>
        <button className="btn-gold w-full" onClick={() => void openReceipt(saved)}>Print / share receipt</button>
        <button className="btn-primary w-full" onClick={() => { setSaved(null); onBack(); }}>Next student</button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <button className="btn-ghost !py-2" onClick={onBack}>‹ Back</button>
      <div>
        <h1 className="text-2xl font-extrabold">{student.full_name}</h1>
        <p className="text-slate-600">{className}{student.phone_guardian ? ` · ${student.phone_guardian}` : ''}</p>
      </div>

      <div className="card space-y-3 border-2 border-brand">
        <div className="text-sm font-bold uppercase tracking-wide text-brand">{school.current_term} · {school.current_year}</div>
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label="Total Due" value={formatFCFA(account.due)} />
          <Stat label="Paid" value={formatFCFA(account.paid)} />
          <Stat label="Balance" value={formatFCFA(Math.max(0, account.balance))} strong />
        </div>
        {account.due === 0 && <p className="text-sm font-semibold text-orange-800">No fees set for this class and term yet.</p>}
        {account.due > 0 && account.balance <= 0 && <p className="text-center font-bold text-green-700">Fully paid ✓</p>}
      </div>

      {paying ? (
        <PaymentForm
          studentId={student.id}
          balance={account.balance}
          onCancel={() => setPaying(false)}
          onSaved={(p) => { setPaying(false); setSaved(p); }}
        />
      ) : (
        <button className="btn-gold w-full !py-5 text-xl" disabled={account.balance <= 0} onClick={() => setPaying(true)}>
          Record Payment
        </button>
      )}

      <section>
        <h2 className="mb-2 text-lg font-bold">Payments this term</h2>
        <ul className="space-y-2">
          {payments.filter((p) => p.term === school.current_term && p.academic_year === school.current_year).map((p) => (
            <li key={p.offline_id} className="card">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className={`text-lg font-bold ${p.reversal?.status === 'approved' ? 'text-slate-400 line-through' : ''}`}>{formatFCFA(p.amount)}</div>
                  <div className="text-sm text-slate-600">
                    {p.receipt_no} · {p.method}{p.reference ? ` · ${p.reference}` : ''}
                  </div>
                  <div className="text-xs text-slate-500">
                    {new Date(p.created_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} · {p.bursar_name}
                  </div>
                </div>
                <div className="text-right text-xs font-bold">
                  {p.sync_status === 'synced' ? <span className="text-green-700">✓ synced</span>
                    : p.sync_status === 'blocked' ? <span className="text-red-700">needs attention</span>
                    : <span className="text-orange-700">⏳ pending</span>}
                  {p.reversal && (
                    <div className={p.reversal.status === 'approved' ? 'text-red-700' : 'text-orange-700'}>
                      {p.reversal.status === 'approved' ? 'REVERSED' : 'reversal requested'}
                    </div>
                  )}
                </div>
              </div>
              <div className="mt-3 flex gap-2">
                <button className="btn-ghost !px-3 !py-2 !text-base" onClick={() => void openReceipt(p)}>Receipt</button>
                {!p.reversal && <button className="btn-danger !px-3 !py-2 !text-base" onClick={() => setReverseFor(p)}>Request reversal</button>}
              </div>
            </li>
          ))}
          {payments.length === 0 && <li className="text-slate-600">No payments yet.</li>}
        </ul>
      </section>

      {reverseFor && <ReversalDialog payment={reverseFor} onClose={() => setReverseFor(null)} />}
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-xl p-2 ${strong ? 'bg-gold-light' : 'bg-slate-50'}`}>
      <div className="text-xs font-semibold text-slate-600">{label}</div>
      <div className={`font-extrabold ${strong ? 'text-lg text-gold-dark' : 'text-base'}`}>{value}</div>
    </div>
  );
}

/* ------------------------------ Payment form ------------------------------ */

function PaymentForm({ studentId, balance, onCancel, onSaved }: {
  studentId: string; balance: number; onCancel: () => void; onSaved: (p: Payment) => void;
}) {
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<Method>('Cash');
  const [reference, setReference] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const amountRef = useRef<HTMLInputElement>(null);
  useEffect(() => amountRef.current?.focus(), []);

  const parsed = parseAmount(amount);
  const needsRef = method !== 'Cash';

  async function save() {
    if (busy) return; // double-tap guard (the payment is also protected by its unique offline_id)
    setError('');
    if (!parsed) return setError('Enter a valid amount.');
    setBusy(true);
    try {
      const p = await recordPayment({ studentId, amount: parsed, method, reference });
      syncEngine.notifyLocalWrite(); // fire-and-forget: sync now if online, otherwise it waits
      onSaved(p);
    } catch (e) {
      setError(e instanceof PaymentError || e instanceof Error ? e.message : 'Could not save.');
      setBusy(false);
    }
  }

  return (
    <div className="card space-y-4 border-2 border-gold">
      <div>
        <label className="label" htmlFor="amt">Amount (FCFA)</label>
        <input
          id="amt" ref={amountRef} className="input text-2xl font-bold" inputMode="numeric" placeholder="0"
          value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d,\s]/g, ''))}
        />
        <button type="button" className="mt-2 text-base font-bold text-brand underline" onClick={() => setAmount(String(Math.max(0, balance)))}>
          Pay full balance ({formatFCFA(balance)})
        </button>
      </div>

      <div>
        <span className="label">Method</span>
        <div className="grid grid-cols-4 gap-2">
          {METHODS.map((m) => (
            <button key={m} type="button" onClick={() => setMethod(m)}
              className={`rounded-xl border-2 py-4 text-base font-bold ${method === m ? 'border-brand bg-brand text-white' : 'border-slate-300 bg-white'}`}>
              {m}
            </button>
          ))}
        </div>
      </div>

      {needsRef && (
        <div>
          <label className="label" htmlFor="ref">{method === 'Bank' ? 'Bank slip number (required)' : `${method} transaction ID (required)`}</label>
          <input id="ref" className="input" value={reference} onChange={(e) => setReference(e.target.value)} autoCapitalize="characters" />
        </div>
      )}

      {error && <p className="rounded-xl bg-red-100 p-3 font-semibold text-red-900" role="alert">{error}</p>}

      <div className="grid grid-cols-3 gap-2">
        <button className="btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="btn-primary col-span-2" onClick={() => void save()} disabled={busy || !parsed || (needsRef && !reference.trim())}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  );
}

/* ------------------------------ Reversal ------------------------------ */

function ReversalDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-black/50 p-3 sm:items-center" role="dialog" aria-modal>
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5">
        <h3 className="text-xl font-extrabold">Request reversal</h3>
        <p className="text-slate-700">
          {payment.receipt_no} · {formatFCFA(payment.amount)}. Payments are never edited or deleted. The principal must approve the reversal.
        </p>
        {done ? (
          <>
            <p className="rounded-xl bg-green-100 p-3 font-semibold text-green-900">Reversal requested. It will sync and wait for the principal.</p>
            <button className="btn-primary w-full" onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            <label className="label" htmlFor="why">Reason (required)</label>
            <textarea id="why" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            {error && <p className="font-semibold text-red-700">{error}</p>}
            <div className="grid grid-cols-2 gap-2">
              <button className="btn-ghost" onClick={onClose}>Cancel</button>
              <button className="btn-danger" onClick={async () => {
                try { await requestReversal(payment.offline_id, reason); syncEngine.notifyLocalWrite(); setDone(true); }
                catch (e) { setError(e instanceof Error ? e.message : 'Failed'); }
              }}>Request</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
