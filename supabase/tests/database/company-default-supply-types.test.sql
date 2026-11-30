-- Une nouvelle entreprise reçoit les sept familles de fourniture (20261130082628, TI-739).
--
-- Défaillances visées, écrites avant la migration :
--  1. une entreprise créée par l'inscription n'a aucune famille ;
--  2. une entreprise créée par un autre chemin que l'inscription n'en a aucune ;
--  3. les familles reçues n'ont pas les codes et les noms de 027_draft_locks, ou pas leur K FO de base
--     (1,13 pour le tube, 1,02 pour les autres) ;
--  4. créer une entreprise ajoute ou change des familles d'une autre entreprise ;
--  5. la fonction du trigger est appelable par un client.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(5);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values (
  '00000000-0000-0000-0000-000000000000', 'f7390000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'company-default-families@example.test',
  crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
);

select set_config(
  'test.signup_tenant',
  (select membership.tenant_id::text from public.tenant_memberships membership
    where membership.user_id = 'f7390000-0000-4000-8000-000000000001' limit 1),
  true
);

select set_config(
  'test.other_families',
  (select coalesce(string_agg(supply_type.id::text || ':' || supply_type.name || ':' || supply_type.default_fo_provision::text,
      ',' order by supply_type.id), '')
    from public.supply_types supply_type
    where supply_type.tenant_id <> current_setting('test.signup_tenant')::uuid),
  true
);

select results_eq(
  $$select supply_type.code, supply_type.name, supply_type.default_fo_provision
    from public.supply_types supply_type
    where supply_type.tenant_id = current_setting('test.signup_tenant')::uuid
    order by supply_type.code$$,
  $$values
    ('calorifuge'::text, 'Calorifuge'::text, 1.020::numeric),
    ('divers', 'Divers', 1.020),
    ('raccord', 'Raccord', 1.020),
    ('robinetterie', 'Robinetterie', 1.020),
    ('support', 'Support', 1.020),
    ('tube', 'Tube', 1.130),
    ('vanne', 'Vanne', 1.020)$$,
  'une entreprise créée par l''inscription a les sept familles et leur K FO de base'
);

select is(
  (select count(*)::integer from public.supply_types supply_type
    where supply_type.tenant_id = current_setting('test.signup_tenant')::uuid
      and supply_type.preferred_supplier_id is not null),
  0,
  'les familles reçues n''ont pas de fournisseur préféré'
);

insert into public.tenants (id, name, slug)
values ('f7390000-0000-4000-8000-0000000000a1', 'Entreprise créée hors inscription', 'f739-direct');

select results_eq(
  $$select supply_type.code, supply_type.default_fo_provision
    from public.supply_types supply_type
    where supply_type.tenant_id = 'f7390000-0000-4000-8000-0000000000a1'
    order by supply_type.code$$,
  $$values
    ('calorifuge'::text, 1.020::numeric), ('divers', 1.020), ('raccord', 1.020), ('robinetterie', 1.020),
    ('support', 1.020), ('tube', 1.130), ('vanne', 1.020)$$,
  'une entreprise créée par un autre chemin que l''inscription les a aussi'
);

select is(
  (select coalesce(string_agg(supply_type.id::text || ':' || supply_type.name || ':' || supply_type.default_fo_provision::text,
      ',' order by supply_type.id), '')
    from public.supply_types supply_type
    where supply_type.tenant_id not in (
      current_setting('test.signup_tenant')::uuid, 'f7390000-0000-4000-8000-0000000000a1'::uuid
    )),
  current_setting('test.other_families'),
  'créer une entreprise ne touche pas aux familles des autres'
);

select ok(
  not has_function_privilege('anon', 'private.seed_default_supply_types()', 'execute')
    and not has_function_privilege('authenticated', 'private.seed_default_supply_types()', 'execute'),
  'un client ne peut pas appeler la fonction du trigger'
);

select * from finish();
rollback;
