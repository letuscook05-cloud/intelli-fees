/**
 * Auth with offline tolerance.
 *  - Sign-in needs internet (it must verify the password with Supabase).
 *  - After that, the profile (name, role, school) is cached in IndexedDB, and Supabase keeps the
 *    session + refresh token in localStorage. The app therefore opens and works with no internet
 *    for as long as the refresh token is valid; the token refreshes by itself when online.
 *  - Row Level Security on the server is the real gatekeeper; the cached role only decides what UI to show.
 */
import type { Profile } from '@/core/types';
import { db, getMeta, setMeta, wipeLocal } from './db';
import { ensureDeviceId, syncEngine } from './sync-adapters';
import { supabase } from './supabase';

export async function getCachedProfile(): Promise<Profile | null> {
  return (await getMeta<Profile>('profile')) ?? null;
}

export async function signIn(email: string, password: string): Promise<Profile> {
  const sb = supabase();
  const { data, error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
  if (error || !data.user) throw new Error(error?.message ?? 'Sign-in failed.');

  const { data: prof, error: pErr } = await sb
    .from('profiles')
    .select('id,school_id,name,role,phone')
    .eq('id', data.user.id)
    .maybeSingle();
  if (pErr || !prof) {
    await sb.auth.signOut();
    throw new Error('Your account is not linked to a school yet. Ask your administrator.');
  }

  // A different person signing in on this device: only allowed if nothing is waiting to sync,
  // otherwise their session could not legitimately push the previous user's payments.
  const previous = await getCachedProfile();
  if (previous && previous.id !== prof.id) {
    const waiting = await db.sync_queue.count();
    if (waiting > 0) {
      await sb.auth.signOut();
      throw new Error(`This device still has ${waiting} unsynced record(s) from ${previous.name}. They must sign in and sync first.`);
    }
    await wipeLocal();
  }
  await setMeta('profile', prof as Profile);
  await ensureDeviceId();
  syncEngine.start();
  syncEngine.notifyLocalWrite();
  return prof as Profile;
}

/** Refuses to sign out while unsynced payments exist: without a session they could never be pushed. */
export async function signOut(): Promise<void> {
  const waiting = await db.sync_queue.count();
  if (waiting > 0) {
    throw new Error(`${waiting} record(s) have not synced yet. Connect to the internet and wait for "All Synced" before signing out.`);
  }
  syncEngine.stop();
  await supabase().auth.signOut();
  await db.meta.delete('profile');
}
