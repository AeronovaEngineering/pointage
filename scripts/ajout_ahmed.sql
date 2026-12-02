-- =====================================================================
--  Ahmed Ben Mansour — heures ajoutées au solde
--  Septembre 2026 : +2 h · Octobre 2026 : +1 h
--  Prérequis : migration 20261201170000_taux22_et_ajouts.sql poussée.
--  Supabase > SQL Editor : collez tout et "Run".
-- =====================================================================
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
)
INSERT INTO public.heures_sup_planchers (user_id, mois, minutes_min, ajout_minutes, motif)
SELECT moi.id, v.mois, NULL, v.minutes, v.motif
FROM moi, (VALUES
  (DATE '2026-09-01', 120, 'Ajout validé : +2 h'),
  (DATE '2026-10-01',  60, 'Ajout validé : +1 h')
) v(mois, minutes, motif)
ON CONFLICT (user_id, mois) DO UPDATE
  SET ajout_minutes = EXCLUDED.ajout_minutes,
      motif = coalesce(public.heures_sup_planchers.motif || ' · ', '') || EXCLUDED.motif;

SELECT COUNT(*) FROM public._generer_bilan_heures_sup(
  (SELECT id FROM public.profiles WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
     AND concat_ws(' ', prenom, nom) ILIKE '%mansour%' LIMIT 1), 2026, NULL);

-- Résultat : heures sup. et cumul par mois
SELECT to_char((m->>'mois')::date, 'MM/YYYY')            AS mois,
       public.hhmm_signe((m->>'minutes_net')::int)        AS heures_sup,
       public.hhmm_signe((m->>'cumul_minutes')::int)      AS cumul
FROM public.bilans_heures_sup b
JOIN public.profiles pr ON pr.id = b.user_id
CROSS JOIN LATERAL jsonb_array_elements(b.details->'par_mois') m
WHERE b.annee = 2026
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%ahmed%'
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%mansour%'
ORDER BY (m->>'mois')::date;
