-- Per-day car rental model support.
--
-- Adds pay_model ('salaried' | 'rental'), daily_rent, and security_deposit to
-- driver_profiles so salaried history stays intact alongside daily-rent drivers,
-- and adds rental_day_overrides for marking no-rent / car-in-service days.
--
-- Safe to re-run.
--
-- Rollback:
--   drop table if exists rental_day_overrides;
--   alter table driver_profiles
--     drop constraint if exists driver_profiles_pay_model_valid,
--     drop constraint if exists driver_profiles_rental_amounts_valid,
--     drop constraint if exists driver_profiles_salary_positive,
--     add constraint driver_profiles_salary_positive check (monthly_salary > 0),
--     drop column if exists pay_model,
--     drop column if exists daily_rent,
--     drop column if exists security_deposit;

alter table driver_profiles
  add column if not exists pay_model text not null default 'salaried',
  add column if not exists daily_rent numeric(12, 2) not null default 0,
  add column if not exists security_deposit numeric(12, 2) not null default 0;

alter table driver_profiles
  drop constraint if exists driver_profiles_pay_model_valid;

alter table driver_profiles
  add constraint driver_profiles_pay_model_valid
    check (pay_model in ('salaried', 'rental'));

alter table driver_profiles
  drop constraint if exists driver_profiles_rental_amounts_valid;

alter table driver_profiles
  add constraint driver_profiles_rental_amounts_valid
    check (daily_rent >= 0 and security_deposit >= 0);

alter table driver_profiles
  drop constraint if exists driver_profiles_salary_positive;

alter table driver_profiles
  add constraint driver_profiles_salary_positive
    check (
      (pay_model = 'salaried' and monthly_salary > 0)
      or (pay_model = 'rental' and monthly_salary >= 0 and daily_rent > 0)
    );

create table if not exists rental_day_overrides (
  id bigserial primary key,
  driver_profile_id bigint not null references driver_profiles(id) on delete cascade,
  date text not null,
  reason text not null default 'service',
  note text not null default '',
  created_at timestamptz not null default now()
);

alter table rental_day_overrides
  drop constraint if exists rental_day_overrides_valid;

alter table rental_day_overrides
  add constraint rental_day_overrides_valid
    check (
      date ~ '^\d{4}-\d{2}-\d{2}$'
      and reason in ('service', 'off_day', 'waived')
    );

create unique index if not exists idx_rental_day_overrides_unique
  on rental_day_overrides(driver_profile_id, date);

create index if not exists idx_rental_day_overrides_date
  on rental_day_overrides(date);

alter table rental_day_overrides enable row level security;

do $$
declare
  p record;
begin
  for p in
    select policyname from pg_policies
    where schemaname = 'public' and tablename = 'rental_day_overrides'
  loop
    execute format('drop policy %I on public.rental_day_overrides', p.policyname);
  end loop;
end $$;

create policy "read rental_day_overrides" on rental_day_overrides
  for select to authenticated
  using (is_owner() or driver_profile_id = my_driver_profile_id());

create policy "owner writes rental_day_overrides" on rental_day_overrides
  for all to authenticated
  using (is_owner()) with check (is_owner());

-- Cash invested / down payment for car recovery (avoids double-counting loan when EMI is already deducted)
alter table cars
  add column if not exists down_payment numeric(12, 2) not null default 0;

alter table cars
  drop constraint if exists cars_down_payment_nonnegative;

alter table cars
  add constraint cars_down_payment_nonnegative
    check (down_payment >= 0);
