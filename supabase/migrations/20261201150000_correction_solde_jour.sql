-- =====================================================================
-- Correction du SOLDE d'une journée, sans toucher aux heures pointées.
--   pointages.solde_corrige_minutes : remplace le bilan calculé du jour
--   (NULL = calcul normal). Les heures restent telles que pointées.
--   pointages.motif_correction : raison (démarche, congé déjà pris…).
-- =====================================================================

ALTER TABLE public.pointages
    ADD COLUMN IF NOT EXISTS solde_corrige_minutes INT,
    ADD COLUMN IF NOT EXISTS motif_correction TEXT;

-- Détail jour par jour : le solde corrigé remplace le calcul ; une journée
-- corrigée n'est plus signalée « arrivée après 09:00 ».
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
           h.libelle, c.minutes_dues, c.minutes_travaillees,
           CASE WHEN c.jour_repos THEN c.bilan_minutes
                ELSE COALESCE(p.solde_corrige_minutes, c.bilan_minutes) END,
           CASE WHEN c.jour_repos AND NOT c.a_verifier THEN c.minutes_travaillees END,
           c.retard_minutes
    FROM public.pointages p
    CROSS JOIN LATERAL public.calc_journee_v4(p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree) c
    CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
    WHERE p.user_id = _user_id
      AND p.date BETWEEN _debut AND _fin
      AND p.heure_pointage IS NOT NULL
      AND p.statut IN ('present', 'retard')
      AND (p.heure_sortie IS NOT NULL OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
    ORDER BY p.date
$$;
REVOKE EXECUTE ON FUNCTION public._heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

-- Trigger : temps_supplementaire suit le solde corrigé quand il existe.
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
    NEW.bilan_jour_minutes := COALESCE(NEW.solde_corrige_minutes, c.bilan_minutes);
    NEW.temps_supplementaire := COALESCE(ROUND(COALESCE(NEW.solde_corrige_minutes, c.bilan_minutes) / 60.0, 2), 0);
    IF NEW.statut IN ('present', 'retard') AND NEW.heure_pointage IS NOT NULL THEN
        NEW.retard_minutes := c.retard_minutes;
        NEW.statut := CASE WHEN c.retard_minutes > 0 THEN 'retard' ELSE 'present' END::public.pointage_statut;
    END IF;
    RETURN NEW;
END;
$$;

-- Pour l'admin (et le futur bouton dans l'écran) : corriger / annuler.
CREATE OR REPLACE FUNCTION public.corriger_solde_jour(_pointage_id UUID, _minutes INT, _motif TEXT)
RETURNS public.pointages
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE v_row public.pointages;
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN RAISE EXCEPTION 'Accès admin requis'; END IF;
    UPDATE public.pointages
    SET solde_corrige_minutes = _minutes,          -- NULL = revenir au calcul normal
        motif_correction = CASE WHEN _minutes IS NULL THEN NULL ELSE _motif END
    WHERE id = _pointage_id RETURNING * INTO v_row;
    IF v_row.id IS NULL THEN RAISE EXCEPTION 'Pointage introuvable'; END IF;
    RETURN v_row;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.corriger_solde_jour(UUID, INT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.corriger_solde_jour(UUID, INT, TEXT) TO authenticated;
