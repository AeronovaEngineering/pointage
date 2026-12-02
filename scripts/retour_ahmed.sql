-- =====================================================================
--  Ahmed Ben Mansour — remettre les heures pointées d'origine
--  et corriger le SOLDE des 4 journées à la place.
--  Prérequis : migration 20261201150000_correction_solde_jour.sql poussée.
--  Supabase > SQL Editor : collez tout et "Run".
-- =====================================================================
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
),
-- Heures d'origine relues dans le commentaire « [Corrigé 01/12 : pointé A → S ; …] »
orig AS (
  SELECT p.id, p.date,
         NULLIF(m[1], '—')::time AS arrivee,
         NULLIF(m[2], '—')::time AS sortie,
         trim(regexp_replace(p.commentaire, '\s*\[Corrigé 01/12 :[^\]]*\]', '')) AS commentaire_propre
  FROM public.pointages p, moi,
       LATERAL regexp_match(p.commentaire, 'pointé (\d\d:\d\d|—) → (\d\d:\d\d|—)') m
  WHERE p.user_id = moi.id
    AND p.date IN (DATE '2026-10-05', DATE '2026-10-23', DATE '2026-11-11', DATE '2026-11-19')
    AND p.commentaire LIKE '%[Corrigé 01/12 :%'
),
v(jour, motif, pause_ecrasee) AS (VALUES
  (DATE '2026-10-05', 'Présent à 08:10, pointage non corrigé',              false),
  (DATE '2026-10-23', 'Présent à 08:10, pointage non corrigé',              false),
  (DATE '2026-11-11', 'Absence déjà prise sur congé : journée normale',     true),
  (DATE '2026-11-19', 'Démarche administrative : journée normale',          true)
),
calc AS (
  SELECT o.*, v.motif, v.pause_ecrasee, p.heure_debut_pause, p.heure_fin_pause, p.pause_prise_declaree,
         CASE
           WHEN v.jour IN (DATE '2026-11-11', DATE '2026-11-19') THEN 0     -- journée normale
           ELSE (SELECT c.bilan_minutes                                     -- comme arrivé à 08:10
                 FROM public.calc_journee_v4(o.date, TIME '08:10', p.heure_debut_pause,
                      p.heure_fin_pause, o.sortie, p.pause_prise_declaree) c)
         END AS solde
  FROM orig o JOIN v ON v.jour = o.date JOIN public.pointages p ON p.id = o.id
)
UPDATE public.pointages p
SET heure_pointage        = calc.arrivee,
    heure_sortie          = calc.sortie,
    -- 11/11 et 19/11 : la pause avait été remplacée par 12:00–13:00 et
    -- l'heure exacte n'est pas récupérable : on la vide (sans effet sur le
    -- solde, qui est fixé ci-dessous).
    heure_debut_pause     = CASE WHEN calc.pause_ecrasee THEN NULL ELSE p.heure_debut_pause END,
    heure_fin_pause       = CASE WHEN calc.pause_ecrasee THEN NULL ELSE p.heure_fin_pause END,
    commentaire           = NULLIF(calc.commentaire_propre, ''),
    solde_corrige_minutes = calc.solde,
    motif_correction      = calc.motif
FROM calc
WHERE p.id = calc.id
RETURNING p.date,
          to_char(p.heure_pointage, 'HH24:MI') AS arrivee,
          coalesce(to_char(p.heure_sortie, 'HH24:MI'), '—') AS sortie,
          public.hhmm_signe(p.solde_corrige_minutes) AS solde_du_jour,
          p.motif_correction;


-- 2e Run : mettre à jour le bilan 2026, puis relancer le BLOC 1 de verif_ahmed.sql
-- SELECT (public._generer_bilan_heures_sup(id, 2026, NULL)).heures AS solde_annee_en_heures
-- FROM public.profiles
-- WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%' AND concat_ws(' ', prenom, nom) ILIKE '%mansour%';
