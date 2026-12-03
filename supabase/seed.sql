-- Demo data for a first test. Run AFTER schema.sql.
-- 1) Run this file.  2) In Supabase -> Authentication -> Users, create your admin user (email + password).
-- 3) Copy that user's UUID into the last statement below and run it. Then log in and create the
--    bursar / principal accounts from the Admin page.

insert into schools (id, name, address, phone, current_year, current_term)
values ('00000000-0000-0000-0000-0000000000a1', 'Demo Secondary School', 'Town Green, Kumba', '+237 676 145 414', '2026-2027', '1st Term')
on conflict (id) do nothing;

insert into classes (school_id, name, level) values
  ('00000000-0000-0000-0000-0000000000a1', 'Form 1', 1),
  ('00000000-0000-0000-0000-0000000000a1', 'Form 4 Science', 4),
  ('00000000-0000-0000-0000-0000000000a1', 'Form 5 Science', 5)
on conflict do nothing;

insert into fee_structures (school_id, class_id, academic_year, term, category, amount, due_date)
select c.school_id, c.id, '2026-2027', t.term, f.category, f.amount, null
from classes c
cross join (values ('1st Term'), ('2nd Term'), ('3rd Term')) as t(term)
cross join (values ('Tuition', 120000), ('PTA', 10000)) as f(category, amount)
where c.school_id = '00000000-0000-0000-0000-0000000000a1'
on conflict do nothing;

-- >>> Replace the UUID below with your admin user's id, then run:
-- insert into profiles (id, school_id, name, role)
-- values ('PASTE-AUTH-USER-UUID-HERE', '00000000-0000-0000-0000-0000000000a1', 'Admin', 'admin');
