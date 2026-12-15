begin;

create schema if not exists extensions;
create extension if not exists postgis with schema extensions;

-- Do not move an existing PostGIS installation or modify objects that depend on it.
do $$
declare
  postgis_schema text;
begin
  select n.nspname into postgis_schema
  from pg_catalog.pg_extension e
  join pg_catalog.pg_namespace n on n.oid = e.extnamespace
  where e.extname = 'postgis';
  if postgis_schema is distinct from 'extensions' then
    raise exception 'Dispatch expects PostGIS in extensions, but it is installed in %. Review existing dependencies before adapting the migration.', postgis_schema;
  end if;
end;
$$;

grant usage on schema extensions to service_role;

create schema dispatch_private;
revoke all on schema dispatch_private from public, anon, authenticated;
grant usage on schema dispatch_private to authenticated, service_role;

create type public.background_check_status as enum ('none', 'pending', 'verified');
create type public.license_review_status as enum ('pending', 'not_required', 'verified');
create type public.membership_status as enum ('free', 'active', 'past_due', 'canceled');
create type public.membership_tier as enum ('free', 'pro', 'pro_website');
create type public.job_status as enum (
  'searching', 'requested_slot', 'scheduled', 'matched', 'on_the_way', 'arrived', 'working', 'completed', 'canceled'
);
create type public.job_offer_status as enum ('pending', 'accepted', 'declined', 'expired');

-- Keep this list in sync with src/data/menu.ts; CI checks the lists against each other.
create function dispatch_private.valid_menu_categories(categories text[])
returns boolean
language sql immutable strict
set search_path = ''
as $$
  select
    coalesce(pg_catalog.array_ndims(categories), 1) = 1
    and categories <@ array[
      'drywall-patching', 'doors', 'trim-carpentry', 'general-repairs', 'furniture-assembly', 'exterior'
    ]::text[]
    and pg_catalog.cardinality(categories) = (select count(distinct value) from pg_catalog.unnest(categories) as c(value));
$$;

create table public.pros (
  id uuid primary key default gen_random_uuid(),
  user_id uuid unique references auth.users (id) on delete set null,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  full_name text not null check (length(btrim(full_name)) > 0),
  business_name text not null check (length(btrim(business_name)) > 0),
  phone text not null unique check (phone ~ '^\+[1-9][0-9]{7,14}$'),
  email text not null unique check (email = lower(btrim(email)) and email like '%_@_%'),
  approved boolean not null default false,
  is_active boolean not null default false,
  base_lat double precision,
  base_lng double precision,
  base_location extensions.geography(Point, 4326) generated always as (
    extensions.st_setsrid(extensions.st_makepoint(base_lng, base_lat), 4326)::extensions.geography
  ) stored,
  service_radius_miles smallint not null default 15 check (service_radius_miles between 1 and 50),
  city text not null,
  state text not null check (state ~ '^[A-Z]{2}$'),
  zip_code text not null check (zip_code ~ '^[0-9]{5}$'),
  last_active_at timestamptz,
  approved_categories text[] not null default '{}' check (dispatch_private.valid_menu_categories(approved_categories)),
  license_state text check (license_state ~ '^[A-Z]{2}$'),
  license_number text,
  license_review_status public.license_review_status not null default 'pending',
  insurance_coi_url text,
  insurance_verified_at timestamptz,
  insurance_expires_at date,
  background_check_status public.background_check_status not null default 'none',
  rating_avg numeric(3, 2) not null default 5.00 check (rating_avg between 1 and 5),
  review_count integer not null default 0 check (review_count >= 0),
  stripe_connect_account_id text unique,
  stripe_connect_onboarded boolean not null default false,
  stripe_customer_id text unique,
  membership_status public.membership_status not null default 'free',
  membership_tier public.membership_tier not null default 'free',
  referral_code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  referred_by_pro_id uuid references public.pros (id) on delete set null,
  created_at timestamptz not null default now(),
  check ((base_lat is null and base_lng is null)
     or (base_lat is not null and base_lng is not null and base_lat between -90 and 90 and base_lng between -180 and 180)),
  check (license_review_status <> 'verified' or (license_state is not null and nullif(btrim(license_number), '') is not null)),
  check (referred_by_pro_id is distinct from id)
);

create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  customer_name text not null check (length(btrim(customer_name)) > 0),
  customer_phone text not null check (length(btrim(customer_phone)) > 0),
  customer_email text not null check (customer_email like '%_@_%'),
  service_address text not null check (length(btrim(service_address)) > 0),
  job_lat double precision,
  job_lng double precision,
  job_location extensions.geography(Point, 4326) generated always as (
    extensions.st_setsrid(extensions.st_makepoint(job_lng, job_lat), 4326)::extensions.geography
  ) stored,
  zip_code text not null check (zip_code ~ '^[0-9]{5}$'),
  required_categories text[] not null check (
    cardinality(required_categories) > 0 and dispatch_private.valid_menu_categories(required_categories)
  ),
  menu_items_json jsonb not null check (
    jsonb_typeof(menu_items_json) = 'array' and menu_items_json <> '[]'::jsonb
  ),
  subtotal_cents integer not null check (subtotal_cents >= 0),
  customer_booking_fee_cents integer not null default 0 check (customer_booking_fee_cents >= 0),
  platform_pro_fee_cents integer not null default 0 check (platform_pro_fee_cents between 0 and subtotal_cents),
  total_cents integer not null check (total_cents = subtotal_cents::bigint + customer_booking_fee_cents),
  stripe_payment_intent_id text unique,
  status public.job_status not null default 'requested_slot',
  scheduled_for timestamptz,
  assigned_pro_id uuid references public.pros (id),
  created_at timestamptz not null default now(),
  check ((job_lat is null and job_lng is null)
     or (job_lat is not null and job_lng is not null and job_lat between -90 and 90 and job_lng between -180 and 180)),
  check (status <> 'searching' or (job_lat is not null and assigned_pro_id is null)),
  check (status not in ('matched', 'on_the_way', 'arrived', 'working') or assigned_pro_id is not null)
);

create table public.job_offers (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.jobs (id) on delete cascade,
  pro_id uuid not null references public.pros (id),
  status public.job_offer_status not null default 'pending',
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null check (expires_at > sent_at),
  responded_at timestamptz,
  unique (job_id, pro_id)
);

create index pros_dispatch_location_idx on public.pros using gist (base_location) where approved and is_active;
create index pros_approved_categories_idx on public.pros using gin (approved_categories) where approved and is_active;
create index pros_referred_by_idx on public.pros (referred_by_pro_id) where referred_by_pro_id is not null;
create index jobs_assigned_pro_idx on public.jobs (assigned_pro_id) where assigned_pro_id is not null;
create unique index jobs_one_busy_per_pro on public.jobs (assigned_pro_id)
  where status in ('matched', 'on_the_way', 'arrived', 'working');
create index job_offers_pro_idx on public.job_offers (pro_id, status, expires_at);
create unique index job_offers_one_accepted_per_job on public.job_offers (job_id) where status = 'accepted';

create table dispatch_private.admin_users (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create function dispatch_private.is_admin()
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (select 1 from dispatch_private.admin_users where user_id = (select auth.uid()));
$$;

revoke all on table dispatch_private.admin_users from public, anon, authenticated, service_role;
grant select, insert, delete on table dispatch_private.admin_users to service_role;
revoke all on function dispatch_private.is_admin() from public, anon, authenticated, service_role;
grant execute on function dispatch_private.is_admin() to authenticated;
revoke all on function dispatch_private.valid_menu_categories(text[]) from public, anon, authenticated, service_role;
grant execute on function dispatch_private.valid_menu_categories(text[]) to service_role;

alter table public.pros enable row level security;
alter table public.jobs enable row level security;
alter table public.job_offers enable row level security;
revoke all on table public.pros, public.jobs, public.job_offers from public, anon, authenticated, service_role;
grant select on table public.pros, public.jobs, public.job_offers to authenticated;
grant select, insert, update, delete on table public.pros, public.jobs, public.job_offers to service_role;

create policy read_own_pro_or_admin on public.pros for select to authenticated
  using (user_id = (select auth.uid()) or (select dispatch_private.is_admin()));
create policy read_assigned_jobs_or_admin on public.jobs for select to authenticated
  using (
    (select dispatch_private.is_admin())
    or assigned_pro_id in (select id from public.pros where user_id = (select auth.uid()))
  );
create policy read_own_offers_or_admin on public.job_offers for select to authenticated
  using (
    (select dispatch_private.is_admin())
    or pro_id in (select id from public.pros where user_id = (select auth.uid()))
  );

commit;
