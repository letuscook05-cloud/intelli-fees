'use client';
/** School setup. Online-only (it writes straight to the server; devices pick the changes up on their next pull). */
import { useCallback, useEffect, useState } from 'react';
import { formatFCFA, parseAmount } from '@/core/money';
import { normalizeText } from '@/core/ids';
import { parseCsv, rowsToStudents, type ImportResult } from '@/core/import-students';
import { ROLES, TERMS, type FeeStructure, type Profile, type Role, type School, type SchoolClass, type Student, type Term } from '@/core/types';
import { TopBar } from '@/components/TopBar';
import { useGuard } from '@/lib/hooks';
import { supabase } from '@/lib/supabase';

type Tab = 'setup' | 'fees' | 'students' | 'users';

export default function AdminPage() {
  const profile = useGuard(['admin']);
  const [tab, setTab] = useState<Tab>('setup');
  const [school, setSchool] = useState<School | null>(null);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [fees, setFees] = useState<FeeStructure[]>([]);
  const [students, setStudents] = useState<Pick<Student, 'id' | 'full_name' | 'class_id'>[]>([]);
  const [users, setUsers] = useState<Profile[]>([]);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const sb = supabase();
    const [s, c, f, st, u] = await Promise.all([
      sb.from('schools').select('id,name,current_year,current_term').single(),
      sb.from('classes').select('*').order('name'),
      sb.from('fee_structures').select('*'),
      sb.from('students').select('id,full_name,class_id').limit(20000),
      sb.from('profiles').select('id,school_id,name,role,phone').order('name'),
    ]);
    if (s.error) return setMsg({ ok: false, text: `Could not load: ${s.error.message}. Are you online?` });
    setSchool(s.data as School);
    setClasses((c.data ?? []) as SchoolClass[]);
    setFees((f.data ?? []) as FeeStructure[]);
    setStudents((st.data ?? []) as Pick<Student, 'id' | 'full_name' | 'class_id'>[]);
    setUsers((u.data ?? []) as Profile[]);
  }, []);
  useEffect(() => { if (profile) void load(); }, [profile, load]);

  if (!profile) return <p className="p-8 text-center">Loading…</p>;
  const say = (ok: boolean, text: string) => setMsg({ ok, text });
  const className = (id: string) => classes.find((c) => c.id === id)?.name ?? '?';

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      <TopBar profile={profile} title="Admin" />
      <main className="mx-auto max-w-2xl space-y-4 p-4">
        <div className="grid grid-cols-4 gap-1 rounded-xl bg-slate-200 p-1 text-sm font-bold">
          {(['setup', 'fees', 'students', 'users'] as Tab[]).map((t) => (
            <button key={t} onClick={() => { setTab(t); setMsg(null); }} className={`rounded-lg py-3 capitalize ${tab === t ? 'bg-white shadow' : ''}`}>{t}</button>
          ))}
        </div>
        {msg && <p className={`rounded-xl p-3 font-semibold ${msg.ok ? 'bg-green-100 text-green-900' : 'bg-red-100 text-red-900'}`} role="status">{msg.text}</p>}

        {tab === 'setup' && school && <SetupTab school={school} classes={classes} say={say} reload={load} />}
        {tab === 'fees' && school && <FeesTab school={school} classes={classes} fees={fees} className={className} say={say} reload={load} />}
        {tab === 'students' && school && <StudentsTab school={school} classes={classes} students={students} className={className} say={say} reload={load} />}
        {tab === 'users' && <UsersTab users={users} say={say} reload={load} />}
      </main>
    </div>
  );
}

type Say = (ok: boolean, text: string) => void;

function SetupTab({ school, classes, say, reload }: { school: School; classes: SchoolClass[]; say: Say; reload: () => Promise<void> }) {
  const [year, setYear] = useState(school.current_year);
  const [term, setTerm] = useState<Term>(school.current_term);
  const [name, setName] = useState('');
  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Current academic year and term</h2>
        <p className="text-sm text-slate-600">Every device records and shows balances for this term. Change it when a new term starts.</p>
        <input className="input" value={year} onChange={(e) => setYear(e.target.value)} placeholder="2026-2027" />
        <select className="input" value={term} onChange={(e) => setTerm(e.target.value as Term)}>
          {TERMS.map((t) => <option key={t}>{t}</option>)}
        </select>
        <button className="btn-primary w-full" onClick={async () => {
          const { error } = await supabase().from('schools').update({ current_year: year.trim(), current_term: term }).eq('id', school.id);
          say(!error, error ? error.message : 'Saved. Devices update the next time they sync.');
          void reload();
        }}>Save</button>
      </div>
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Classes</h2>
        <ul className="flex flex-wrap gap-2">{classes.map((c) => <li key={c.id} className="rounded-full bg-brand-light px-3 py-1 font-semibold text-brand">{c.name}</li>)}</ul>
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Form 4 Science" />
        <button className="btn-gold w-full" disabled={!name.trim()} onClick={async () => {
          const { error } = await supabase().from('classes').insert({ school_id: school.id, name: name.trim() });
          say(!error, error ? error.message : `Added ${name.trim()}.`);
          setName('');
          void reload();
        }}>Add class</button>
      </div>
    </div>
  );
}

function FeesTab({ school, classes, fees, className, say, reload }: {
  school: School; classes: SchoolClass[]; fees: FeeStructure[]; className: (id: string) => string; say: Say; reload: () => Promise<void>;
}) {
  const [classId, setClassId] = useState('');
  const [term, setTerm] = useState<Term>(school.current_term);
  const [category, setCategory] = useState('Tuition');
  const [amount, setAmount] = useState('');
  const shown = fees.filter((f) => f.academic_year === school.current_year && f.term === term);
  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Fee structure ({school.current_year})</h2>
        <select className="input" value={classId} onChange={(e) => setClassId(e.target.value)}>
          <option value="">Choose class…</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="input" value={term} onChange={(e) => setTerm(e.target.value as Term)}>{TERMS.map((t) => <option key={t}>{t}</option>)}</select>
        <input className="input" list="cats" value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Tuition / PTA / Uniform" />
        <datalist id="cats"><option>Tuition</option><option>PTA</option><option>Uniform</option></datalist>
        <input className="input" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Amount in FCFA" />
        <button className="btn-primary w-full" disabled={!classId || !category.trim() || !parseAmount(amount)} onClick={async () => {
          const { error } = await supabase().from('fee_structures').upsert(
            { school_id: school.id, class_id: classId, academic_year: school.current_year, term, category: category.trim(), amount: parseAmount(amount)! },
            { onConflict: 'school_id,class_id,academic_year,term,category' },
          );
          say(!error, error ? error.message : 'Fee saved.');
          setAmount('');
          void reload();
        }}>Save fee</button>
      </div>
      <div className="card">
        <h3 className="mb-2 font-bold">{term}</h3>
        <ul className="divide-y">
          {shown.sort((a, b) => className(a.class_id).localeCompare(className(b.class_id))).map((f) => (
            <li key={f.id} className="flex justify-between py-2"><span>{className(f.class_id)} · {f.category}</span><b>{formatFCFA(f.amount)}</b></li>
          ))}
          {shown.length === 0 && <li className="py-2 text-slate-600">No fees set for this term.</li>}
        </ul>
      </div>
    </div>
  );
}

function StudentsTab({ school, classes, students, className, say, reload }: {
  school: School; classes: SchoolClass[]; students: Pick<Student, 'id' | 'full_name' | 'class_id'>[]; className: (id: string) => string; say: Say; reload: () => Promise<void>;
}) {
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [one, setOne] = useState({ name: '', phone: '', classId: '' });

  async function onFile(file: File) {
    try {
      let rows: string[][];
      if (/\.xlsx$/i.test(file.name)) {
        const { default: readXlsx } = await import('read-excel-file');
        rows = (await readXlsx(file)).map((r) => r.map((c) => (c == null ? '' : String(c))));
      } else {
        rows = parseCsv(await file.text());
      }
      setPreview(rowsToStudents(rows, classes));
    } catch (e) {
      say(false, `Could not read the file: ${e instanceof Error ? e.message : e}`);
    }
  }

  async function confirmImport() {
    if (!preview) return;
    setBusy(true);
    const have = new Set(students.map((s) => `${normalizeText(s.full_name)}|${s.class_id}`));
    const fresh = preview.valid.filter((s) => !have.has(`${normalizeText(s.full_name)}|${s.class_id}`));
    for (let i = 0; i < fresh.length; i += 500) {
      const chunk = fresh.slice(i, i + 500).map((s) => ({ ...s, school_id: school.id }));
      const { error } = await supabase().from('students').insert(chunk);
      if (error) { setBusy(false); return say(false, `Stopped after ${i} students: ${error.message}`); }
    }
    setBusy(false);
    setPreview(null);
    say(true, `Imported ${fresh.length} student(s). ${preview.valid.length - fresh.length} already existed and were skipped.`);
    void reload();
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Import students (Excel or CSV)</h2>
        <p className="text-sm text-slate-600">First row must be headers: <b>Name</b>, <b>Class</b>, and optionally <b>Phone</b>. Class names must match exactly one you created.</p>
        <input type="file" accept=".csv,.xlsx" className="input" onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} />
        {preview && (
          <div className="space-y-2">
            <p className="font-bold text-green-800">{preview.valid.length} ready to import</p>
            {preview.errors.length > 0 && (
              <div className="max-h-40 overflow-auto rounded-xl bg-red-50 p-3 text-sm text-red-900">
                <b>{preview.errors.length} problem row(s) will be skipped:</b>
                {preview.errors.slice(0, 50).map((e, i) => <div key={i}>Row {e.row}: {e.message}</div>)}
              </div>
            )}
            <button className="btn-primary w-full" disabled={busy || preview.valid.length === 0} onClick={() => void confirmImport()}>
              {busy ? 'Importing…' : `Import ${preview.valid.length} students`}
            </button>
          </div>
        )}
      </div>
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Add one student</h2>
        <input className="input" placeholder="Full name" value={one.name} onChange={(e) => setOne({ ...one, name: e.target.value })} />
        <input className="input" placeholder="Parent phone" inputMode="tel" value={one.phone} onChange={(e) => setOne({ ...one, phone: e.target.value })} />
        <select className="input" value={one.classId} onChange={(e) => setOne({ ...one, classId: e.target.value })}>
          <option value="">Choose class…</option>
          {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button className="btn-gold w-full" disabled={!one.name.trim() || !one.classId} onClick={async () => {
          const { error } = await supabase().from('students').insert({ school_id: school.id, full_name: one.name.trim(), phone_guardian: one.phone.trim() || null, class_id: one.classId });
          say(!error, error ? error.message : `Added ${one.name.trim()}.`);
          if (!error) setOne({ name: '', phone: '', classId: '' });
          void reload();
        }}>Add student</button>
      </div>
      <p className="text-center text-sm text-slate-600">{students.length} students in total{students[0] ? ` (e.g. ${students[0].full_name}, ${className(students[0].class_id)})` : ''}</p>
    </div>
  );
}

function UsersTab({ users, say, reload }: { users: Profile[]; say: Say; reload: () => Promise<void> }) {
  const [f, setF] = useState({ name: '', email: '', password: '', role: 'bursar' as Role, phone: '' });
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <h2 className="text-lg font-bold">Create staff login</h2>
        <input className="input" placeholder="Full name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <input className="input" type="email" placeholder="Email (used to sign in)" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <input className="input" type="text" placeholder="Temporary password (8+ characters)" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        <select className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{ROLES.map((r) => <option key={r}>{r}</option>)}</select>
        <button className="btn-primary w-full" disabled={busy || !f.name.trim() || !f.email.trim() || f.password.length < 8} onClick={async () => {
          setBusy(true);
          const { data: { session } } = await supabase().auth.getSession();
          const res = await fetch('/api/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.access_token ?? ''}` },
            body: JSON.stringify(f),
          });
          const j = await res.json().catch(() => ({}));
          setBusy(false);
          say(res.ok, res.ok ? `Created ${f.name} (${f.role}).` : j.error ?? 'Failed.');
          if (res.ok) { setF({ name: '', email: '', password: '', role: 'bursar', phone: '' }); void reload(); }
        }}>{busy ? 'Creating…' : 'Create login'}</button>
      </div>
      <div className="card">
        <ul className="divide-y">{users.map((u) => <li key={u.id} className="flex justify-between py-2"><span className="font-semibold">{u.name}</span><span className="capitalize text-slate-600">{u.role}</span></li>)}</ul>
      </div>
    </div>
  );
}
