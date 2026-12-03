-- =====================================================================
-- Intelli-Fees  |  Supabase schema (Stage 1)
-- Run once in: Supabase dashboard -> SQL Editor.  Safe to read top to bottom.
--
-- Design rules
--  * Multi-school from day one: every table has school_id; RLS isolates schools.
--  * Payments are APPEND-ONLY. No update/delete is granted to anyone, and
--    corrections are made with a reversal row (reason + principal approval).
--  * Every insert/update is written to audit_log by a trigger (who, when, what).
--  * Devices push with an idempotency key (offline_id) so retries never duplicate.
--  * (sync_queue lives only on the device, in IndexedDB. It has no server table.)
-- =====================================================================

create extension if not exists pgcrypto;

-- ---------- core tables ----------------------------------------------
create table if not exists schools (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  address       text,
  phone         text,
  current_year  text not null default '2026-2027',      -- academic year label
  current_term  text not null default '1st Term'
                check (current_term in ('1st Term','2nd Term','3rd Term')),
  created_at    timestamptz not null default now()
);

create table if not exists profiles (                    -- "users" in the spec
  id          uuid primary key references auth.users(id) on delete cascade,
  school_id   uuid not null references schools(id),
  name        text not null,
  role        text not null check (role in ('principal','bursar','cashier','admin')),
  phone       text,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Helper functions used by RLS. SECURITY DEFINER so they can read profiles without recursion.
create or replace function public.my_school() returns uuid
  language sql stable security definer set search_path = public as
  $$ select school_id from profiles where id = auth.uid() and active $$;

create or replace function public.my_role() returns text
  language sql stable security definer set search_path = public as
  $$ select role from profiles where id = auth.uid() and active $$;

create table if not exists classes (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references schools(id),
  name       text not null,                              -- e.g. "Form 4 Science"
  level      int,
  unique (school_id, name)
);

create table if not exists students (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references schools(id),
  full_name       text not null,
  phone_guardian  text,
  class_id        uuid not null references classes(id),
  status          text not null default 'active' check (status in ('active','left')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists students_pull_idx on students (school_id, updated_at, id);

create table if not exists fee_structures (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references schools(id),
  class_id       uuid not null references classes(id),
  academic_year  text not null,
  term           text not null check (term in ('1st Term','2nd Term','3rd Term')),
  category       text not null,                          -- Tuition / PTA / Uniform
  amount         integer not null check (amount >= 0),   -- FCFA
  due_date       date,
  updated_at     timestamptz not null default now(),
  unique (school_id, class_id, academic_year, term, category)
);
create index if not exists fee_pull_idx on fee_structures (school_id, updated_at, id);

-- ---------- receipt-number blocks ------------------------------------
-- A device claims a range while online; ranges never overlap => offline numbers never collide.
create table if not exists receipt_counters (
  school_id uuid not null references schools(id),
  year      int  not null,
  last_no   int  not null default 0,
  primary key (school_id, year)
);
create table if not exists receipt_blocks (
  id          bigint generated always as identity primary key,
  school_id   uuid not null references schools(id),
  year        int  not null,
  device_id   text not null,
  start_no    int  not null,
  end_no      int  not null,
  claimed_by  uuid references profiles(id),
  claimed_at  timestamptz not null default now()
);

-- ---------- payments (append-only) ------------------------------------
create table if not exists payments (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references schools(id),
  offline_id     text not null,                          -- idempotency key from the device
  student_id     uuid not null references students(id),
  amount         integer not null check (amount > 0),    -- FCFA
  method         text not null check (method in ('Cash','MoMo','OM','Bank')),
  reference      text,                                   -- MoMo/OM txn id or bank slip no.
  receipt_no     text not null,
  academic_year  text not null,
  term           text not null check (term in ('1st Term','2nd Term','3rd Term')),
  balance_after  integer,
  bursar_id      uuid not null references profiles(id),
  bursar_name    text,
  device_id      text not null,
  created_at     timestamptz not null,                   -- device clock (when the money was taken)
  synced_at      timestamptz not null default now(),     -- server clock (used for pull cursors)
  unique (school_id, offline_id),
  unique (school_id, receipt_no),
  -- Mandatory reference for everything except Cash (so MoMo/OM/Bank can be reconciled).
  check (method = 'Cash' or length(trim(coalesce(reference, ''))) > 0)
);
create index if not exists payments_pull_idx on payments (school_id, synced_at, id);
create index if not exists payments_student_idx on payments (student_id);

-- ---------- reversals (the only way to correct a payment) --------------
create table if not exists reversals (
  id                  uuid primary key default gen_random_uuid(),
  school_id           uuid not null references schools(id),
  offline_id          text not null,
  payment_offline_id  text not null,
  reason              text not null check (length(trim(reason)) >= 3),
  requested_by        uuid not null references profiles(id),
  device_id           text not null,
  status              text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by          uuid references profiles(id),
  decided_at          timestamptz,
  created_at          timestamptz not null,
  updated_at          timestamptz not null default now(),
  unique (school_id, offline_id),
  foreign key (school_id, payment_offline_id) references payments (school_id, offline_id)
);
-- One live (pending/approved) reversal per payment.
create unique index if not exists reversals_one_live
  on reversals (school_id, payment_offline_id) where status in ('pending','approved');
create index if not exists reversals_pull_idx on reversals (school_id, updated_at, id);

create table if not exists expenses (
  id                 uuid primary key default gen_random_uuid(),
  school_id          uuid not null references schools(id),
  title              text not null,
  amount             integer not null check (amount > 0),
  category           text,
  approved_by        uuid references profiles(id),
  receipt_photo_url  text,
  created_by         uuid references profiles(id),
  created_at         timestamptz not null default now()
);

create table if not exists audit_log (
  id          bigint generated always as identity primary key,
  school_id   uuid,
  actor       uuid,
  actor_role  text,
  action      text not null,          -- INSERT / UPDATE / DELETE
  entity      text not null,          -- table name
  entity_id   text,
  detail      jsonb,
  at          timestamptz not null default now()
);
create index if not exists audit_school_at on audit_log (school_id, at desc);

-- ---------- triggers ---------------------------------------------------
create or replace function public.touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at := clock_timestamp(); return new; end $$;

drop trigger if exists trg_students_touch on students;
create trigger trg_students_touch before insert or update on students
  for each row execute function touch_updated_at();
drop trigger if exists trg_fees_touch on fee_structures;
create trigger trg_fees_touch before insert or update on fee_structures
  for each row execute function touch_updated_at();
drop trigger if exists trg_reversals_touch on reversals;
create trigger trg_reversals_touch before insert or update on reversals
  for each row execute function touch_updated_at();

-- Payments get their server timestamp from clock_timestamp() so cursors order by real commit-ish time.
create or replace function public.payments_stamp() returns trigger language plpgsql as $$
begin new.synced_at := clock_timestamp(); return new; end $$;
drop trigger if exists trg_payments_stamp on payments;
create trigger trg_payments_stamp before insert on payments
  for each row execute function payments_stamp();

-- Reversal rules: a principal's own request is approved at once; anyone else's starts pending.
-- Only principal/admin may decide, and a decision can only change status + decision fields, once.
create or replace function public.reversals_guard() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if my_role() = 'principal' then
      new.status := 'approved'; new.decided_by := auth.uid(); new.decided_at := now();
    else
      new.status := 'pending'; new.decided_by := null; new.decided_at := null;
    end if;
  else
    if my_role() not in ('principal','admin') then
      raise exception 'Only the principal can decide a reversal' using errcode = '42501';
    end if;
    if old.status <> 'pending' then
      raise exception 'Reversal already decided';
    end if;
    if (new.school_id, new.offline_id, new.payment_offline_id, new.reason, new.requested_by, new.device_id, new.created_at)
       is distinct from
       (old.school_id, old.offline_id, old.payment_offline_id, old.reason, old.requested_by, old.device_id, old.created_at) then
      raise exception 'Reversal fields are immutable';
    end if;
    new.decided_by := auth.uid(); new.decided_at := now();
  end if;
  return new;
end $$;
drop trigger if exists trg_reversals_guard on reversals;
create trigger trg_reversals_guard before insert or update on reversals
  for each row execute function reversals_guard();

-- Audit trail: who / when / what, for every write to the money-relevant tables.
create or replace function public.audit_row() returns trigger
  language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  if tg_op = 'DELETE' then r := to_jsonb(old); else r := to_jsonb(new); end if;
  insert into audit_log (school_id, actor, actor_role, action, entity, entity_id, detail)
  values ((r->>'school_id')::uuid, auth.uid(), my_role(), tg_op, tg_table_name, r->>'id', r);
  return null;
end $$;
do $$
declare t text;
begin
  foreach t in array array['payments','reversals','students','fee_structures','classes','profiles','expenses'] loop
    execute format('drop trigger if exists trg_audit on %I', t);
    execute format('create trigger trg_audit after insert or update or delete on %I
                    for each row execute function audit_row()', t);
  end loop;
end $$;

-- ---------- RPCs --------------------------------------------------------
-- Atomically reserve a block of receipt numbers for one device.
create or replace function public.claim_receipt_block(p_device_id text, p_year int, p_size int default 1000)
returns table (o_start int, o_end int, o_year int)
language plpgsql security definer set search_path = public as $$
declare v_school uuid := my_school(); v_end int;
begin
  if v_school is null or my_role() not in ('bursar','cashier','admin') then
    raise exception 'Not allowed to claim receipt numbers' using errcode = '42501';
  end if;
  if p_size < 1 or p_size > 5000 then raise exception 'Bad block size'; end if;

  insert into receipt_counters (school_id, year, last_no) values (v_school, p_year, p_size)
  on conflict (school_id, year) do update set last_no = receipt_counters.last_no + p_size
  returning last_no into v_end;

  insert into receipt_blocks (school_id, year, device_id, start_no, end_no, claimed_by)
  values (v_school, p_year, p_device_id, v_end - p_size + 1, v_end, auth.uid());

  return query select v_end - p_size + 1, v_end, p_year;
end $$;

-- Public receipt check (QR code target). Exposes only what a person holding the receipt already knows.
create or replace function public.verify_receipt(p_school uuid, p_receipt_no text)
returns table (school_name text, receipt_no text, amount int, method text, paid_at timestamptz,
               student text, term text, academic_year text, reversed boolean)
language sql stable security definer set search_path = public as $$
  select sc.name, p.receipt_no, p.amount, p.method, p.created_at,
         split_part(st.full_name, ' ', 1) || coalesce(' ' || left(nullif(split_part(st.full_name, ' ', 2), ''), 1) || '.', ''),
         p.term, p.academic_year,
         exists (select 1 from reversals r where r.school_id = p.school_id
                 and r.payment_offline_id = p.offline_id and r.status = 'approved')
  from payments p
  join schools sc on sc.id = p.school_id
  join students st on st.id = p.student_id
  where p.school_id = p_school and p.receipt_no = p_receipt_no
$$;
grant execute on function public.verify_receipt(uuid, text) to anon, authenticated;

-- ---------- Row Level Security ----------------------------------------
alter table schools          enable row level security;
alter table profiles         enable row level security;
alter table classes          enable row level security;
alter table students         enable row level security;
alter table fee_structures   enable row level security;
alter table receipt_counters enable row level security;
alter table receipt_blocks   enable row level security;
alter table payments         enable row level security;
alter table reversals        enable row level security;
alter table expenses         enable row level security;
alter table audit_log        enable row level security;

create policy schools_read   on schools for select using (id = my_school());
create policy schools_update on schools for update
  using (id = my_school() and my_role() = 'admin') with check (id = my_school());

create policy profiles_read  on profiles for select using (school_id = my_school());
create policy profiles_admin on profiles for all
  using (school_id = my_school() and my_role() = 'admin')
  with check (school_id = my_school() and my_role() = 'admin');

create policy classes_read  on classes for select using (school_id = my_school());
create policy classes_write on classes for all
  using (school_id = my_school() and my_role() = 'admin')
  with check (school_id = my_school() and my_role() = 'admin');

create policy students_read  on students for select using (school_id = my_school());
create policy students_write on students for all
  using (school_id = my_school() and my_role() = 'admin')
  with check (school_id = my_school() and my_role() = 'admin');

create policy fees_read  on fee_structures for select using (school_id = my_school());
create policy fees_write on fee_structures for all
  using (school_id = my_school() and my_role() = 'admin')
  with check (school_id = my_school() and my_role() = 'admin');

-- Payments: everyone in the school can read (balances must be correct on every device);
-- bursar/cashier/admin can INSERT as themselves; NOBODY can update or delete.
create policy payments_read on payments for select using (school_id = my_school());
create policy payments_insert on payments for insert with check (
  school_id = my_school() and my_role() in ('bursar','cashier','admin') and bursar_id = auth.uid());
revoke update, delete, truncate on payments from anon, authenticated;

create policy reversals_read on reversals for select using (school_id = my_school());
create policy reversals_insert on reversals for insert with check (
  school_id = my_school() and my_role() in ('bursar','cashier','principal','admin') and requested_by = auth.uid());
create policy reversals_decide on reversals for update
  using (school_id = my_school() and my_role() in ('principal','admin'))
  with check (school_id = my_school());
revoke delete, truncate on reversals from anon, authenticated;

create policy expenses_read  on expenses for select using (school_id = my_school() and my_role() in ('principal','admin'));
create policy expenses_write on expenses for insert with check (school_id = my_school() and my_role() in ('principal','admin'));

create policy blocks_read on receipt_blocks for select using (school_id = my_school() and my_role() in ('principal','admin'));
create policy audit_read  on audit_log for select using (school_id = my_school() and my_role() in ('principal','admin'));
revoke insert, update, delete, truncate on audit_log from anon, authenticated;

-- ---------- Realtime (principal dashboard) ------------------------------
do $$ begin
  begin alter publication supabase_realtime add table payments;  exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table reversals; exception when duplicate_object then null; end;
end $$;
