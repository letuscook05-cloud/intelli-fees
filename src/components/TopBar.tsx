'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Profile } from '@/core/types';
import { signOut } from '@/lib/auth';
import { useQueueCounts, useSyncState } from '@/lib/hooks';
import { retryBlocked } from '@/lib/sync-adapters';

/** Top-bar sync badge. Orange = money not yet on the server. Green = everything is safe in the cloud. */
export function SyncBadge() {
  const { pending, blocked } = useQueueCounts();
  const { online, syncing } = useSyncState();
  let text: string;
  let cls: string;
  if (blocked > 0) {
    text = `${blocked} Need attention`;
    cls = 'bg-red-600 text-white';
  } else if (pending > 0) {
    text = online ? `${pending} Pending${syncing ? ' - Syncing…' : ''}` : `${pending} Pending - Offline`;
    cls = 'bg-orange-500 text-white';
  } else if (!online) {
    text = 'Offline';
    cls = 'bg-slate-200 text-slate-800';
  } else {
    text = 'All Synced';
    cls = 'bg-green-600 text-white';
  }
  return (
    <button
      onClick={blocked > 0 ? () => void retryBlocked() : undefined}
      className={`rounded-full px-3 py-1.5 text-sm font-bold ${cls}`}
      aria-live="polite"
    >
      {text}
    </button>
  );
}

export function OfflineBanner() {
  const { online, needsLogin } = useSyncState();
  return (
    <>
      {!online && (
        <div className="bg-orange-100 px-4 py-3 text-center text-base font-bold text-orange-900" role="status">
          You are OFFLINE - Payments will sync when internet returns
        </div>
      )}
      {needsLogin && (
        <div className="bg-red-100 px-4 py-3 text-center text-base font-bold text-red-900">
          Session expired. Your payments are safe. Sign in again while online to sync them.
        </div>
      )}
    </>
  );
}

export function TopBar({ profile, title }: { profile: Profile; title?: string }) {
  const [menu, setMenu] = useState(false);
  const [err, setErr] = useState('');
  const router = useRouter();
  const links: { href: string; label: string }[] = [];
  if (profile.role === 'principal' || profile.role === 'admin') links.push({ href: '/principal', label: 'Principal dashboard' });
  if (profile.role !== 'principal') links.push({ href: '/', label: 'Record payments' });
  if (profile.role === 'admin') links.push({ href: '/admin', label: 'Admin' });

  return (
    <header className="no-print sticky top-0 z-20 bg-brand text-white">
      <div className="mx-auto flex max-w-2xl items-center justify-between gap-2 px-4 py-3">
        <button onClick={() => setMenu(!menu)} className="text-left" aria-label="Menu">
          <div className="text-lg font-extrabold leading-tight">{title ?? 'Intelli-Fees'}</div>
          <div className="text-xs capitalize text-green-100">{profile.name} · {profile.role} ▾</div>
        </button>
        <SyncBadge />
      </div>
      {menu && (
        <nav className="mx-auto max-w-2xl space-y-1 border-t border-white/20 px-4 py-3">
          {links.map((l) => (
            <Link key={l.href} href={l.href} onClick={() => setMenu(false)} className="block rounded-lg px-3 py-3 text-lg font-semibold hover:bg-white/10">
              {l.label}
            </Link>
          ))}
          <button
            className="block w-full rounded-lg px-3 py-3 text-left text-lg font-semibold text-gold-light hover:bg-white/10"
            onClick={async () => {
              try {
                await signOut();
                router.replace('/login');
              } catch (e) {
                setErr(e instanceof Error ? e.message : 'Could not sign out');
              }
            }}
          >
            Sign out
          </button>
          {err && <p className="rounded-lg bg-red-100 p-3 text-sm font-semibold text-red-900">{err}</p>}
        </nav>
      )}
      <OfflineBanner />
    </header>
  );
}
