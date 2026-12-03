import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

const ROLES = ['principal', 'bursar', 'cashier', 'admin'];

/**
 * Creates a staff login. Needs the service-role key, so it must run on the server.
 * The caller proves they are an admin with their own Supabase access token.
 */
export async function POST(req: Request) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!service) return NextResponse.json({ error: 'Server is missing SUPABASE_SERVICE_ROLE_KEY.' }, { status: 500 });

  const token = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });

  const caller = createClient(url, anon, { global: { headers: { Authorization: `Bearer ${token}` } } });
  const { data: u, error: uErr } = await caller.auth.getUser(token);
  if (uErr || !u.user) return NextResponse.json({ error: 'Invalid session.' }, { status: 401 });
  const { data: me } = await caller.from('profiles').select('role,school_id,active').eq('id', u.user.id).maybeSingle();
  if (!me || me.role !== 'admin' || !me.active) return NextResponse.json({ error: 'Admins only.' }, { status: 403 });

  const body = (await req.json().catch(() => null)) as { email?: string; password?: string; name?: string; role?: string; phone?: string } | null;
  const email = body?.email?.trim().toLowerCase();
  const name = body?.name?.trim();
  if (!email || !name || !body?.password || body.password.length < 8 || !body.role || !ROLES.includes(body.role)) {
    return NextResponse.json({ error: 'Email, name, role and a password of 8+ characters are required.' }, { status: 400 });
  }

  const admin = createClient(url, service, { auth: { persistSession: false } });
  const { data: created, error: cErr } = await admin.auth.admin.createUser({ email, password: body.password, email_confirm: true });
  if (cErr || !created.user) return NextResponse.json({ error: cErr?.message ?? 'Could not create user.' }, { status: 400 });

  const { error: pErr } = await admin.from('profiles').insert({
    id: created.user.id,
    school_id: me.school_id, // a new user always joins the ADMIN's own school
    name,
    role: body.role,
    phone: body.phone?.trim() || null,
  });
  if (pErr) {
    await admin.auth.admin.deleteUser(created.user.id); // don't leave a login without a profile
    return NextResponse.json({ error: pErr.message }, { status: 400 });
  }
  return NextResponse.json({ ok: true, id: created.user.id });
}
