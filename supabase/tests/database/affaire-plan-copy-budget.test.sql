begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at,confirmation_token,email_change,email_change_token_new,recovery_token)
values ('00000000-0000-0000-0000-000000000000','7c000000-0000-4000-8000-000000000001','authenticated','authenticated','plan-budget@example.test',crypt('fictional-password', gen_salt('bf')),now(),'{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','');
insert into public.estimate_projects (id,tenant_id,user_id,name)
select '7c000000-0000-4000-8000-000000000002',tenant_id,user_id,'Plan copy budget'
from public.tenant_memberships where user_id='7c000000-0000-4000-8000-000000000001';
insert into public.affaire_intake_uploads (id,project_id,created_by,status)
values ('7c000000-0000-4000-8000-000000000003','7c000000-0000-4000-8000-000000000002','7c000000-0000-4000-8000-000000000001','ready'),
       ('7c000000-0000-4000-8000-000000000004','7c000000-0000-4000-8000-000000000002','7c000000-0000-4000-8000-000000000001','ready');
insert into public.plan_sets (id,tenant_id,project_id,name,metadata)
select '7c000000-0000-4000-8000-000000000005',tenant_id,id,'Plans import','{"source":"affaire-intake","default_import_plan_set":true}'
from public.estimate_projects where id='7c000000-0000-4000-8000-000000000002';

-- Two successive deposits, then synthetic rows for the absolute bounds.
-- The SQL guard verifies Storage sizes and identities, not PDF contents.
insert into public.affaire_intake_documents (id,upload_id,file_name,upload_status,storage_path,classification_status,document_kind,size_bytes,mime_type)
select d.id,u.id,i || '.pdf','uploaded',
  u.tenant_id || '/' || u.project_id || '/' || u.id || '/' || d.id || '/' || i || '.pdf','classified','plans',
  (case i when 499 then 50 when 500 then 6 when 502 then 7 else 4 end) * 1048576,'application/pdf'
from generate_series(1,502) i
cross join lateral (select ('7c000000-0000-4000-8100-' || lpad(i::text,12,'0'))::uuid as id) d
join public.affaire_intake_uploads u on u.id =
  case when i <= 20 then '7c000000-0000-4000-8000-000000000003'::uuid else '7c000000-0000-4000-8000-000000000004'::uuid end;
insert into storage.objects (bucket_id,name,metadata)
select 'affaire-intake',storage_path,jsonb_build_object('size',size_bytes)
from public.affaire_intake_documents where project_id='7c000000-0000-4000-8000-000000000002';

create function pg_temp.reserve_copy(i integer, is_copy boolean default true, fi integer default null,
  target uuid default '7c000000-0000-4000-8000-000000000005') returns void
language sql as $$
  insert into public.plan_files (id,tenant_id,plan_set_id,file_path,file_name,file_type,file_size_bytes,metadata)
  select f.id,d.tenant_id,target,
    d.tenant_id || '/' || target || '/' || f.id || '/' || d.file_name,
    d.file_name,'application/pdf',d.size_bytes,
    case when is_copy then jsonb_build_object('source','affaire-intake','intake_document_id',d.id,'intake_upload_id',d.upload_id,
      'intake_storage_path',d.storage_path,'intake_classified_at',d.classified_at,'intake_generation',d.plan_copy_generation)
      else '{}'::jsonb end
  from public.affaire_intake_documents d
  cross join (select ('7c000000-0000-5000-8200-' || lpad(coalesce(fi,i)::text,12,'0'))::uuid as id) f
  where d.id=('7c000000-0000-4000-8100-' || lpad(i::text,12,'0'))::uuid;
$$;

select pg_temp.reserve_copy(i) from generate_series(1,20) i;
select throws_ok('select pg_temp.reserve_copy(21,false)', '23514','PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED',
  'direct uploads still stop at 20');
select lives_ok('select pg_temp.reserve_copy(21)', 'a second upload can synchronize its first plan');
select lives_ok('select pg_temp.reserve_copy(i) from generate_series(22,24) i', 'all working copies fit in the dossier');
select is((select count(*) from public.plan_files where plan_set_id='7c000000-0000-4000-8000-000000000005'),24::bigint,'all 24 plans are available for selection');

select throws_ok('select pg_temp.reserve_copy(21)', '23505', null, 'a concurrent retry still reaches the deterministic primary key');
select throws_ok('select pg_temp.reserve_copy(21,true,30)', '23514','PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED',
  'an additional copy of the same piece cannot use the extended budget');
select throws_ok('select pg_temp.reserve_copy(25,false)', '23514','PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED',
  'a direct file cannot use the dossier budget');
select set_config('request.jwt.claims','{"role":"authenticated","sub":"7c000000-0000-4000-8000-000000000001"}',true);
set local role authenticated;
select lives_ok('select pg_temp.reserve_copy(25)', 'the project owner can synchronize on opening the dossier');
select lives_ok('select pg_temp.reserve_copy(26)', 'successive copies may cross the 100 MiB analysis boundary');
reset role;

-- A second set may share the legacy name but is not the selected import set.
insert into public.plan_sets (id,tenant_id,project_id,name)
select '7c000000-0000-4000-8000-000000000006',tenant_id,id,'Plans import'
from public.estimate_projects where id='7c000000-0000-4000-8000-000000000002';
select pg_temp.reserve_copy(499,false,999,'7c000000-0000-4000-8000-000000000006');
select pg_temp.reserve_copy(499,false,998,'7c000000-0000-4000-8000-000000000006');
select throws_ok($sql$select pg_temp.reserve_copy(27,true,997,'7c000000-0000-4000-8000-000000000006')$sql$,
  '23514','PLAN_SET_TOTAL_SIZE_BUDGET_EXCEEDED','non-selected sets keep the 100 MiB limit even with fewer than 20 files');

-- 498 x 4 MiB plus 50 MiB, then 6 MiB exactly reaches both dossier bounds.
do $sql$begin for i in 27..499 loop perform pg_temp.reserve_copy(i); end loop; end$sql$;
select throws_ok('select pg_temp.reserve_copy(502)', '23514','PLAN_SET_TOTAL_SIZE_BUDGET_EXCEEDED',
  'the stored copies cannot exceed 2 GiB');
select lives_ok('select pg_temp.reserve_copy(500)', 'the exact dossier limits are allowed');
select throws_ok('select pg_temp.reserve_copy(501)', '23514','PLAN_SET_FILE_COUNT_BUDGET_EXCEEDED',
  'the stored copies cannot exceed 500 plans');
select throws_ok('select pg_temp.reserve_copy(500)', '23505', null, 'the last reservation can still be reconciled at capacity');
select throws_ok($sql$update public.plan_files set file_size_bytes=52428801 where id='7c000000-0000-5000-8200-000000000499'$sql$,
  '23514','PLAN_FILE_SIZE_BUDGET_EXCEEDED','the per-file size limit remains in force on updates');

select * from finish();
rollback;
