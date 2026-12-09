-- Import DPGF : le PU de vente imposé d'une ligne entre avec sa création (décision du 08/12/2026, 20261208025932).
--
-- Un chiffreur importe dans un nouveau brouillon les PU de vente HT établis hors de l'outil (colonne « PU de vente
-- imposé HT » du mappage). La création atomique (public.persist_estimate_creation_atomic, et l'import qui l'appelle,
-- public.persist_dpgf_import_estimate_atomic) apprend la colonne imposed_pu_ht_cents de ses lignes :
-- - additif : une ligne sans la clé reçoit null, comme avant ; aucun autre écrivain ni aucune ligne existante ne change ;
-- - la contrainte estimate_items_imposed_pu_check (ligne, centimes > 0), le garde moteur 3
--   (guard_estimate_item_engine_columns) et le déclencheur v3 (une ligne hors « Chiffrée » perd son PU imposé)
--   s'appliquent à l'insertion ; les montants sont revérifiés par estimate_v3_assert_draft_for_writer, qui lit déjà
--   la colonne (private.estimate_v3_canonical_input, 20261208025932).
-- Le corps installé est complété par remplacements ancrés (comme 20261125185936 et 20261208025932) : chaque ancre est
-- comptée avant d'être remplacée. Les ancres suivent le corps installé, pas 20261121230719 : depuis 20261125185936,
-- l'insertion lit jsonb_to_recordset(p_items).
begin;
set local lock_timeout = '2s';

do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('public.persist_estimate_creation_atomic(uuid,uuid,uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure, 1,
      E'      h_mo_atelier_per_unit,\n      h_mo_chantier_per_unit\n    )\n    select\n',
      E'      h_mo_atelier_per_unit,\n      h_mo_chantier_per_unit,\n      imposed_pu_ht_cents -- PU imposé (ajout)\n    )\n    select\n'),
    ('public.persist_estimate_creation_atomic(uuid,uuid,uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure, 1,
      E'      item.h_mo_chantier_per_unit\n    from jsonb_to_recordset(p_items) as item(\n',
      E'      item.h_mo_chantier_per_unit,\n      item.imposed_pu_ht_cents -- PU imposé (ajout)\n    from jsonb_to_recordset(p_items) as item(\n'),
    ('public.persist_estimate_creation_atomic(uuid,uuid,uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure, 1,
      E'      h_mo_chantier_per_unit numeric\n    );\n    perform public.estimate_creation_replay_item_effects_for_writer(\n',
      E'      h_mo_chantier_per_unit numeric,\n      imposed_pu_ht_cents integer -- PU imposé (ajout)\n    );\n    perform public.estimate_creation_replay_item_effects_for_writer(\n')
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected estimate creation function: % (%)', edit.target, left(edit.old_text, 60);
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

commit;
