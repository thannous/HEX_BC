begin;
select plan(8);

-- Exercise the guard with transaction-local lines, including writes outside the review UI.
create temporary table control_test (
  id int primary key, metadata jsonb, designation text default 'Tube', quantity numeric default 3,
  source_page int default 1, unit text default 'ml', is_excluded boolean default false, exclusion_reason text,
  is_verified boolean default false, quantity_entered_at timestamptz, quantity_entered_by uuid,
  quantity_entry_category text, quantity_entry_note text
);
create trigger control_hold before insert or update on control_test
  for each row execute function private.takeoff_hold_interrupted_control();
select set_config('request.jwt.claim.sub','3d690001-0000-4000-8000-000000000001',true);
insert into control_test(id,metadata) values (1,'{"interrupted_control":"Omis"}'),(2,'{}'),(3,'{"interrupted_control":"Masqué"}');
select is((select array_agg(id order by id) from control_test where is_excluded),array[1,3],'Only the two failed items are held');
select throws_ok($$update control_test set is_excluded=false where id=1$$,'22023','TAKEOFF_CONTROL_REQUIRED','No bulk release');
select throws_ok($$update control_test set is_verified=true where id=1$$,'22023','TAKEOFF_CONTROL_REQUIRED','No automatic verification');
select throws_ok($$update control_test set is_excluded=false, quantity_entered_by=auth.uid(), quantity_entered_at=now(),
  quantity_entry_category='hypothesis', quantity_entry_note='Hypothèse uniquement' where id=1$$,
  '22023','TAKEOFF_CONTROL_REQUIRED','An assumption is no check');
select lives_ok($$update control_test set is_excluded=false, exclusion_reason=null, quantity=3.5,
  quantity_entered_by=auth.uid(), quantity_entered_at=now(), quantity_entry_category='documented_calculation',
  quantity_entry_note='3 m et retour de 0,50 m' where id=1$$,'The operator can correct the first item');
select throws_ok($$update control_test set quantity=4 where id=1$$,'22023','TAKEOFF_CONTROL_REQUIRED','No stale attestation');
select lives_ok($$update control_test set is_verified=true where id=1$$,'Ordinary review is now available');
select lives_ok($$update control_test set exclusion_reason='Réseau hors périmètre' where id=3$$,'The other item can be set aside');
select * from finish();
rollback;
