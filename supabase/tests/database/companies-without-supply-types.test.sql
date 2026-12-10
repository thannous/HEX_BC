-- Les entreprises sans aucune famille de fourniture reçoivent les sept familles (20261210045329).
--
-- Défaillances visées, écrites avant la migration :
--  1. une entreprise sans famille reste sans famille ;
--  2. ses familles n'ont pas les codes et les noms de 027_draft_locks, ou pas le K FO d'une entreprise neuve
--     (1,13 pour le tube, 1,02 pour les autres, et le coefficient « transport compris » du préréglage) ;
--  3. une entreprise qui a déjà une famille en reçoit d'autres, ou voit la sienne changer ;
--  4. rejouer la migration ajoute des familles en double.
--
-- La migration est rejouée ici, sur des entreprises préparées dans cette transaction.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(5);

-- Two companies created by the trigger of 20261130082628, then brought back to the states it did not cover.
insert into public.tenants (id, name, slug) values
  ('f7400000-0000-4000-8000-0000000000a1', 'Entreprise sans famille', 'f740-sans-famille'),
  ('f7400000-0000-4000-8000-0000000000a2', 'Entreprise avec sa famille', 'f740-sa-famille');

delete from public.supply_types where tenant_id = 'f7400000-0000-4000-8000-0000000000a1';
delete from public.supply_types
where tenant_id = 'f7400000-0000-4000-8000-0000000000a2' and code <> 'tube';
update public.supply_types set name = 'Tubes acier', default_fo_provision = 1.250, transport_fo_coefficient = null
where tenant_id = 'f7400000-0000-4000-8000-0000000000a2';

-- Every other company that has families, as the migration finds it.
create temporary table other_families on commit drop as
select supply_type.id, supply_type.tenant_id, supply_type.code, supply_type.name, supply_type.default_fo_provision,
  supply_type.transport_fo_coefficient, supply_type.preferred_supplier_id, supply_type.updated_at
from public.supply_types supply_type
where supply_type.tenant_id not in (
  'f7400000-0000-4000-8000-0000000000a1'::uuid, 'f7400000-0000-4000-8000-0000000000a2'::uuid
);

\ir ../../migrations/20261210045329_seed_supply_types_for_companies_without_any.sql

select results_eq(
  $$select supply_type.code, supply_type.name, supply_type.default_fo_provision, supply_type.transport_fo_coefficient
    from public.supply_types supply_type
    where supply_type.tenant_id = 'f7400000-0000-4000-8000-0000000000a1'
    order by supply_type.code$$,
  $$values
    ('calorifuge'::text, 'Calorifuge'::text, 1.020::numeric, 1.000::numeric),
    ('divers', 'Divers', 1.020, 1.000),
    ('raccord', 'Raccord', 1.020, 1.000),
    ('robinetterie', 'Robinetterie', 1.020, 1.000),
    ('support', 'Support', 1.020, 1.000),
    ('tube', 'Tube', 1.130, 1.100),
    ('vanne', 'Vanne', 1.020, 1.000)$$,
  'une entreprise sans famille reçoit les sept familles et le K FO d''une entreprise neuve'
);

select results_eq(
  $$select supply_type.code, supply_type.name, supply_type.default_fo_provision, supply_type.transport_fo_coefficient
    from public.supply_types supply_type
    where supply_type.tenant_id = 'f7400000-0000-4000-8000-0000000000a2'$$,
  $$values ('tube'::text, 'Tubes acier'::text, 1.250::numeric, null::numeric)$$,
  'une entreprise qui a déjà une famille garde sa liste telle quelle'
);

select set_eq(
  $$select supply_type.id, supply_type.tenant_id, supply_type.code, supply_type.name, supply_type.default_fo_provision,
      supply_type.transport_fo_coefficient, supply_type.preferred_supplier_id, supply_type.updated_at
    from public.supply_types supply_type
    where supply_type.tenant_id in (select tenant_id from other_families)$$,
  $$select * from other_families$$,
  'les autres entreprises qui avaient des familles n''en reçoivent pas et gardent les leurs'
);

select is(
  (select count(*)::integer from public.tenants tenant
    where not exists (select 1 from public.supply_types own where own.tenant_id = tenant.id)),
  0,
  'plus aucune entreprise n''est sans famille'
);

\ir ../../migrations/20261210045329_seed_supply_types_for_companies_without_any.sql

select is(
  (select count(*)::integer from public.supply_types
    where tenant_id = 'f7400000-0000-4000-8000-0000000000a1'),
  7,
  'rejouer la migration n''ajoute rien'
);

select * from finish();
rollback;
