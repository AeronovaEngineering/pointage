-- =====================================================================
--  HEURES SUP — correction pour tout le monde (une seule exécution)
--  Prérequis : supabase db push (migrations jusqu'à 20261201160000).
--  Supabase > SQL Editor : collez tout et "Run".
--
--  Règles : journée 08:00–17:00, 60 min de pause (8 h dues) ; août 2026
--  08:00–14:00 sans pause (6 h). Pause pointée de moins de 60 min = durée
--  réelle. Chaque minute en plus ou en moins compte.
--  Novembre 2026 : jamais moins que les heures sup. connues ci-dessous.
-- =====================================================================

-- 1. Heures sup. connues pour novembre 2026 (minimum garanti)
WITH connu(prenom_like, nom_like, heures) AS (VALUES
  ('amine', NULL,      13.00),
  ('ahmed', 'mansour',  6.25),
  ('baha',  NULL,      10.00)
)
INSERT INTO public.heures_sup_planchers (user_id, mois, minutes_min, motif)
SELECT pr.id, DATE '2026-11-01', ROUND(c.heures * 60)::int,
       'Heures sup. de novembre connues : ' || c.heures || ' h'
FROM connu c
JOIN public.profiles pr
  ON concat_ws(' ', pr.prenom, pr.nom) ILIKE '%' || c.prenom_like || '%'
 AND (c.nom_like IS NULL OR concat_ws(' ', pr.prenom, pr.nom) ILIKE '%' || c.nom_like || '%')
WHERE NOT public.is_admin(pr.id)
ON CONFLICT (user_id, mois) DO UPDATE
  SET minutes_min = EXCLUDED.minutes_min, motif = EXCLUDED.motif;

-- 2. Recalcul des bilans 2026 de tout le monde (brouillons ; un bilan validé n'est pas touché)
SELECT COUNT(*) AS bilans_recalcules FROM public._generer_bilans_heures_sup_annee(2026, NULL);

-- 3. Résultat : par personne et par mois
--    ancien   = ce que l'ancien système avait compté
--    calcul   = nouveau calcul à la minute (retards déduits)
--    minimum  = heures connues (novembre)
--    retenu   = ce qui compte dans le solde
WITH ancien AS (
  SELECT s.user_id, date_trunc('month', s.date)::date AS mois,
         ROUND(SUM(s.temps_supplementaire) * 60)::int AS minutes
  FROM public.sauvegarde_pointages_v3 s
  GROUP BY 1, 2
),
lignes AS (
  SELECT trim(concat_ws(' ', pr.prenom, pr.nom))           AS employe,
         (m->>'mois')::date                                AS mois,
         a.minutes                                         AS ancien,
         (m->>'minutes_calcul')::int                       AS calcul,
         (m->>'minutes_plancher')::int                     AS minimum,
         (m->>'minutes_net')::int                          AS retenu,
         (m->>'jours_repos')::int                          AS samedis
  FROM public.bilans_heures_sup b
  JOIN public.profiles pr ON pr.id = b.user_id
  CROSS JOIN LATERAL jsonb_array_elements(b.details->'par_mois') m
  LEFT JOIN ancien a ON a.user_id = b.user_id AND a.mois = (m->>'mois')::date
  WHERE b.annee = 2026 AND NOT public.is_admin(b.user_id)
)
SELECT employe,
       to_char(mois, 'MM/YYYY')                                  AS mois,
       coalesce(public.hhmm_signe(ancien), '—')                  AS ancien,
       public.hhmm_signe(calcul)                                 AS calcul,
       coalesce(public.hhmm_signe(minimum), '')                  AS minimum,
       public.hhmm_signe(retenu)                                 AS retenu,
       CASE WHEN samedis > 0 THEN samedis || ' j (×2)' ELSE '' END AS samedis
FROM lignes
UNION ALL
SELECT employe, 'TOTAL',
       public.hhmm_signe(SUM(coalesce(ancien, 0))::int),
       public.hhmm_signe(SUM(calcul)::int), '',
       public.hhmm_signe(SUM(retenu)::int),
       CASE WHEN SUM(samedis) > 0 THEN SUM(samedis) || ' j (×2)' ELSE '' END
FROM lignes GROUP BY employe
ORDER BY 1, 2;
