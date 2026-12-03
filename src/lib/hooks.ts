'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { useLiveQuery } from 'dexie-react-hooks';
import type { Profile, Role } from '@/core/types';
import type { SyncState } from '@/core/sync-engine';
import { db } from './db';
import { syncEngine } from './sync-adapters';

const SERVER_STATE: SyncState = {
  online: false, syncing: false, pending: 0, blocked: 0, lastSyncAt: null, lastError: null, needsLogin: false,
};

/** Live sync state (online?, syncing?, last error). Counts for the badge come from Dexie for instant updates. */
export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (cb) => syncEngine.subscribe(cb),
    () => syncEngine.getState(),
    () => SERVER_STATE,
  );
}

/** Live queue counts straight from IndexedDB: the badge changes the instant a payment is saved. */
export function useQueueCounts(): { pending: number; blocked: number } {
  return (
    useLiveQuery(async () => ({
      pending: await db.sync_queue.where('status').equals('pending').count(),
      blocked: await db.sync_queue.where('status').equals('blocked').count(),
    })) ?? { pending: 0, blocked: 0 }
  );
}

/** undefined = still loading, null = not signed in. */
export function useProfile(): Profile | null | undefined {
  return useLiveQuery(async () => ((await db.meta.get('profile'))?.value as Profile | undefined) ?? null);
}

/**
 * Redirects to /login when signed out and starts the background sync engine once signed in.
 * `roles` restricts a page; users with the wrong role are sent to their own home.
 */
export function useGuard(roles?: Role[]): Profile | null {
  const router = useRouter();
  const profile = useProfile();
  const rolesKey = roles?.join(',') ?? ''; // stable dependency (callers pass a fresh array literal each render)
  useEffect(() => {
    if (profile === null) router.replace('/login');
    else if (profile) {
      syncEngine.start(); // idempotent
      const allowed = rolesKey ? rolesKey.split(',') : null;
      if (allowed && !allowed.includes(profile.role)) router.replace(profile.role === 'principal' ? '/principal' : '/');
    }
  }, [profile, router, rolesKey]);
  if (!profile) return null;
  if (roles && !roles.includes(profile.role)) return null;
  return profile;
}

export function useOnline(): boolean {
  return useSyncState().online;
}
