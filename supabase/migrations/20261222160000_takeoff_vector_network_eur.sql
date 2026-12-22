begin;
set local lock_timeout = '5s';

-- EUR (« eaux usées relevées ») joins the reading's networks (trade-keys.ts NETWORK_CODES): an operator can say a pen
-- draws it. No row is changed.
alter table takeoff_internal.vector_correspondences
  drop constraint vector_correspondences_network_check,
  add constraint vector_correspondences_network_check check (network in (
    'EF','EFA','ECS','RECS','EU','EV','EUV','EUG','EUH','EUR','EP','CS','COND','VP','GAZ','RIA','SPK',
    'CHW','CHW-S','CHW-R','HW','HW-S','HW-R','GLY','GLY-S','GLY-R','HRC','HRC-S','HRC-R','CW','CW-S','CW-R'));

commit;
