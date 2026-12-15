-- =====================================================================
-- 1. Heures sup. payées × 1 aussi pour 2026 (décision de la direction).
-- 2. Note de correction : une sortie non pointée (vide ou 22:00 automatique)
--    est écrite « non pointée » et non « 22:00 ».
-- =====================================================================

INSERT INTO public.heures_sup_majorations (annee, majoration, motif)
VALUES (2026, 1.00, 'Décision de la direction : heures sup. payées × 1'),
       (2027, 1.00, 'Décision de la direction : heures sup. payées × 1')
ON CONFLICT (annee) DO UPDATE SET majoration = EXCLUDED.majoration, motif = EXCLUDED.motif;

-- Réglage général aussi à × 1 (pour les années suivantes)
UPDATE public.parametres_bureau SET majoration_heures_sup = 1.00 WHERE id = 1;

-- Approbation : 0,5 jour pour une demi-journée ; correction de pointage appliquée au jour concerné
CREATE OR REPLACE FUNCTION public.approuver_demande(
  _demande_id UUID,
  _commentaire TEXT DEFAULT NULL
)
RETURNS SETOF public.demandes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _user_id UUID;
  _type TEXT;
  _date_debut DATE;
  _date_fin DATE;
  _demi TEXT;
  _sortie TIME;
  _pause INT;
  p public.pointages;
  _debut_pause TIME;
  _solde_actuel DECIMAL;
  _duree_jours DECIMAL;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Accès admin requis';
  END IF;

  SELECT user_id, type, date_debut, date_fin, demi_journee, heure_sortie, pause_minutes
    INTO _user_id, _type, _date_debut, _date_fin, _demi, _sortie, _pause
  FROM public.demandes
  WHERE id = _demande_id AND statut = 'en_attente';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demande introuvable ou déjà traitée';
  END IF;

  -- Correction de pointage : le jour est corrigé avant de valider la demande
  IF _type = 'correction_pointage' THEN
    SELECT * INTO p FROM public.pointages WHERE user_id = _user_id AND date = _date_debut;
    IF p.id IS NULL OR p.heure_pointage IS NULL THEN
      RAISE EXCEPTION 'Aucun pointage d''arrivée ce jour-là : rien à corriger';
    END IF;
    IF _sortie IS NOT NULL AND _sortie <= p.heure_pointage THEN
      RAISE EXCEPTION 'La sortie (%) doit être après l''arrivée (%)', to_char(_sortie, 'HH24:MI'), to_char(p.heure_pointage, 'HH24:MI');
    END IF;
    _debut_pause := COALESCE(p.heure_debut_pause, TIME '12:00');
    UPDATE public.pointages
    SET heure_sortie = COALESCE(_sortie, heure_sortie),
        heure_debut_pause = CASE WHEN _pause IS NULL THEN heure_debut_pause
                                 WHEN _pause = 0 THEN NULL ELSE _debut_pause END,
        heure_fin_pause = CASE WHEN _pause IS NULL THEN heure_fin_pause
                               WHEN _pause = 0 THEN NULL ELSE _debut_pause + make_interval(mins => _pause) END,
        pause_prise_declaree = CASE WHEN _pause IS NULL THEN pause_prise_declaree ELSE false END,
        commentaire = trim(coalesce(commentaire, '') || ' [Corrigé sur demande : sortie '
            || CASE WHEN p.heure_sortie IS NULL OR p.heure_sortie = TIME '22:00' THEN 'non pointée'
                    ELSE to_char(p.heure_sortie, 'HH24:MI') END || ' → ' || coalesce(to_char(_sortie, 'HH24:MI'), 'inchangée')
            || CASE WHEN _pause IS NULL THEN '' ELSE ', pause ' || _pause || ' min' END || ']')
    WHERE id = p.id;
  END IF;

  UPDATE public.demandes
  SET statut = 'approuve',
      commentaire_admin = _commentaire,
      updated_at = NOW()
  WHERE id = _demande_id;

  IF _type = 'conge_annuel' THEN
    _duree_jours := CASE WHEN _demi IS NOT NULL THEN 0.5 ELSE (_date_fin - _date_debut) + 1 END;

    SELECT solde_actuel INTO _solde_actuel
    FROM public.solde_conges
    WHERE user_id = _user_id;

    IF _solde_actuel IS NULL THEN
      RAISE EXCEPTION 'Solde de congés introuvable';
    END IF;

    IF _solde_actuel < _duree_jours THEN
      RAISE EXCEPTION 'Solde insuffisant: % jours disponibles, % jours demandés', _solde_actuel, _duree_jours;
    END IF;

    UPDATE public.solde_conges
    SET solde_actuel = solde_actuel - _duree_jours,
        historique = historique || jsonb_build_object(
          'date', NOW(),
          'type', 'deduction',
          'motif', CASE WHEN _demi IS NOT NULL THEN 'Demi-journée de congé approuvée' ELSE 'Congé approuvé' END,
          'jours', -_duree_jours,
          'demande_id', _demande_id
        ),
        updated_at = NOW()
    WHERE user_id = _user_id;

    UPDATE public.demandes
    SET jours_deduits = _duree_jours
    WHERE id = _demande_id;
  END IF;

  -- Demi-journée : si la journée est déjà pointée, son solde d'heures est recalculé
  IF _demi IS NOT NULL THEN
    PERFORM public._recalculer_jour(_user_id, _date_debut);
  END IF;

  RETURN QUERY SELECT * FROM public.demandes WHERE id = _demande_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.approuver_demande(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approuver_demande(UUID, TEXT) TO authenticated;



-- Notes déjà écrites : « sortie 22:00 → » devient « sortie non pointée → »
UPDATE public.pointages
SET commentaire = replace(commentaire, '[Corrigé sur demande : sortie 22:00 →', '[Corrigé sur demande : sortie non pointée →')
WHERE commentaire LIKE '%[Corrigé sur demande : sortie 22:00 →%';

-- Bilans 2026 (brouillons) recalculés au nouveau taux
SELECT COUNT(*) FROM public._generer_bilans_heures_sup_annee(2026, NULL);
