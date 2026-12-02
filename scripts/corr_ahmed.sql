-- =====================================================================
--  CORRECTIONS — Ahmed Ben Mansour (validées le 01/12/2026)
--  Supabase > SQL Editor : collez tout et "Run".
--  Les heures pointées d'origine sont gardées dans le commentaire.
-- =====================================================================
WITH moi AS (
  SELECT id FROM public.profiles
  WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%'
    AND concat_ws(' ', prenom, nom) ILIKE '%mansour%'
  LIMIT 1
),
v(jour, arrivee, debut_pause, fin_pause, sortie, motif) AS (VALUES
  (DATE '2026-10-05', TIME '08:10', NULL::time,   NULL::time,   NULL::time,   'présent à 08:10, pointage non corrigé'),
  (DATE '2026-10-23', TIME '08:10', NULL::time,   NULL::time,   NULL::time,   'présent à 08:10, pointage non corrigé'),
  (DATE '2026-11-11', TIME '08:00', TIME '12:00', TIME '13:00', TIME '17:00', 'absence déjà prise sur congé : journée normale'),
  (DATE '2026-11-19', TIME '08:00', TIME '12:00', TIME '13:00', TIME '17:00', 'démarche administrative : journée normale')
)
UPDATE public.pointages p
SET commentaire = trim(coalesce(p.commentaire, '') || ' [Corrigé 01/12 : pointé '
                    || coalesce(to_char(p.heure_pointage, 'HH24:MI'), '—') || ' → '
                    || coalesce(to_char(p.heure_sortie, 'HH24:MI'), '—') || ' ; ' || v.motif || ']'),
    heure_pointage    = v.arrivee,
    heure_debut_pause = COALESCE(v.debut_pause, p.heure_debut_pause),
    heure_fin_pause   = COALESCE(v.fin_pause,   p.heure_fin_pause),
    heure_sortie      = COALESCE(v.sortie,      p.heure_sortie)
FROM moi, v
WHERE p.user_id = moi.id AND p.date = v.jour
RETURNING p.date, to_char(p.heure_pointage, 'HH24:MI') AS arrivee,
          to_char(p.heure_sortie, 'HH24:MI') AS sortie, p.temps_supplementaire AS heures_jour, p.commentaire;

-- Ensuite (2e Run) : met à jour le bilan de l'année, puis relancez le BLOC 1
-- de verif_ahmed.sql pour voir le nouveau solde.
-- SELECT (public._generer_bilan_heures_sup(id, 2026, NULL)).heures AS solde_annee_en_heures
-- FROM public.profiles
-- WHERE concat_ws(' ', prenom, nom) ILIKE '%ahmed%' AND concat_ws(' ', prenom, nom) ILIKE '%mansour%';
