-- =====================================================================
-- Demi-journée de congé : horaires du jour
--   * Matin en congé      → travail 13:00 – 17:00 (août : 11:00 – 14:00)
--                           retard compté depuis 13:00 (statut « retard »
--                           après 13:30), pas de pause.
--   * Après-midi en congé → travail 08:00 – 12:00 (août : 08:00 – 11:00),
--                           pas de pause, sortie supposée 12:00 si non pointée.
--   * Dû du jour : la moitié (4 h ; 3 h en août). Chaque minute compte.
--   * Le pointage n'est plus bloqué un jour de demi-journée.
-- =====================================================================

-- Demi-journée approuvée ce jour-là ('matin' | 'apres_midi' | NULL)
CREATE OR REPLACE FUNCTION public._demi_journee(_user_id UUID, _jour DATE)
RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT d.demi_journee FROM public.demandes d
    WHERE d.user_id = _user_id AND d.statut = 'approuve' AND d.demi_journee IS NOT NULL
      AND d.type::text IN ('conge_annuel', 'absence_exceptionnelle')
      AND _jour BETWEEN d.date_debut AND d.date_fin
    ORDER BY d.created_at DESC LIMIT 1
$$;
REVOKE EXECUTE ON FUNCTION public._demi_journee(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._demi_journee(UUID, DATE) TO authenticated;

-- Horaire de travail d'une demi-journée
CREATE OR REPLACE FUNCTION public._horaire_demi(_jour DATE, _demi TEXT)
RETURNS TABLE (debut TIME, fin TIME, dues INT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE h RECORD; v_dues INT; v_moitie INT;
BEGIN
    SELECT * INTO h FROM public.horaire_du_jour(_jour);
    v_dues := (EXTRACT(EPOCH FROM (h.heure_fin - h.heure_debut)) / 60)::int - COALESCE(h.pause_minutes, 0);
    v_moitie := v_dues / 2;
    IF _demi = 'matin' THEN
        RETURN QUERY SELECT (h.heure_fin - make_interval(mins => v_moitie))::time, h.heure_fin, v_moitie;
    ELSE
        RETURN QUERY SELECT h.heure_debut, (h.heure_debut + make_interval(mins => v_moitie))::time, v_moitie;
    END IF;
END;
$$;

-- Solde et retard d'une journée (journée normale, demi-journée, correction manuelle)
CREATE OR REPLACE FUNCTION public._solde_journee(
    _user_id UUID, _jour DATE, _arrivee TIME, _debut_pause TIME, _fin_pause TIME,
    _sortie TIME, _pause_declaree BOOLEAN, _corrige INT
) RETURNS TABLE (bilan INT, retard INT, dues INT, travaille INT, demi TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
    c RECORD; hd RECORD;
    v_demi TEXT := public._demi_journee(_user_id, _jour);
    v_auto TIME;
    v_sortie TIME;
    v_trav INT;
BEGIN
    SELECT * INTO c FROM public.calc_journee_v4(_jour, _arrivee, _debut_pause, _fin_pause, _sortie,
        COALESCE(_pause_declaree, false));
    IF v_demi IS NULL OR c.jour_repos OR _arrivee IS NULL THEN
        RETURN QUERY SELECT COALESCE(_corrige, c.bilan_minutes), c.retard_minutes, c.minutes_dues,
                            c.minutes_travaillees, NULL::text;
        RETURN;
    END IF;
    SELECT * INTO hd FROM public._horaire_demi(_jour, v_demi);
    SELECT COALESCE(heure_sortie_auto, TIME '22:00') INTO v_auto FROM public.parametres_bureau WHERE id = 1;
    v_sortie := CASE WHEN _sortie IS NULL OR _sortie = COALESCE(v_auto, TIME '22:00') THEN hd.fin ELSE _sortie END;
    v_trav := GREATEST(0, (EXTRACT(EPOCH FROM (v_sortie - _arrivee)) / 60)::int);   -- pas de pause
    RETURN QUERY SELECT
        COALESCE(_corrige, v_trav - hd.dues),
        GREATEST(0, floor(EXTRACT(EPOCH FROM (_arrivee - hd.debut)) / 60)::int),
        hd.dues, v_trav, v_demi;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._solde_journee(UUID, DATE, TIME, TIME, TIME, TIME, BOOLEAN, INT) FROM PUBLIC, anon, authenticated;

-- Détail jour par jour (heures sup.)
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
           c.sortie_supposee,
           CASE WHEN s.demi IS NOT NULL THEN 0 ELSE c.pause_minutes END,
           CASE WHEN s.demi IS NOT NULL THEN 'sans' ELSE c.pause_source END,
           c.jour_repos,
           c.a_verifier AND p.solde_corrige_minutes IS NULL AND s.demi IS NULL,
           CASE WHEN p.solde_corrige_minutes IS NOT NULL
                THEN 'Solde corrigé : ' || coalesce(p.motif_correction, '')
                WHEN s.demi IS NOT NULL
                THEN 'Demi-journée de congé (' || CASE WHEN s.demi = 'matin' THEN 'matin' ELSE 'après-midi' END || ')'
                ELSE c.motif_verification END,
           (NOT c.jour_repos AND s.demi IS NULL AND p.heure_pointage >= TIME '09:01'
                AND p.solde_corrige_minutes IS NULL),
           h.libelle, s.dues, s.travaille,
           CASE WHEN c.jour_repos THEN c.bilan_minutes ELSE s.bilan END,
           CASE WHEN c.jour_repos AND NOT c.a_verifier THEN c.minutes_travaillees END,
           s.retard
    FROM public.pointages p
    CROSS JOIN LATERAL public.calc_journee_v4(p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree) c
    CROSS JOIN LATERAL public._solde_journee(p.user_id, p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree, p.solde_corrige_minutes) s
    CROSS JOIN LATERAL public.horaire_du_jour(p.date) h
    WHERE p.user_id = _user_id
      AND p.date BETWEEN _debut AND _fin
      AND p.heure_pointage IS NOT NULL
      AND p.statut IN ('present', 'retard')
      AND (p.heure_sortie IS NOT NULL OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
    ORDER BY p.date
$$;
REVOKE EXECUTE ON FUNCTION public._heures_sup_detail(UUID, DATE, DATE) FROM PUBLIC, anon, authenticated;

-- Trigger de recalcul à la sortie
CREATE OR REPLACE FUNCTION public.trg_recalcul_pointage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE s RECORD;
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
    SELECT * INTO s FROM public._solde_journee(NEW.user_id, NEW.date, NEW.heure_pointage,
        NEW.heure_debut_pause, NEW.heure_fin_pause, NEW.heure_sortie, NEW.pause_prise_declaree,
        NEW.solde_corrige_minutes);
    NEW.bilan_jour_minutes := s.bilan;
    NEW.temps_supplementaire := COALESCE(ROUND(s.bilan / 60.0, 2), 0);
    IF NEW.statut IN ('present', 'retard') AND NEW.heure_pointage IS NOT NULL THEN
        NEW.retard_minutes := s.retard;
    END IF;
    RETURN NEW;
END;
$$;

-- Statut « retard » : après début attendu + tolérance (13:30 un matin en congé)
CREATE OR REPLACE FUNCTION public.trg_statut_retard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_debut TIME;
    v_tol INT;
    v_demi TEXT;
BEGIN
    IF NEW.statut::text NOT IN ('present', 'retard') OR NEW.heure_pointage IS NULL THEN
        RETURN NEW;
    END IF;
    IF extract(isodow FROM NEW.date) IN (6, 7)
       OR EXISTS (SELECT 1 FROM public.jours_feries f WHERE f.date = NEW.date) THEN
        NEW.statut := 'present'::public.pointage_statut;
        RETURN NEW;
    END IF;
    v_demi := public._demi_journee(NEW.user_id, NEW.date);
    IF v_demi IS NOT NULL THEN
        SELECT hd.debut INTO v_debut FROM public._horaire_demi(NEW.date, v_demi) hd;
        NEW.retard_minutes := GREATEST(0, floor(EXTRACT(EPOCH FROM (NEW.heure_pointage - v_debut)) / 60)::int);
    ELSE
        SELECT h.heure_debut INTO v_debut FROM public.horaire_du_jour(NEW.date) h;
    END IF;
    SELECT tolerance_retard_minutes INTO v_tol FROM public.parametres_bureau WHERE id = 1;
    v_debut := COALESCE(v_debut, TIME '08:00');
    v_tol := COALESCE(v_tol, 30);
    NEW.statut := CASE
        WHEN NEW.heure_pointage > v_debut + make_interval(mins => v_tol) THEN 'retard'
        ELSE 'present'
    END::public.pointage_statut;
    RETURN NEW;
END;
$$;

-- Recalcul d'une journée déjà pointée (approbation / annulation d'une demi-journée)
CREATE OR REPLACE FUNCTION public._recalculer_jour(_user_id UUID, _jour DATE)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE s RECORD; p public.pointages;
BEGIN
    SELECT * INTO p FROM public.pointages WHERE user_id = _user_id AND date = _jour;
    IF p.id IS NULL OR p.heure_pointage IS NULL THEN RETURN; END IF;
    SELECT * INTO s FROM public._solde_journee(p.user_id, p.date, p.heure_pointage, p.heure_debut_pause,
        p.heure_fin_pause, p.heure_sortie, p.pause_prise_declaree, p.solde_corrige_minutes);
    UPDATE public.pointages
    SET retard_minutes = s.retard,
        statut = statut,   -- le trigger de statut recalcule « retard / présent »
        bilan_jour_minutes = CASE WHEN p.date >= DATE '2026-08-01'
                                   AND (p.heure_sortie IS NOT NULL OR p.solde_corrige_minutes IS NOT NULL
                                       OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
                                  THEN s.bilan ELSE bilan_jour_minutes END,
        temps_supplementaire = CASE WHEN p.date >= DATE '2026-08-01'
                                     AND (p.heure_sortie IS NOT NULL OR p.solde_corrige_minutes IS NOT NULL
                                       OR p.date < (now() AT TIME ZONE 'Africa/Tunis')::date)
                                    THEN COALESCE(ROUND(s.bilan / 60.0, 2), 0) ELSE temps_supplementaire END
    WHERE id = p.id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public._recalculer_jour(UUID, DATE) FROM PUBLIC, anon, authenticated;

-- Pointage : un jour de demi-journée n'est plus bloqué
DO $do$
DECLARE v_def TEXT; v_new TEXT;
BEGIN
    SELECT pg_get_functiondef(p.oid) INTO v_def
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'pointer_action' LIMIT 1;
    IF v_def IS NULL THEN
        RAISE NOTICE 'pointer_action introuvable';
    ELSIF v_def ~ 'demi_journee IS NULL' THEN
        RAISE NOTICE 'pointer_action déjà à jour';
    ELSE
        v_new := regexp_replace(v_def, '(date_fin\s*>=\s*v_date)(\s*\)\s*INTO\s+v_en_conge)',
                                '\1 AND demi_journee IS NULL\2');
        IF v_new = v_def THEN
            RAISE NOTICE 'contrôle de congé non reconnu dans pointer_action : non modifié';
        ELSE
            EXECUTE v_new;
        END IF;
    END IF;
END
$do$;

-- Journées déjà pointées avec une demi-journée approuvée : recalcul
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT p.user_id, p.date FROM public.pointages p
        WHERE p.heure_pointage IS NOT NULL
          AND public._demi_journee(p.user_id, p.date) IS NOT NULL
    LOOP
        PERFORM public._recalculer_jour(r.user_id, r.date);
    END LOOP;
END
$do$;
