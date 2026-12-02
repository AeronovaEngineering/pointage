-- =====================================================================
--  Ahmed Ben Mansour — réglage final 2026  (aucun plafond)
--   * +2 h en septembre, +1 h en octobre
--   * retards : 12 h déduites au lieu du total -> différence rendue en novembre
--  Rien sur « plafonds_retard ». Utilise la table heures_sup_planchers
--  (minimums de novembre + ajouts) et la recrée si elle a été supprimée.
--  SQL Editor : collez tout et "Run". Peut être relancé sans risque.
-- =====================================================================

-- 0a. Réglage « salaire ÷ 22 » (si la migration 20261201170000 n'est pas passée)
ALTER TABLE public.parametres_bureau
    ADD COLUMN IF NOT EXISTS jours_reference_heures_sup INT NOT NULL DEFAULT 22;

-- 0b. Table des minimums / ajouts par mois (recréée seulement si absente)
CREATE TABLE IF NOT EXISTS public.heures_sup_planchers (
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    mois DATE NOT NULL,
    minutes_min INT,
    ajout_minutes INT NOT NULL DEFAULT 0,
    motif TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, mois)
);
ALTER TABLE public.heures_sup_planchers ADD COLUMN IF NOT EXISTS ajout_minutes INT NOT NULL DEFAULT 0;
ALTER TABLE public.heures_sup_planchers ALTER COLUMN minutes_min DROP NOT NULL;
ALTER TABLE public.heures_sup_planchers ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.heures_sup_planchers TO authenticated;
GRANT ALL ON public.heures_sup_planchers TO service_role;
DROP POLICY IF EXISTS "hs_planchers_admin" ON public.heures_sup_planchers;
CREATE POLICY "hs_planchers_admin" ON public.heures_sup_planchers FOR ALL TO authenticated
    USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));

-- 1. Minimums de novembre (remis seulement s'ils manquent)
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
  SET minutes_min = COALESCE(public.heures_sup_planchers.minutes_min, EXCLUDED.minutes_min);

-- 2. Ajouts d'Ahmed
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
ON CONFLICT (user_id, mois) DO UPDATE SET ajout_minutes = EXCLUDED.ajout_minutes, motif = EXCLUDED.motif;

WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
),
r AS (
  SELECT moi.id, (public._calculer_heures_sup_annuelles(moi.id, 2026)->>'retard_minutes')::int AS retards
  FROM moi
)
INSERT INTO public.heures_sup_planchers (user_id, mois, minutes_min, ajout_minutes, motif)
SELECT r.id, DATE '2026-11-01', NULL, GREATEST(0, r.retards - 12 * 60),
       'Retards : 12 h déduites sur ' || public.hhmm_signe(r.retards) || ', différence rendue'
FROM r
ON CONFLICT (user_id, mois) DO UPDATE SET ajout_minutes = EXCLUDED.ajout_minutes,
  motif = coalesce(split_part(public.heures_sup_planchers.motif, ' | ', 1) || ' | ', '') || EXCLUDED.motif;

SELECT COUNT(*) FROM public._generer_bilan_heures_sup(
  (SELECT id FROM public.profiles WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
     AND concat_ws(' ', prenom, nom) ILIKE '%mansour%' LIMIT 1), 2026, NULL);

-- 3. Bilans 2026 de tout le monde recalculés
SELECT COUNT(*) FROM public._generer_bilans_heures_sup_annee(2026, NULL);

-- Résultat (Ahmed)
SELECT to_char((m->>'mois')::date, 'MM/YYYY')                     AS mois,
       public.hhmm_signe(coalesce((m->>'minutes_ajout')::int, 0))  AS ajout,
       public.hhmm_signe((m->>'minutes_net')::int)                 AS heures_sup,
       public.hhmm_signe((m->>'cumul_minutes')::int)               AS cumul
FROM public.bilans_heures_sup b
JOIN public.profiles pr ON pr.id = b.user_id
CROSS JOIN LATERAL jsonb_array_elements(b.details->'par_mois') m
WHERE b.annee = 2026
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%ahmed%'
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%mansour%'
UNION ALL
SELECT 'TOTAL', '', public.hhmm_signe(b.minutes_net), to_char(b.montant_total, 'FM999990.000') || ' DT'
FROM public.bilans_heures_sup b JOIN public.profiles pr ON pr.id = b.user_id
WHERE b.annee = 2026
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%ahmed%'
  AND concat_ws(' ', pr.prenom, pr.nom) ILIKE '%mansour%';
