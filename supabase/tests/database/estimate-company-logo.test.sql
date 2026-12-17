begin;
select plan(8);
create temporary table fixture as select '{
  "name":"Atelier fictif","tagline":"Agencement",
  "address":{"street":"Rue A","postalCode":"00000","city":"Ville"},
  "registeredOffice":{"street":"Rue B","postalCode":"00000","city":"Ville"},
  "phone":{"landline":"01","mobile":"06"},"legal":{"siret":"Exemple","vat":"Exemple"}
}'::jsonb as old;
select ok(public.estimate_offer_company_valid(old), 'historical snapshot') from fixture;
select ok(not public.estimate_offer_company_valid(jsonb_set(old,'{phone,mobile}','""')), 'legacy fields remain mandatory') from fixture;
select ok(public.estimate_offer_company_valid(jsonb_set(old,'{phone,mobile}','""') || '{"logo":""}'), 'profile with no mobile or logo') from fixture;
select ok(public.estimate_offer_company_valid(old || '{"logo":"data:image/jpeg;base64,/9j/AA=="}'), 'inline JPEG') from fixture;
select ok(not public.estimate_offer_company_valid(old || '{"logo":"https://example.invalid/logo"}'), 'reject URL') from fixture;
select ok(not public.estimate_offer_company_valid(old || '{"logo":null}'), 'reject null logo') from fixture;
select ok(not public.estimate_offer_company_valid(old || '{"logo":"","unknown":true}'), 'reject extra field') from fixture;
select ok(not public.estimate_offer_company_valid((old - 'legal') || '{"logo":""}'), 'reject missing field') from fixture;
select * from finish();
rollback;
