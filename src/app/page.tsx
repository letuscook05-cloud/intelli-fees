'use client';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import BursarApp from '@/components/BursarApp';
import { useGuard } from '@/lib/hooks';

export default function Home() {
  const profile = useGuard();
  const router = useRouter();
  useEffect(() => {
    if (profile?.role === 'principal') router.replace('/principal');
  }, [profile, router]);

  if (!profile || profile.role === 'principal') return <p className="p-8 text-center text-slate-600">Loading…</p>;
  return <BursarApp profile={profile} />;
}
