'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { signIn } from '@/lib/auth';
import { useProfile } from '@/lib/hooks';
import { warmCache } from '@/lib/warm-cache';

export default function LoginPage() {
  const router = useRouter();
  const profile = useProfile();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (profile) router.replace(profile.role === 'principal' ? '/principal' : '/');
  }, [profile, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setError('You need internet to sign in the first time. After that the app works offline.');
      return;
    }
    setBusy(true);
    try {
      const p = await signIn(email, password);
      void warmCache(); // make every page available offline
      router.replace(p.role === 'principal' ? '/principal' : '/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-brand p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-3xl bg-white p-6 shadow-xl">
        <div className="text-center">
          <div className="mx-auto mb-2 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand text-2xl font-extrabold text-white ring-4 ring-gold">IF</div>
          <h1 className="text-2xl font-extrabold text-brand">Intelli-Fees</h1>
          <p className="text-slate-600">Sign in to your school</p>
        </div>
        <div>
          <label className="label" htmlFor="email">Email</label>
          <input id="email" className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label className="label" htmlFor="pw">Password</label>
          <input id="pw" className="input" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        {error && <p className="rounded-xl bg-red-100 p-3 font-semibold text-red-900" role="alert">{error}</p>}
        <button className="btn-primary w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </main>
  );
}
