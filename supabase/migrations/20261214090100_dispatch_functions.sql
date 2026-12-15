begin;

create function dispatch_private.is_eligible_for_job(
  candidate public.pros, job_point extensions.geography, required_categories text[]
)
returns boolean
language sql stable
set search_path = ''
as $$
  select coalesce(
    candidate.approved and candidate.is_active
    and candidate.approved_categories @> required_categories
    and candidate.background_check_status = 'verified'
    and candidate.license_review_status in ('not_required', 'verified')
    and nullif(pg_catalog.btrim(candidate.insurance_coi_url), '') is not null
    and candidate.insurance_verified_at <= statement_timestamp()
    and candidate.insurance_expires_at >= (statement_timestamp() at time zone 'UTC')::date
    and extensions.st_dwithin(candidate.base_location, job_point, candidate.service_radius_miles * 1609.344)
    and not exists (
      select 1 from public.jobs j
      where j.assigned_pro_id = candidate.id and j.status in ('matched', 'on_the_way', 'arrived', 'working')
    ),
    false
  );
$$;

create function public.find_eligible_pros(
  job_lat double precision, job_lng double precision, required_categories text[]
)
returns table (pro_id uuid, distance_miles double precision)
language plpgsql stable
set search_path = ''
as $$
declare
  job_point extensions.geography(Point, 4326);
begin
  if job_lat is null or job_lat not between -90 and 90 or job_lng is null or job_lng not between -180 and 180
     or coalesce(cardinality(required_categories), 0) = 0
     or not dispatch_private.valid_menu_categories(required_categories) then
    raise exception using errcode = '22023', message = 'Expected valid job coordinates and at least one unique menu category';
  end if;
  job_point := extensions.st_setsrid(extensions.st_makepoint(job_lng, job_lat), 4326)::extensions.geography;

  return query
    select p.id, extensions.st_distance(p.base_location, job_point) / 1609.344
    from public.pros p
    where p.approved and p.is_active
      -- Fixed-cap prefilter allows use of the GiST index; the eligibility predicate
      -- applies each pro's actual radius, also measured on the spheroid.
      and extensions.st_dwithin(p.base_location, job_point, 50 * 1609.344)
      and p.approved_categories @> required_categories
      and dispatch_private.is_eligible_for_job(p, job_point, required_categories)
    order by (p.membership_status = 'active') desc, p.rating_avg desc, 2 asc, p.id asc;
end;
$$;

create function public.accept_job_offer(job_id uuid, pro_id uuid)
returns boolean
language plpgsql volatile
set search_path = ''
as $$
declare
  target_job public.jobs;
  candidate public.pros;
  target_offer public.job_offers;
  accepted_at timestamptz;
  violated_constraint text;
begin
  -- Job -> pro -> offer. Locking the job arbitrates offers on the same job;
  -- locking the pro serializes simultaneous accepts across different jobs.
  select j.* into target_job from public.jobs j
  where j.id = $1 and j.status = 'searching' and j.assigned_pro_id is null
  for no key update;
  if not found then return false; end if;

  select p.* into candidate from public.pros p where p.id = $2 for no key update;
  if not found then return false; end if;

  select o.* into target_offer from public.job_offers o
  where o.job_id = $1 and o.pro_id = $2 and o.status = 'pending'
  for no key update;
  if not found then return false; end if;
  if not dispatch_private.is_eligible_for_job(candidate, target_job.job_location, target_job.required_categories) then
    return false;
  end if;

  accepted_at := clock_timestamp();
  if target_offer.expires_at <= accepted_at then return false; end if;
  begin
    update public.jobs j set status = 'matched', assigned_pro_id = $2
    where j.id = $1 and j.status = 'searching' and j.assigned_pro_id is null;
    if not found then return false; end if;
  exception when unique_violation then
    get stacked diagnostics violated_constraint = constraint_name;
    -- The partial unique index also covers assignments outside this RPC.
    if violated_constraint = 'jobs_one_busy_per_pro' then return false; end if;
    raise;
  end;

  update public.job_offers o set status = 'accepted', responded_at = accepted_at where o.id = target_offer.id;
  update public.job_offers o set status = 'expired', responded_at = accepted_at
  where o.job_id = $1 and o.status = 'pending';
  return true;
end;
$$;

revoke all on function dispatch_private.is_eligible_for_job(public.pros, extensions.geography, text[]) from public, anon, authenticated, service_role;
revoke all on function public.find_eligible_pros(double precision, double precision, text[]) from public, anon, authenticated, service_role;
revoke all on function public.accept_job_offer(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function dispatch_private.is_eligible_for_job(public.pros, extensions.geography, text[]) to service_role;
grant execute on function public.find_eligible_pros(double precision, double precision, text[]) to service_role;
grant execute on function public.accept_job_offer(uuid, uuid) to service_role;

commit;
