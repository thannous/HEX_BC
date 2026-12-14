begin;
set local lock_timeout = '5s';
alter table private.affaire_intake_ai_batches validate constraint intake_batch_personal_ceiling;
commit;
