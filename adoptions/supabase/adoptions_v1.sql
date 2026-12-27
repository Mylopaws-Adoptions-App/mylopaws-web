-- Mylopaws Adoptions. Every read and write goes through the functions below; the tables themselves are closed to browsers.
create table public.adopt_rescuers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  org text check (char_length(org) <= 80),
  blocked boolean not null default false,
  created_at timestamptz not null default now()
);
create table public.adopt_pets (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  rescuer_id uuid not null references public.adopt_rescuers(user_id) on delete cascade,
  name text not null check (char_length(name) between 1 and 40),
  species text not null check (species in ('dog','cat')),
  sex text not null check (sex in ('male','female')),
  age_months int not null check (age_months between 0 and 300),
  breed text check (char_length(breed) <= 60),
  size text check (size in ('small','medium','large')),
  city text not null check (char_length(city) between 2 and 60),
  area text check (char_length(area) <= 60),
  vaccinated text not null default 'unsure' check (vaccinated in ('yes','no','unsure')),
  dewormed text not null default 'unsure' check (dewormed in ('yes','no','unsure')),
  sterilised text not null default 'unsure' check (sterilised in ('yes','no','unsure')),
  kids text not null default 'unsure' check (kids in ('yes','no','unsure')),
  dogs text not null default 'unsure' check (dogs in ('yes','no','unsure')),
  cats text not null default 'unsure' check (cats in ('yes','no','unsure')),
  health_note text check (char_length(health_note) <= 300),
  traits text[] not null default '{}' check (cardinality(traits) <= 5),
  headline text not null check (char_length(headline) between 3 and 120),
  story text not null check (char_length(story) between 20 and 1500),
  photos text[] not null check (cardinality(photos) between 1 and 5),
  status text not null default 'available' check (status in ('available','on_hold','adopted')),
  listed text not null default 'pending' check (listed in ('pending','approved','declined','blocked')),
  adopted_on date,
  views int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index adopt_pets_rescuer on public.adopt_pets (rescuer_id);
create index adopt_pets_public on public.adopt_pets (created_at desc) where listed = 'approved' and status = 'available';
create table public.adopt_enquiries (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.adopt_pets(id) on delete cascade,
  name text not null check (char_length(name) between 2 and 60),
  phone text not null check (phone ~ '^\+91[6-9][0-9]{9}$'),
  area text check (char_length(area) <= 80),
  answers jsonb not null,
  offers_ok boolean not null default false,
  created_at timestamptz not null default now()
);
create index adopt_enquiries_pet on public.adopt_enquiries (pet_id, created_at desc);
create table public.adopt_reports (
  id uuid primary key default gen_random_uuid(),
  pet_id uuid not null references public.adopt_pets(id) on delete cascade,
  reason text not null check (reason in ('selling','breeding','stolen','cruelty','fake','other')),
  note text check (char_length(note) <= 500),
  resolved boolean not null default false,
  created_at timestamptz not null default now()
);
create index adopt_reports_pet on public.adopt_reports (pet_id) where not resolved;
create table public.adopt_hits (key text, day date not null default current_date, hits int not null default 1, primary key (key, day));

alter table public.adopt_rescuers enable row level security;
alter table public.adopt_pets enable row level security;
alter table public.adopt_enquiries enable row level security;
alter table public.adopt_reports enable row level security;
alter table public.adopt_hits enable row level security;
revoke all on public.adopt_rescuers, public.adopt_pets, public.adopt_enquiries, public.adopt_reports, public.adopt_hits from anon, authenticated;

-- One visitor's daily allowance. The address is stored only as a one-way code that changes every day.
create function public.adopt_allow(p_what text, p_max int) returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare h json := nullif(current_setting('request.headers', true), '')::json; ip text; n int;
begin
  ip := coalesce(h->>'cf-connecting-ip', split_part(h->>'x-forwarded-for', ',', 1), 'none');
  insert into adopt_hits(key) values (p_what || ':' || md5(ip || current_date::text || 'mylopaws-adoptions'))
    on conflict (key, day) do update set hits = adopt_hits.hits + 1 returning hits into n;
  return n <= p_max;
end $$;

create function public.adopt_card(p adopt_pets) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select to_jsonb(p) - array['rescuer_id','listed','views','created_at'] || jsonb_build_object('listed_ok', p.listed = 'approved')
$$;

create function public.adopt_list(p_species text default null, p_city text default null, p_offset int default 0) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(adopt_card(x)), '[]') from (
    select p.* from adopt_pets p join adopt_rescuers r on r.user_id = p.rescuer_id and not r.blocked
    where p.listed = 'approved' and p.status = 'available'
      and (p_species is null or p.species = p_species) and (p_city is null or lower(p.city) = lower(p_city))
    order by p.created_at desc limit 24 offset greatest(0, least(coalesce(p_offset, 0), 5000))) x
$$;

create function public.adopt_pet(p_slug text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select adopt_card(p) || jsonb_build_object('id', null, 'rescuer', jsonb_build_object('name', split_part(r.name, ' ', 1), 'org', r.org, 'homed', (select count(*) from adopt_pets o where o.rescuer_id = p.rescuer_id and o.status = 'adopted')))
  from adopt_pets p join adopt_rescuers r on r.user_id = p.rescuer_id
  where p.slug = p_slug and p.listed <> 'blocked' and not r.blocked
$$;

create function public.adopt_view(p_slug text) returns void language sql security definer set search_path = public, pg_temp as $$
  update adopt_pets set views = views + 1 where slug = p_slug
$$;

create function public.adopt_enquire(p_slug text, p_name text, p_phone text, p_area text, p_answers jsonb, p_offers boolean default false) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v adopt_pets; tel text;
begin
  select p.* into v from adopt_pets p join adopt_rescuers r on r.user_id = p.rescuer_id and not r.blocked where p.slug = p_slug and p.listed <> 'blocked';
  if not found then raise exception 'NOT_FOUND'; end if;
  if v.status <> 'available' then raise exception 'NOT_AVAILABLE'; end if;
  if jsonb_typeof(p_answers) is distinct from 'object' or length(p_answers::text) > 2000 then raise exception 'BAD_ANSWERS'; end if;
  if not adopt_allow('enquire', 8) then raise exception 'TOO_MANY'; end if;
  select phone into tel from auth.users where id = v.rescuer_id;
  if coalesce(tel, '') = '' then raise exception 'NOT_FOUND'; end if;
  -- the same person asking again about the same pet updates their answers
  delete from adopt_enquiries where pet_id = v.id and phone = p_phone;
  insert into adopt_enquiries(pet_id, name, phone, area, answers, offers_ok) values (v.id, btrim(p_name), p_phone, nullif(btrim(p_area), ''), p_answers, coalesce(p_offers, false));
  return jsonb_build_object('whatsapp', regexp_replace(tel, '\D', '', 'g'));
end $$;

create function public.adopt_report(p_slug text, p_reason text, p_note text default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare v uuid;
begin
  select id into v from adopt_pets where slug = p_slug;
  if v is null then raise exception 'NOT_FOUND'; end if;
  if not adopt_allow('report', 5) then raise exception 'TOO_MANY'; end if;
  insert into adopt_reports(pet_id, reason, note) values (v, p_reason, nullif(btrim(p_note), ''));
end $$;

-- ---------- rescuer ----------
create function public.adopt_me() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'rescuer', (select jsonb_build_object('name', name, 'org', org, 'blocked', blocked) from adopt_rescuers where user_id = auth.uid()),
    'pets', coalesce((select jsonb_agg(to_jsonb(p) - 'rescuer_id' || jsonb_build_object('enquiries', (select count(*) from adopt_enquiries e where e.pet_id = p.id)) order by p.created_at desc) from adopt_pets p where p.rescuer_id = auth.uid()), '[]'))
$$;

create function public.adopt_save_me(p_name text, p_org text default null) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'SIGN_IN'; end if;
  insert into adopt_rescuers(user_id, name, org) values (auth.uid(), btrim(p_name), nullif(btrim(p_org), ''))
    on conflict (user_id) do update set name = excluded.name, org = excluded.org;
end $$;

create function public.adopt_save_pet(p jsonb, p_id uuid default null) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare n adopt_pets; o adopt_pets; me adopt_rescuers; f text;
begin
  select * into me from adopt_rescuers where user_id = auth.uid();
  if not found then raise exception 'SIGN_IN'; end if;
  if me.blocked then raise exception 'BLOCKED'; end if;
  if p_id is not null then
    select * into o from adopt_pets where id = p_id and rescuer_id = auth.uid() for update;
    if not found then raise exception 'NOT_FOUND'; end if;
  elsif (select count(*) from adopt_pets where rescuer_id = auth.uid() and status <> 'adopted') >= 60 then raise exception 'LIMIT';
  end if;
  n.name := btrim(p->>'name'); n.species := p->>'species'; n.sex := p->>'sex'; n.age_months := (p->>'age_months')::int;
  n.breed := nullif(btrim(p->>'breed'), ''); n.size := nullif(p->>'size', ''); n.city := 'Bengaluru'; -- Bengaluru only for now
  n.area := nullif(btrim(p->>'area'), '');
  n.vaccinated := coalesce(p->>'vaccinated', 'unsure'); n.dewormed := coalesce(p->>'dewormed', 'unsure'); n.sterilised := coalesce(p->>'sterilised', 'unsure');
  n.kids := coalesce(p->>'kids', 'unsure'); n.dogs := coalesce(p->>'dogs', 'unsure'); n.cats := coalesce(p->>'cats', 'unsure');
  n.health_note := nullif(btrim(p->>'health_note'), ''); n.headline := btrim(p->>'headline'); n.story := btrim(p->>'story');
  n.traits := array(select jsonb_array_elements_text(coalesce(p->'traits', '[]')));
  n.photos := array(select jsonb_array_elements_text(coalesce(p->'photos', '[]')));
  foreach f in array n.photos loop
    if f !~ ('^' || auth.uid()::text || '/[0-9a-f-]{36}\.jpg$') then raise exception 'BAD_PHOTO'; end if;
  end loop;
  if p_id is null then
    insert into adopt_pets(slug, rescuer_id, name, species, sex, age_months, breed, size, city, area, vaccinated, dewormed, sterilised, kids, dogs, cats, health_note, traits, headline, story, photos)
    values (coalesce(nullif(left(btrim(regexp_replace(lower(n.name), '[^a-z0-9]+', '-', 'g'), '-'), 24), ''), 'pet') || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6),
      auth.uid(), n.name, n.species, n.sex, n.age_months, n.breed, n.size, n.city, n.area, n.vaccinated, n.dewormed, n.sterilised, n.kids, n.dogs, n.cats, n.health_note, n.traits, n.headline, n.story, n.photos)
    returning * into o;
  else
    update adopt_pets set name = n.name, species = n.species, sex = n.sex, age_months = n.age_months, breed = n.breed, size = n.size, city = n.city, area = n.area,
      vaccinated = n.vaccinated, dewormed = n.dewormed, sterilised = n.sterilised, kids = n.kids, dogs = n.dogs, cats = n.cats, health_note = n.health_note, traits = n.traits,
      headline = n.headline, story = n.story, photos = n.photos, updated_at = now(),
      -- changed words or photos are checked again before they show on the public list
      listed = case when o.listed = 'approved' and (n.name, n.breed, n.health_note, n.headline, n.story, n.photos, n.city, n.area) is distinct from (o.name, o.breed, o.health_note, o.headline, o.story, o.photos, o.city, o.area) then 'pending' else o.listed end
    where id = p_id returning * into o;
  end if;
  return jsonb_build_object('id', o.id, 'slug', o.slug);
end $$;

create function public.adopt_set_status(p_id uuid, p_status text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update adopt_pets set status = p_status, updated_at = now(), adopted_on = case when p_status = 'adopted' then coalesce(adopted_on, (now() at time zone 'Asia/Kolkata')::date) end
    where id = p_id and rescuer_id = auth.uid();
  if not found then raise exception 'NOT_FOUND'; end if;
end $$;

create function public.adopt_delete_pet(p_id uuid) returns text[] language plpgsql security definer set search_path = public, pg_temp as $$
declare f text[];
begin
  delete from adopt_pets where id = p_id and rescuer_id = auth.uid() returning photos into f;
  if not found then raise exception 'NOT_FOUND'; end if;
  return f;
end $$;

create function public.adopt_enquiries_for(p_id uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.name, 'phone', e.phone, 'area', e.area, 'answers', e.answers, 'created_at', e.created_at) order by e.created_at desc), '[]')
  from adopt_enquiries e join adopt_pets p on p.id = e.pet_id where p.id = p_id and p.rescuer_id = auth.uid()
$$;

-- ---------- Ops (admins) ----------
create function public.adopt_admin_list() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'ADMIN_ONLY'; end if;
  return coalesce((select jsonb_agg(x.j order by x.reports desc, x.pend desc, x.at desc) from (
    select to_jsonb(p) || jsonb_build_object('rescuer', r.name, 'org', r.org, 'rescuer_phone', u.phone, 'rescuer_blocked', r.blocked,
      'enquiries', (select count(*) from adopt_enquiries e where e.pet_id = p.id),
      'reports', (select coalesce(jsonb_agg(jsonb_build_object('reason', t.reason, 'note', t.note, 'at', t.created_at)), '[]') from adopt_reports t where t.pet_id = p.id and not t.resolved)) j,
      (select count(*) from adopt_reports t where t.pet_id = p.id and not t.resolved) reports, (p.listed = 'pending')::int pend, p.updated_at at
    from adopt_pets p join adopt_rescuers r on r.user_id = p.rescuer_id join auth.users u on u.id = r.user_id
    order by 2 desc, 3 desc, 4 desc limit 200) x), '[]');
end $$;

create function public.adopt_review(p_id uuid, p_decision text) returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not is_admin() then raise exception 'ADMIN_ONLY'; end if;
  if p_decision not in ('approved','declined','blocked') then raise exception 'BAD_DECISION'; end if;
  update adopt_pets set listed = p_decision where id = p_id;
  if not found then raise exception 'NOT_FOUND'; end if;
  update adopt_reports set resolved = true where pet_id = p_id and not resolved;
end $$;

-- ---------- who may call what ----------
do $$ declare f record; begin
  for f in select p.oid::regprocedure s, p.proname n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace where ns.nspname = 'public' and p.proname like 'adopt\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.s);
    if f.n in ('adopt_list','adopt_pet','adopt_view','adopt_enquire','adopt_report') then execute format('grant execute on function %s to anon, authenticated', f.s);
    elsif f.n not in ('adopt_allow','adopt_card') then execute format('grant execute on function %s to authenticated', f.s); end if;
  end loop;
end $$;

-- ---------- photos: public to view, own folder to write, JPEG only ----------
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values ('adopt-photos', 'adopt-photos', true, 3145728, array['image/jpeg']);
create function public.adopt_photo_quota_ok() returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select count(*) < 300 from storage.objects where bucket_id = 'adopt-photos' and (storage.foldername(name))[1] = auth.uid()::text
$$;
revoke all on function public.adopt_photo_quota_ok() from public, anon;
grant execute on function public.adopt_photo_quota_ok() to authenticated;
create policy adopt_photos_sel on storage.objects for select to authenticated using (bucket_id = 'adopt-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy adopt_photos_ins on storage.objects for insert to authenticated with check (bucket_id = 'adopt-photos' and (storage.foldername(name))[1] = (select auth.uid())::text and public.adopt_photo_quota_ok());
create policy adopt_photos_del on storage.objects for delete to authenticated using (bucket_id = 'adopt-photos' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ---------- tidy up: requests after 180 days, visitor counters after 2 days ----------
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('adopt-tidy', '40 21 * * *', $c$ delete from public.adopt_enquiries where created_at < now() - interval '180 days'; delete from public.adopt_hits where day < current_date - 2; $c$);
  end if;
end $$;
