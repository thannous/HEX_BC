-- TI-534 / TI-738. The coefficient for a price with transport included belongs to the company's supply type.
begin;

create table private.kfo_supply_type_defaults (
  code text primary key,
  company_base numeric(15,6) not null,
  transport_included numeric(15,6) not null
);
revoke all on private.kfo_supply_type_defaults from public, anon, authenticated;
insert into private.kfo_supply_type_defaults (code, company_base, transport_included) values
  ('tube', 1.13, 1.10), ('raccord', 1.02, 1.00), ('robinetterie', 1.02, 1.00), ('vanne', 1.02, 1.00),
  ('calorifuge', 1.02, 1.00), ('support', 1.02, 1.00), ('divers', 1.02, 1.00);
-- The existing family creation API also generates the plural code for « Tubes ».
insert into private.kfo_supply_type_defaults (code, company_base, transport_included)
select 'tubes', company_base, transport_included from private.kfo_supply_type_defaults where code = 'tube';

alter table public.supply_types add column transport_fo_coefficient numeric(15,6)
  check (transport_fo_coefficient between 0 and 999999999.999);
comment on column public.supply_types.transport_fo_coefficient is
  'Company K FO for a price that includes transport. NULL uses the company base. Personal preferences and manual line choices keep priority.';

-- Preserve the effective coefficients of existing companies. The old name heuristic is used only for this backfill.
update public.supply_types s set transport_fo_coefficient = case
  when lower(btrim(s.code)) in ('tube', 'tubes') or lower(btrim(s.name)) in ('tube', 'tubes')
    then case when s.default_fo_provision = 1.13 then 1.10 end
  else case when s.default_fo_provision = 1.02 then 1.00 end
end
where s.default_fo_provision = case
  when lower(btrim(s.code)) in ('tube', 'tubes') or lower(btrim(s.name)) in ('tube', 'tubes') then 1.13 else 1.02
end;

create or replace function private.initialize_kfo_company_default()
returns trigger language plpgsql security definer set search_path = '' as $$
declare preset private.kfo_supply_type_defaults%rowtype;
begin
  select * into preset from private.kfo_supply_type_defaults
  where code in (lower(btrim(new.code)), 'divers')
  order by (code = lower(btrim(new.code))) desc limit 1;
  new.default_fo_provision := coalesce(new.default_fo_provision, preset.company_base, 1.02);
  if new.transport_fo_coefficient is null and new.default_fo_provision = preset.company_base then
    new.transport_fo_coefficient := preset.transport_included;
  end if;
  return new;
end;
$$;

create or replace function private.guard_kfo_company_update()
returns trigger language plpgsql security definer set search_path = '' as $$
declare expected numeric;
begin
  if current_setting('role', true) = 'authenticated'
    and not public.has_tenant_role(new.tenant_id, array['admin'::public.tenant_role]) then
    if tg_op = 'UPDATE' then
      if (new.default_fo_provision, new.transport_fo_coefficient) is distinct from
        (old.default_fo_provision, old.transport_fo_coefficient) then
        raise insufficient_privilege using message = 'KFO_COMPANY_ADMIN_REQUIRED';
      end if;
    else
      select company_base into expected from private.kfo_supply_type_defaults where code = lower(btrim(new.code));
      if new.transport_fo_coefficient is not null or (new.default_fo_provision is not null and
        new.default_fo_provision <> coalesce(expected, 1.02)) then
        raise insufficient_privilege using message = 'KFO_COMPANY_ADMIN_REQUIRED';
      end if;
    end if;
  end if;
  return new;
end;
$$;
drop trigger guard_kfo_company_update on public.supply_types;
create trigger guard_kfo_company_update before insert or update of default_fo_provision, transport_fo_coefficient
  on public.supply_types for each row execute function private.guard_kfo_company_update();

create or replace function private.estimate_kfo_base(p_tenant uuid, p_owner uuid, p_type uuid, p_origin jsonb)
returns numeric language sql stable security invoker set search_path = '' as $$
  select coalesce(pref.coefficient,
    case when p_origin->>'transport_mode' = 'included' then s.transport_fo_coefficient end,
    s.default_fo_provision, 1.02)
  from (values (1)) seed(n) left join public.supply_types s on s.id = p_type and s.tenant_id = p_tenant
  left join public.estimate_fo_preferences pref on pref.tenant_id = p_tenant and pref.user_id = p_owner and pref.supply_type_id = s.id;
$$;

-- A stored suggestion value is historical until its owner chooses to use it as an explicit v3 override.
alter table public.estimate_suggestion_rules add column apply_kfo_manually boolean not null default false;
comment on column public.estimate_suggestion_rules.apply_kfo_manually is
  'The rule owner explicitly wants its K FO applied as a manual override on an automatic v3 line.';

commit;
