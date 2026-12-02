-- =====================================================================
--  VÉRIFICATION DES HEURES SUP — Ahmed Ben Mansour
--  À lancer dans Supabase > SQL Editor.
--  Lancez les blocs UN PAR UN : sélectionnez le bloc, puis "Run".
--  Les blocs 1, 2 et 3 ne modifient rien. Seul le bloc 4 modifie.
-- =====================================================================


-- ---------------------------------------------------------------------
-- BLOC 1 — Résumé : mon solde maintenant, avant, et "si missions"
-- ---------------------------------------------------------------------
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
),
j AS (
  SELECT d.*, p.heure_debut_pause AS dp, p.heure_fin_pause AS fp, p.heure_sortie AS s_brut,
         p.pause_prise_declaree AS pd
  FROM moi
  CROSS JOIN LATERAL public._heures_sup_detail(moi.id, DATE '2026-08-01', (now() AT TIME ZONE 'Africa/Tunis')::date) d
  JOIN public.pointages p ON p.id = d.pointage_id
),
si_mission AS (
  SELECT j.pointage_id, c.bilan_minutes AS bilan_08h
  FROM j CROSS JOIN LATERAL public.calc_journee_v4(j.jour, TIME '08:00', j.dp, j.fp, j.s_brut, j.pd) c
  WHERE j.arrivee_apres_9h
)
SELECT
  (SELECT public.hhmm_signe(COALESCE(SUM(s.temps_supplementaire) * 60, 0)::int)
     FROM public.sauvegarde_pointages_v3 s, moi
     WHERE s.user_id = moi.id AND s.date >= DATE '2026-08-01')            AS ancien_solde,
  public.hhmm_signe(COALESCE(SUM(j.bilan_minutes), 0)::int)              AS solde_actuel,
  COUNT(*) FILTER (WHERE j.bilan_minutes IS NOT NULL)                    AS jours_comptes,
  public.hhmm_signe(COALESCE(SUM(j.retard_minutes), 0)::int)             AS total_retards,
  COUNT(*) FILTER (WHERE j.arrivee_apres_9h)                             AS arrivees_apres_9h,
  public.hhmm_signe((COALESCE(SUM(j.bilan_minutes) FILTER (WHERE NOT j.arrivee_apres_9h), 0)
                     + COALESCE((SELECT SUM(bilan_08h) FROM si_mission), 0))::int)
                                                                          AS solde_si_toutes_missions,
  COUNT(*) FILTER (WHERE j.sortie_supposee)                              AS sorties_non_pointees,
  COUNT(*) FILTER (WHERE j.pause_source = 'non_prise')                   AS pauses_non_pointees,
  COUNT(*) FILTER (WHERE j.jour_repos AND j.minutes_repos IS NOT NULL)   AS samedis_payes_double
FROM j;


-- ---------------------------------------------------------------------
-- BLOC 2 — Jour par jour, avec le cumul
-- (pour voir exactement où le solde monte et descend)
-- ---------------------------------------------------------------------
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
)
SELECT
  (ARRAY['lun','mar','mer','jeu','ven','sam','dim'])[extract(isodow FROM d.jour)] || ' ' || to_char(d.jour, 'DD/MM')                                 AS jour,
  to_char(d.arrivee, 'HH24:MI')                               AS arrivee,
  coalesce(to_char(d.debut_pause, 'HH24:MI'), '—') || ' → ' ||
  coalesce(to_char(d.fin_pause, 'HH24:MI'), '—')             AS pause,
  to_char(d.sortie, 'HH24:MI') || CASE WHEN d.sortie_supposee THEN ' (supposée)' ELSE '' END AS sortie,
  public.hhmm_signe(d.minutes_dues)                           AS du,
  public.hhmm_signe(d.minutes_travaillees)                    AS travaille,
  CASE WHEN d.jour_repos THEN 'samedi/repos ×2'
       ELSE public.hhmm_signe(d.bilan_minutes) END            AS bilan_jour,
  public.hhmm_signe(SUM(COALESCE(d.bilan_minutes, 0)) OVER (ORDER BY d.jour)::int) AS cumul,
  CASE WHEN d.arrivee_apres_9h THEN '⚠ après 09:00' ELSE '' END ||
  CASE WHEN d.pause_source = 'non_prise' THEN ' · pause non pointée (+60)' ELSE '' END ||
  CASE WHEN d.retard_minutes > 0 THEN ' · retard ' || d.retard_minutes || ' min' ELSE '' END AS remarques
FROM moi
CROSS JOIN LATERAL public._heures_sup_detail(moi.id, DATE '2026-08-01', (now() AT TIME ZONE 'Africa/Tunis')::date) d
ORDER BY d.jour;


-- ---------------------------------------------------------------------
-- BLOC 3 — Mes arrivées après 09:00 : bilan actuel vs "si mission"
-- Notez les dates qui étaient pour le travail (démarche, banque, client…)
-- ---------------------------------------------------------------------
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
)
SELECT
  d.jour                                            AS date,
  (ARRAY['lun','mar','mer','jeu','ven','sam','dim'])[extract(isodow FROM d.jour)] || ' ' || to_char(d.jour, 'DD/MM')                       AS jour,
  to_char(p.heure_pointage, 'HH24:MI')              AS arrivee,
  to_char(d.sortie, 'HH24:MI')                      AS sortie,
  public.hhmm_signe(d.bilan_minutes)                AS bilan_actuel,
  public.hhmm_signe(c.bilan_minutes)                AS bilan_si_mission_08h00,
  public.hhmm_signe(c.bilan_minutes - d.bilan_minutes) AS gain
FROM moi
CROSS JOIN LATERAL public._heures_sup_detail(moi.id, DATE '2026-08-01', (now() AT TIME ZONE 'Africa/Tunis')::date) d
JOIN public.pointages p ON p.id = d.pointage_id
CROSS JOIN LATERAL public.calc_journee_v4(d.jour, TIME '08:00', p.heure_debut_pause, p.heure_fin_pause,
                                          p.heure_sortie, p.pause_prise_declaree) c
WHERE d.arrivee_apres_9h
ORDER BY d.jour;


-- ---------------------------------------------------------------------
-- BLOC 4 — APPLIQUER (modifie la base) — seulement après vérification
-- Mettez entre les parenthèses les dates qui étaient des missions,
-- format 'AAAA-MM-JJ'. L'arrivée devient 08:00 ; l'heure réelle est
-- gardée dans le commentaire. Tout est recalculé automatiquement.
-- ---------------------------------------------------------------------
/*
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
)
UPDATE public.pointages p
SET commentaire   = trim(coalesce(p.commentaire, '') || ' [Mission : arrivée réelle '
                         || to_char(p.heure_pointage, 'HH24:MI') || ', comptée 08:00]'),
    heure_pointage = TIME '08:00'
FROM moi
WHERE p.user_id = moi.id
  AND p.heure_pointage > TIME '09:00'
  AND p.date IN (
      DATE '2026-09-15',      -- ← remplacez par VOS dates
      DATE '2026-10-02'
  )
RETURNING p.date, p.commentaire;

-- puis mettez à jour le bilan de l'année et relancez le BLOC 1 :
SELECT (public._generer_bilan_heures_sup(id, 2026, NULL)).heures AS solde_annee_en_heures
FROM public.profiles
WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
  AND concat_ws(' ', prenom, nom) ILIKE '%mansour%';
*/
