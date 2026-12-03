'use client';
/**
 * Principal dashboard (Stage 1 minimum: live totals, term progress, by-method split, live feed,
 * reversal approvals). Online-only by nature: it reads the SERVER so it shows every device's money.
 * Stage 2 adds defaulters, by-class/by-cashier breakdowns, cash-up and exports.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatFCFA } from '@/core/money';
import type { FeeStructure, Payment, Reversal, School, Student } from '@/core/types';
import { TopBar } from '@/components/TopBar';
import { useGuard } from '@/lib/hooks';
import { supabase } from '@/lib/supabase';

type Row = Payment & { id: string };

export default function PrincipalPage() {
  const profile = useGuard(['principal', 'admin']);
  const [school, setSchool] = useState<School | null>(null);
  const [payments, setPayments] = useState<Row[]>([]);
  const [reversals, setReversals] = useState<Reversal[]>([]);
  const [students, setStudents] = useState<Student[]>([]);
  const [fees, setFees] = useState<FeeStructure[]>([]);
  const [error, setError] = useState('');
  const [live, setLive] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const sb = supabase();
    try {
      const { data: sc, error: e1 } = await sb.from('schools').select('id,name,current_year,current_term').single();
      if (e1) throw e1;
      const s = sc as School;
      setSchool(s);
      const [p, r, st, f] = await Promise.all([
        sb.from('payments').select('*').eq('academic_year', s.current_year).eq('term', s.current_term).order('created_at', { ascending: false }).limit(5000),
        sb.from('reversals').select('*'),
        sb.from('students').select('id,full_name,class_id,status,phone_guardian').eq('status', 'active').limit(10000),
        sb.from('fee_structures').select('*').eq('academic_year', s.current_year).eq('term', s.current_term),
      ]);
      for (const x of [p, r, st, f]) if (x.error) throw x.error;
      setPayments(p.data as Row[]);
      setReversals(r.data as Reversal[]);
      setStudents(st.data as Student[]);
      setFees(f.data as FeeStructure[]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : (e as { message?: string }).message ?? 'Could not load. Are you online?');
    }
  }, []);

  // Realtime: any new payment / reversal change => refresh (debounced so a burst of syncs = one reload).
  useEffect(() => {
    if (!profile) return;
    void load();
    const sb = supabase();
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void load(), 400);
    };
    const ch = sb
      .channel('dash')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'payments' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'reversals' }, refresh)
      .subscribe((s) => setLive(s === 'SUBSCRIBED'));
    const poll = setInterval(() => void load(), 60_000); // safety net if the socket drops on a weak network
    return () => {
      void sb.removeChannel(ch);
      clearInterval(poll);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [profile, load]);

  const stats = useMemo(() => {
    const dead = new Set(reversals.filter((r) => r.status === 'approved').map((r) => r.payment_offline_id));
    const good = payments.filter((p) => !dead.has(p.offline_id));
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const today = good.filter((p) => new Date(p.created_at) >= startOfDay).reduce((s, p) => s + p.amount, 0);
    const collected = good.reduce((s, p) => s + p.amount, 0);
    const feeByClass = new Map<string, number>();
    for (const f of fees) feeByClass.set(f.class_id, (feeByClass.get(f.class_id) ?? 0) + f.amount);
    const expected = students.reduce((s, st) => s + (feeByClass.get(st.class_id) ?? 0), 0);
    const byMethod: Record<string, number> = { Cash: 0, MoMo: 0, OM: 0, Bank: 0 };
    for (const p of good) byMethod[p.method] += p.amount;
    return { dead, good, today, collected, expected, byMethod };
  }, [payments, reversals, students, fees]);

  const studentName = useMemo(() => new Map(students.map((s) => [s.id, s.full_name])), [students]);
  const pendingRev = reversals.filter((r) => r.status === 'pending');
  const payByOffline = useMemo(() => new Map(payments.map((p) => [p.offline_id, p])), [payments]);

  async function decide(r: Reversal, status: 'approved' | 'rejected') {
    const { error: e } = await supabase().from('reversals').update({ status }).eq('id', r.id!);
    if (e) setError(e.message);
    else void load();
  }

  async function reverseDirect(p: Row) {
    const reason = prompt(`Reason for reversing ${p.receipt_no} (${formatFCFA(p.amount)})?`);
    if (!reason || reason.trim().length < 3) return;
    const { error: e } = await supabase().from('reversals').insert({
      school_id: p.school_id,
      offline_id: `PRN-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      payment_offline_id: p.offline_id,
      reason: reason.trim(),
      requested_by: profile!.id,
      device_id: 'principal-dashboard',
      created_at: new Date().toISOString(),
    });
    if (e) setError(e.message);
    else void load();
  }

  if (!profile) return <p className="p-8 text-center">Loading…</p>;
  const pct = stats.expected ? Math.min(100, Math.round((stats.collected / stats.expected) * 100)) : 0;
  const ago = (iso: string) => {
    const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    return m < 1 ? 'just now' : m < 60 ? `${m} min${m === 1 ? '' : 's'} ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
  };

  return (
    <div className="min-h-screen bg-slate-50 pb-10">
      <TopBar profile={profile} title={school?.name ?? 'Principal'} />
      <main className="mx-auto max-w-2xl space-y-4 p-4">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <span className={`h-3 w-3 rounded-full ${live ? 'bg-green-500' : 'bg-slate-400'}`} />
          {live ? 'Live' : 'Connecting…'} · {school?.current_term} {school?.current_year}
        </div>
        {error && <p className="rounded-xl bg-red-100 p-3 font-semibold text-red-900">{error}</p>}

        <section className="card border-2 border-gold bg-gold-light text-center">
          <div className="text-sm font-bold uppercase text-gold-dark">Collected today</div>
          <div className="text-4xl font-extrabold text-brand">{formatFCFA(stats.today)}</div>
        </section>

        <section className="card">
          <div className="mb-1 flex justify-between font-bold">
            <span>This term</span><span>{pct}%</span>
          </div>
          <div className="h-5 overflow-hidden rounded-full bg-slate-200">
            <div className="h-full bg-brand transition-all" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-2 flex justify-between text-sm text-slate-700">
            <span>Collected {formatFCFA(stats.collected)}</span>
            <span>Expected {formatFCFA(stats.expected)}</span>
          </div>
          <div className="text-sm font-semibold text-red-700">Outstanding {formatFCFA(Math.max(0, stats.expected - stats.collected))}</div>
        </section>

        <section className="card">
          <h2 className="mb-2 font-bold">By method</h2>
          <div className="grid grid-cols-4 gap-2 text-center text-sm">
            {Object.entries(stats.byMethod).map(([m, v]) => (
              <div key={m} className="rounded-xl bg-slate-50 p-2">
                <div className="font-semibold text-slate-600">{m}</div>
                <div className="font-extrabold">{formatFCFA(v).replace(' FCFA', '')}</div>
              </div>
            ))}
          </div>
        </section>

        {pendingRev.length > 0 && (
          <section className="card border-2 border-orange-400">
            <h2 className="mb-2 font-bold text-orange-800">Reversals waiting for you ({pendingRev.length})</h2>
            <ul className="space-y-3">
              {pendingRev.map((r) => {
                const p = payByOffline.get(r.payment_offline_id);
                return (
                  <li key={r.id} className="rounded-xl bg-orange-50 p-3">
                    <div className="font-bold">{p ? `${p.receipt_no} · ${formatFCFA(p.amount)} · ${studentName.get(p.student_id) ?? ''}` : r.payment_offline_id}</div>
                    <div className="text-sm text-slate-700">Reason: {r.reason}</div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <button className="btn-primary !py-2" onClick={() => void decide(r, 'approved')}>Approve</button>
                      <button className="btn-ghost !py-2" onClick={() => void decide(r, 'rejected')}>Reject</button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="card">
          <h2 className="mb-2 font-bold">Live feed</h2>
          <ul className="divide-y">
            {payments.slice(0, 20).map((p) => {
              const reversed = stats.dead.has(p.offline_id);
              return (
                <li key={p.id} className="py-2">
                  <div className={reversed ? 'text-slate-400 line-through' : ''}>
                    <span className="text-xs text-slate-500">{ago(p.created_at)} · </span>
                    <b>{p.bursar_name}</b> recorded <b>{formatFCFA(p.amount)}</b> from {studentName.get(p.student_id) ?? 'student'} ({p.method})
                  </div>
                  <div className="flex items-center justify-between text-xs text-slate-500">
                    <span>{p.receipt_no}{p.reference ? ` · ${p.reference}` : ''}{reversed ? ' · REVERSED' : ''}</span>
                    {!reversed && <button className="font-bold text-red-700 underline" onClick={() => void reverseDirect(p)}>Reverse</button>}
                  </div>
                </li>
              );
            })}
            {payments.length === 0 && <li className="py-3 text-slate-600">No payments yet this term.</li>}
          </ul>
        </section>
      </main>
    </div>
  );
}
