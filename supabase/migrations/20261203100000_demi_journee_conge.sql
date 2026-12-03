-- =====================================================================
-- Demandes : demi-journée de congé (matin / après-midi), motif facultatif.
--  * demandes.demi_journee : NULL (journée(s) entière(s)), 'matin' ou 'apres_midi'
--  * approbation : une demi-journée retire 0,5 jour du solde de congés
--  * heures sup. : un jour avec demi-journée approuvée n'est dû qu'à moitié
--    (4 h au lieu de 8 h), sinon les 4 h de congé compteraient en négatif
--  * fiche de paie : la demi-journée compte 0,5 jour de congé
-- =====================================================================

ALTER TABLE public.demandes
    ADD COLUMN IF NOT EXISTS demi_journee TEXT;
ALTER TABLE public.demandes DROP CONSTRAINT IF EXISTS demandes_demi_journee_check;
ALTER TABLE public.demandes ADD CONSTRAINT demandes_demi_journee_check
    CHECK (demi_journee IS NULL OR demi_journee IN ('matin', 'apres_midi'));

-- Une demi-journée porte sur un seul jour
CREATE OR REPLACE FUNCTION public.trg_demande_demi_journee()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.demi_journee IS NOT NULL THEN
        IF NEW.type::text NOT IN ('conge_annuel', 'absence_exceptionnelle') THEN
            RAISE EXCEPTION 'La demi-journée concerne un congé ou une absence';
        END IF;
        NEW.date_fin := NEW.date_debut;
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_demandes_demi_journee ON public.demandes;
CREATE TRIGGER trg_demandes_demi_journee BEFORE INSERT OR UPDATE ON public.demandes
    FOR EACH ROW EXECUTE FUNCTION public.trg_demande_demi_journee();

-- Minutes « offertes » un jour de demi-journée de congé approuvée (la moitié du dû)
CREATE OR REPLACE FUNCTION public._credit_demi_journee(_user_id UUID, _jour DATE, _minutes_dues INT)
RETURNS INT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE WHEN EXISTS (
        SELECT 1 FROM public.demandes d
        WHERE d.user_id = _user_id AND d.statut = 'approuve' AND d.demi_journee IS NOT NULL
          AND d.type::text IN ('conge_annuel', 'absence_exceptionnelle')
          AND _jour BETWEEN d.date_debut AND d.date_fin
    ) THEN COALESCE(_minutes_dues, 0) / 2 ELSE 0 END
$$;
REVOKE EXECUTE ON FUNCTION public._credit_demi_journee(UUID, DATE, INT) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._heures_sup_detail(_user_id UUID, _debut DATE, _fin DATE)
RETURNS TABLE (
    pointage_id UUID, jour DATE, semaine DATE, statut TEXT,
    arrivee TIME, debut_pause TIME, fin_pause TIME, sortie TIME,
    sortie_supposee BOOLEAN, pause_minutes INT, pause_source TEXT,
    jour_repos BOOLEAN, a_verifier BOOLEAN, motif_verification TEXT, arrivee_apres_9h BOOLEAN,
    horaire TEXT, minutes_dues INT, minutes_travaillees INT,
    bilan_minutes INT, minutes_repos INT, retard_minutes INT
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
    SELECT p.id, p.date, date_trunc('week', p.date)::date, p.statut::text,
           p.heure_pointage, p.heure_debut_pause, p.heure_fin_pause, p.heure_sortie,
           c.sortie_supposee, c.pause_minutes, c.pause_source,
           c.jour_repos,
           c.a_verifier AND p.solde_corrige_minutes IS NULL,
           CASE WHEN p.solde_corrige_minutes IS NOT NULL
                THEN 'Solde corrigé : ' || coalesce(p.motif_correction, '')
                ELSE c.motif_verification END,
           (NOT c.jour_repos AND p.heure_pointage >= TIME '09:01' AND p.solde_corrige_minutes IS NULL),
           h.libelle, c.minutes_dues - COALESCE(dj.credit, 0), c.minutes_travaillees,
           CASE WHEN c.jour_repos THEN c.bilan_minutes
                ELSE COALESCE(p.solde_corrige_minutes, c.bilan_minutes + COALESCE(dj.credit, 0)) END,
           CASE WHEN c.jour_repos AND NOT c.a_verifier THEN c.minutes_travaillees END,
           c.retard_minutes
    FROM public.pointages p
    CROSS JOIN LATERAL public.calc_journee_v4(p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree) c
    CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
    LEFT JOIN LATERAL (SELECT public._credit_demi_journee(p.user_id, p.date, c.minutes_dues) AS credit) dj ON true
    WHERE p.user_id = _user_id
      AND p.date BETWEEN _debut AND _fin
      AND p.heure_pointage IS NOT NULL
      AND p.statut IN ('present', 'retard')
      AND (p.heure_sortie IS NOT NULL OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
    ORDER BY p.date
$$;
REVOKE EXECUTE ON FUNCTION public._heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_recalcul_pointage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE c RECORD;
BEGIN
    IF NEW.date < DATE '2026-08-01' THEN
        RETURN NEW;
    END IF;
    IF NEW.heure_sortie IS NULL AND NEW.solde_corrige_minutes IS NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE'
       AND NEW.date                  IS NOT DISTINCT FROM OLD.date
       AND NEW.heure_pointage        IS NOT DISTINCT FROM OLD.heure_pointage
       AND NEW.heure_debut_pause     IS NOT DISTINCT FROM OLD.heure_debut_pause
       AND NEW.heure_fin_pause       IS NOT DISTINCT FROM OLD.heure_fin_pause
       AND NEW.heure_sortie          IS NOT DISTINCT FROM OLD.heure_sortie
       AND NEW.pause_prise_declaree  IS NOT DISTINCT FROM OLD.pause_prise_declaree
       AND NEW.solde_corrige_minutes IS NOT DISTINCT FROM OLD.solde_corrige_minutes THEN
        RETURN NEW;
    END IF;
    SELECT * INTO c FROM public.calc_journee_v4(NEW.date, NEW.heure_pointage, NEW.heure_debut_pause,
        NEW.heure_fin_pause, NEW.heure_sortie, NEW.pause_prise_declaree);
    NEW.bilan_jour_minutes := COALESCE(NEW.solde_corrige_minutes,
        c.bilan_minutes + public._credit_demi_journee(NEW.user_id, NEW.date, c.minutes_dues));
    NEW.temps_supplementaire := COALESCE(ROUND(NEW.bilan_jour_minutes / 60.0, 2), 0);
    IF NEW.statut IN ('present', 'retard') AND NEW.heure_pointage IS NOT NULL THEN
        NEW.retard_minutes := c.retard_minutes;
        NEW.statut := CASE WHEN c.retard_minutes > 0 THEN 'retard' ELSE 'present' END::public.pointage_statut;
    END IF;
    RETURN NEW;
END;
$$;

-- Recalcule le solde d'une journée déjà pointée (après approbation d'une demi-journée)
CREATE OR REPLACE FUNCTION public._recalculer_jour(_user_id UUID, _jour DATE)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE c RECORD; p public.pointages;
BEGIN
    SELECT * INTO p FROM public.pointages WHERE user_id = _user_id AND date = _jour;
    IF p.id IS NULL OR p.date < DATE '2026-08-01' THEN RETURN; END IF;
    SELECT * INTO c FROM public.calc_journee_v4(p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree);
    UPDATE public.pointages
    SET bilan_jour_minutes = COALESCE(p.solde_corrige_minutes,
            c.bilan_minutes + public._credit_demi_journee(_user_id, _jour, c.minutes_dues)),
        temps_supplementaire = COALESCE(ROUND(COALESCE(p.solde_corrige_minutes,
            c.bilan_minutes + public._credit_demi_journee(_user_id, _jour, c.minutes_dues)) / 60.0, 2), 0)
    WHERE id = p.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._recalculer_jour(UUID, DATE) FROM PUBLIC, anon, authenticated;

-- Approbation : 0,5 jour pour une demi-journée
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
  _solde_actuel DECIMAL;
  _duree_jours DECIMAL;
BEGIN
  IF NOT public.is_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Accès admin requis';
  END IF;

  SELECT user_id, type, date_debut, date_fin, demi_journee
    INTO _user_id, _type, _date_debut, _date_fin, _demi
  FROM public.demandes
  WHERE id = _demande_id AND statut = 'en_attente';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Demande introuvable ou déjà traitée';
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

-- Fiche de paie : une demi-journée compte 0,5 jour de congé
DO $do$
DECLARE
    v_def TEXT;
    v_old TEXT := 'LEAST(date_fin, v_mois_fin) - GREATEST(date_debut, v_mois_debut) + 1';
    v_new TEXT := 'CASE WHEN demi_journee IS NOT NULL THEN 0.5 ELSE LEAST(date_fin, v_mois_fin) - GREATEST(date_debut, v_mois_debut) + 1 END';
BEGIN
    SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'generer_fiche_paie'
    LIMIT 1;
    IF v_def IS NULL THEN
        RAISE NOTICE 'generer_fiche_paie introuvable : fiche de paie non modifiée';
    ELSIF position(v_new IN v_def) > 0 THEN
        RAISE NOTICE 'fiche de paie déjà à jour';
    ELSIF position(v_old IN v_def) > 0 THEN
        EXECUTE replace(v_def, v_old, v_new);
    ELSE
        RAISE NOTICE 'calcul des jours de congé non reconnu : fiche de paie non modifiée';
    END IF;
END
$do$;
