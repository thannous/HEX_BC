-- Existing snapshots keep their exact shape. New company snapshots freeze either
-- an inline JPEG or an explicit no-logo choice. Optional profile details may be empty.
create or replace function public.estimate_offer_company_valid(value jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare
  profile boolean := value ? 'logo';
  part jsonb;
begin
  if not public.estimate_offer_keys(value, array['name','tagline','address','registeredOffice','phone','legal'], array['logo'])
    or not public.estimate_offer_text(value->'name')
    or not public.estimate_offer_keys(value->'address',array['street','postalCode','city'])
    or not public.estimate_offer_keys(value->'registeredOffice',array['street','postalCode','city'])
    or not public.estimate_offer_keys(value->'phone',array['landline','mobile'])
    or not public.estimate_offer_keys(value->'legal',array['siret','vat'])
  then return false; end if;
  if profile and (jsonb_typeof(value->'logo') <> 'string' or length(value->>'logo') > 220000
    or (value->>'logo' <> '' and value->>'logo' !~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$'))
  then return false; end if;
  foreach part in array array[
    value->'tagline', value#>'{address,street}', value#>'{address,postalCode}', value#>'{address,city}',
    value#>'{registeredOffice,street}', value#>'{registeredOffice,postalCode}', value#>'{registeredOffice,city}',
    value#>'{phone,landline}', value#>'{phone,mobile}', value#>'{legal,siret}', value#>'{legal,vat}'
  ] loop
    if not (profile and part='""'::jsonb) and not public.estimate_offer_text(part) then return false; end if;
  end loop;
  return true;
end;
$$;
