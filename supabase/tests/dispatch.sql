create schema dispatch_test;
grant usage on schema dispatch_test to anon, authenticated, service_role;

create function dispatch_test.id(n integer) returns uuid language sql immutable as $$
  select lpad(n::text, 32, '0')::uuid;
$$;

create function dispatch_test.check_that(ok boolean, description text) returns void language plpgsql as $$
begin
  if ok is distinct from true then raise exception 'Failed: %', description; end if;
end;
$$;

insert into auth.users (id) values (dispatch_test.id(1)), (dispatch_test.id(2)), (dispatch_test.id(99));
insert into dispatch_private.admin_users values (dispatch_test.id(99));

insert into public.pros (
  id, user_id, slug, full_name, business_name, phone, email, approved, is_active, base_lat, base_lng,
  city, state, zip_code, approved_categories, license_review_status, insurance_coi_url,
  insurance_verified_at, insurance_expires_at, background_check_status, rating_avg, membership_status, membership_tier
)
select
  dispatch_test.id(n), case when n in (1, 2) then dispatch_test.id(n) end,
  'test-pro-' || n, 'Test Pro ' || n, 'Test Business ' || n, '+1202555' || lpad(n::text, 4, '0'),
  'pro' || n || '@example.test', n <> 5, n <> 6, case when n <> 13 then 40 end,
  case n when 2 then -73.90 when 3 then -73.99 when 4 then -73.95 when 8 then -73.40
    when 13 then null else -74 end,
  'Test City', 'NJ', '07701',
  case when n = 7 then array['drywall-patching'] else array['drywall-patching', 'doors'] end,
  case when n = 12 then 'pending' else 'not_required' end::public.license_review_status,
  case when n = 15 then null else 'private/insurance/' || n end,
  case when n <> 14 then now() - interval '1 day' end,
  (statement_timestamp() at time zone 'UTC')::date + case when n = 10 then -1 else 30 end,
  case when n = 11 then 'pending' else 'verified' end::public.background_check_status,
  case when n = 2 then 4.90 when n in (3, 4) then 4.50 else 5.00 end,
  case when n between 2 and 4 then 'active' else 'free' end::public.membership_status,
  case when n between 2 and 4 then 'pro' else 'free' end::public.membership_tier
from generate_series(1, 18) n;

update public.pros set license_review_status = 'verified', license_number = 'TEST-18', license_state = 'NJ'
where id = dispatch_test.id(18);

-- A small tolerance either side of the per-pro 15-mile radius, measured geodesically.
update public.pros p set base_lat = extensions.st_y(boundary::extensions.geometry),
  base_lng = extensions.st_x(boundary::extensions.geometry)
from (
  select n, extensions.st_project('SRID=4326;POINT(-74 40)'::extensions.geography,
    15 * 1609.344 + case when n = 16 then -0.5 else 0.5 end, radians(90)) as boundary
  from (values (16), (17)) ids(n)
) b
where p.id = dispatch_test.id(b.n);

insert into public.jobs (
  id, customer_name, customer_phone, customer_email, service_address, job_lat, job_lng, zip_code,
  required_categories, menu_items_json, subtotal_cents, customer_booking_fee_cents, total_cents, status, assigned_pro_id
)
select dispatch_test.id(n), 'Test Customer', '+12025550180', 'customer@example.test', '1 Test Rd',
  case when n <> 103 then 40 end, case when n <> 103 then -74 end, '07701',
  array['drywall-patching', 'doors'], '[{"id":"drywall-small-hole"},{"id":"door-alignment"}]', 18000, 500, 18500,
  case n when 101 then 'working' when 103 then 'requested_slot' else 'searching' end::public.job_status,
  case when n = 101 then dispatch_test.id(9) end
from generate_series(101, 109) n;

insert into public.job_offers (job_id, pro_id, status, sent_at, expires_at)
select dispatch_test.id(job), dispatch_test.id(pro), offer_status::public.job_offer_status,
  now() - interval '1 hour', now() + case when job = 102 and pro = 3 then interval '-1 minute' else interval '10 minute' end
from (values
  (102, 1, 'pending'), (102, 2, 'pending'), (102, 3, 'pending'), (102, 4, 'declined'),
  (103, 1, 'pending'), (104, 3, 'pending'),
  (105, 2, 'pending'), (106, 2, 'pending'),
  (107, 3, 'pending'), (107, 4, 'pending'),
  (108, 18, 'pending'), (109, 18, 'pending')
) offers(job, pro, offer_status);

set role service_role;
select dispatch_test.check_that(
  (select array_agg(pro_id order by rank) from public.find_eligible_pros(40, -74, array['drywall-patching','doors'])
    with ordinality as p(pro_id, distance_miles, rank))
    = array(select dispatch_test.id(n) from unnest(array[2,3,4,1,18,16]) with ordinality u(n, ord) order by ord),
  'approval, availability, all required skills, vetting, radius, workload, and stable ranking'
);
select dispatch_test.check_that(
  (select abs(distance_miles - 15) < .001 from public.find_eligible_pros(40, -74, array['doors'])
    where pro_id = dispatch_test.id(16)), 'reports distance in miles at the edge');
select dispatch_test.check_that(not exists (
  select from public.find_eligible_pros(61.2, -149.9, array['doors'])
), 'empty in an area without supply');

do $$
begin
  begin
    perform public.find_eligible_pros('NaN', -74, array['doors']);
    raise exception 'Invalid coordinates accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.find_eligible_pros(40, -74, array['doors', 'invented-category']);
    raise exception 'Invalid category accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.find_eligible_pros(40, -74, '{}');
    raise exception 'Empty required categories accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.find_eligible_pros(40, -74, array['doors', 'doors']);
    raise exception 'Duplicate required category accepted';
  exception when invalid_parameter_value then null;
  end;
end;
$$;

select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(102), dispatch_test.id(3)), 'expired offer loses');
select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(102), dispatch_test.id(4)), 'declined offer loses');
select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(102), dispatch_test.id(16)), 'missing offer loses');
select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(103), dispatch_test.id(1)), 'slot request is not searching');
update public.pros set is_active = false where id = dispatch_test.id(18);
select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(108), dispatch_test.id(18)), 'checks current eligibility');
update public.pros set is_active = true where id = dispatch_test.id(18);
select dispatch_test.check_that(public.accept_job_offer(dispatch_test.id(102), dispatch_test.id(1)), 'eligible pro wins');
select dispatch_test.check_that(not public.accept_job_offer(dispatch_test.id(102), dispatch_test.id(1)), 'retry cannot win again');
select dispatch_test.check_that(
  (select status = 'matched' and assigned_pro_id = dispatch_test.id(1) from public.jobs where id = dispatch_test.id(102)),
  'job is assigned and transitions to matched');
select dispatch_test.check_that(
  (select array_agg(status::text order by pro_id) = array['accepted','expired','expired','declined']
    and count(responded_at) = 3 from public.job_offers where job_id = dispatch_test.id(102)),
  'winning offer accepted, pending competitors expired, declined unchanged');
do $$
begin
  begin
    update public.jobs set status = 'matched', assigned_pro_id = dispatch_test.id(1) where id = dispatch_test.id(109);
    raise exception 'Direct assignment bypassed the one-active-job constraint';
  exception when unique_violation then null;
  end;
end;
$$;
reset role;

set role anon;
select dispatch_test.check_that(not has_table_privilege('public.pros', 'select')
  and not has_table_privilege('public.jobs', 'select') and not has_table_privilege('public.job_offers', 'select'),
  'no anonymous table reads');
select dispatch_test.check_that(not has_function_privilege('public.find_eligible_pros(float8,float8,text[])', 'execute')
  and not has_function_privilege('public.accept_job_offer(uuid,uuid)', 'execute'), 'no anonymous RPC access');
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', dispatch_test.id(2)::text, false);
select dispatch_test.check_that((select count(*) = 1 from public.pros where id = dispatch_test.id(2))
  and (select count(*) = 1 from public.pros), 'pro can read only their own profile');
select dispatch_test.check_that((select count(*) = 3 from public.job_offers)
  and (select count(*) = 0 from public.job_offers where pro_id <> dispatch_test.id(2)), 'pro sees only their own offers');
select dispatch_test.check_that((select count(*) = 0 from public.jobs), 'offers alone reveal no customer records');
select set_config('request.jwt.claim.sub', dispatch_test.id(1)::text, false);
select dispatch_test.check_that((select array_agg(id) = array[dispatch_test.id(102)] from public.jobs),
  'pro sees their assigned job');
select dispatch_test.check_that(not has_table_privilege('public.pros', 'update')
  and not has_table_privilege('public.jobs', 'insert') and not has_table_privilege('public.job_offers', 'update'),
  'browser cannot edit vetting or dispatch state');
select dispatch_test.check_that(not has_function_privilege('public.find_eligible_pros(float8,float8,text[])', 'execute')
  and not has_function_privilege('public.accept_job_offer(uuid,uuid)', 'execute'), 'signed-in users cannot impersonate another pro via RPC');
select dispatch_test.check_that(not has_table_privilege('dispatch_private.admin_users', 'insert'), 'cannot make self admin');
select set_config('request.jwt.claim.sub', dispatch_test.id(99)::text, false);
select dispatch_test.check_that(
  (select count(*) = 18 from public.pros) and (select count(*) = 9 from public.jobs)
  and (select count(*) = 12 from public.job_offers), 'rostered admin can read all three tables');
reset role;
