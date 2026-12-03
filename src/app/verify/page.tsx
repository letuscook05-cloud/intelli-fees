'use client';
import { Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { formatFCFA } from '@/core/money';
import { supabase } from '@/lib/supabase';

interface Verified {
  school_name: string; receipt_no: string; amount: number; method: string; paid_at: string;
  student: string; term: string; academic_year: string; reversed: boolean;
}

function Verify() {
  const sp = useSearchParams();
  const school = sp.get('s');
  const receipt = sp.get('r');
  const [state, setState] = useState<'loading' | 'ok' | 'none' | 'error'>('loading');
  const [row, setRow] = useState<Verified | null>(null);

  useEffect(() => {
    if (!school || !receipt) return setState('none');
    supabase().rpc('verify_receipt', { p_school: school, p_receipt_no: receipt }).then(({ data, error }) => {
      if (error) return setState('error');
      const r = (data as Verified[] | null)?.[0];
      if (!r) return setState('none');
      setRow(r);
      setState('ok');
    });
  }, [school, receipt]);

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center p-5">
      <div className="card space-y-3 text-center">
        <h1 className="text-xl font-extrabold text-brand">Receipt verification</h1>
        {state === 'loading' && <p>Checking…</p>}
        {state === 'error' && <p className="font-semibold text-orange-800">Could not reach the server. Check your internet and scan again.</p>}
        {state === 'none' && <p className="font-bold text-red-700">No such receipt in this school’s records. Do not accept it.</p>}
        {state === 'ok' && row && (
          <>
            <div className={`rounded-xl p-3 text-lg font-extrabold ${row.reversed ? 'bg-red-100 text-red-800' : 'bg-green-100 text-green-800'}`}>
              {row.reversed ? '✗ REVERSED (not valid)' : '✓ Genuine receipt'}
            </div>
            <dl className="space-y-1 text-left">
              <Row k="School" v={row.school_name} />
              <Row k="Receipt" v={row.receipt_no} />
              <Row k="Student" v={row.student} />
              <Row k="Amount" v={formatFCFA(row.amount)} />
              <Row k="Method" v={row.method} />
              <Row k="Term" v={`${row.term}, ${row.academic_year}`} />
              <Row k="Date" v={new Date(row.paid_at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} />
            </dl>
          </>
        )}
      </div>
    </main>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return <div className="flex justify-between gap-3 border-b py-1"><dt className="text-slate-600">{k}</dt><dd className="font-bold">{v}</dd></div>;
}

export default function VerifyPage() {
  return <Suspense fallback={<p className="p-8 text-center">Loading…</p>}><Verify /></Suspense>;
}
