-- =====================================================================
-- 1. Demande de correction de pointage
--    L'employé demande, pour un jour des 31 derniers jours où il a pointé
--    son arrivée : l'heure de sortie réelle et/ou la durée de pause prise.
--    À l'approbation, le pointage du jour est corrigé et tout est recalculé
--    (solde du jour, heures sup., bilan). L'admin peut ajuster avant.
-- 2. Pause : impossible de la commencer après 16:00.
-- 3. Jours fériés 2027 (fêtes religieuses : dates prévisionnelles).
-- 4. Heures sup. 2027 : majoration × 1 (2026 reste à × 1,25).
-- =====================================================================

ALTER TABLE public.demandes
    ADD COLUMN IF NOT EXISTS pause_minutes INT;
ALTER TABLE public.demandes DROP CONSTRAINT IF EXISTS demandes_pause_minutes_check;
ALTER TABLE public.demandes ADD CONSTRAINT demandes_pause_minutes_check
    CHECK (pause_minutes IS NULL OR pause_minutes BETWEEN 0 AND 240);

-- Contrôles à la création d'une demande de correction
CREATE OR REPLACE FUNCTION public.trg_demande_correction()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    p public.pointages;
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
BEGIN
    IF NEW.type::text <> 'correction_pointage' THEN
        RETURN NEW;
    END IF;
    NEW.date_fin := NEW.date_debut;
    IF NEW.heure_sortie IS NULL AND NEW.pause_minutes IS NULL THEN
        RAISE EXCEPTION 'Indiquez l''heure de sortie ou la durée de la pause';
    END IF;
    IF NEW.date_debut > v_today THEN
        RAISE EXCEPTION 'On ne peut corriger qu''un jour passé ou aujourd''hui';
    END IF;
    IF NEW.date_debut < v_today - 31 THEN
        RAISE EXCEPTION 'Correction possible sur les 31 derniers jours seulement';
    END IF;
    SELECT * INTO p FROM public.pointages WHERE user_id = NEW.user_id AND date = NEW.date_debut;
    IF p.id IS NULL OR p.heure_pointage IS NULL THEN
        RAISE EXCEPTION 'Aucune arrivée pointée ce jour-là : adressez-vous à l''administration';
    END IF;
    IF NEW.heure_sortie IS NOT NULL AND NEW.heure_sortie <= p.heure_pointage THEN
        RAISE EXCEPTION 'La sortie doit être après votre arrivée (%)', to_char(p.heure_pointage, 'HH24:MI');
    END IF;
    IF TG_OP = 'INSERT' AND EXISTS (
        SELECT 1 FROM public.demandes d
        WHERE d.user_id = NEW.user_id AND d.type::text = 'correction_pointage'
          AND d.date_debut = NEW.date_debut AND d.statut::text = 'en_attente'
    ) THEN
        RAISE EXCEPTION 'Une demande de correction est déjà en attente pour ce jour';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_demandes_correction ON public.demandes;
CREATE TRIGGER trg_demandes_correction BEFORE INSERT ON public.demandes
    FOR EACH ROW EXECUTE FUNCTION public.trg_demande_correction();

-- L'admin peut ajuster la sortie / la pause demandées avant d'approuver
CREATE OR REPLACE FUNCTION public.ajuster_correction(_demande_id UUID, _sortie TIME, _pause INT)
RETURNS SETOF public.demandes
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'Accès admin requis';
    END IF;
    UPDATE public.demandes
    SET heure_sortie = _sortie, pause_minutes = _pause, updated_at = now()
    WHERE id = _demande_id AND type::text = 'correction_pointage' AND statut::text = 'en_attente';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Demande de correction introuvable ou déjà traitée';
    END IF;
    RETURN QUERY SELECT * FROM public.demandes WHERE id = _demande_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.ajuster_correction(UUID, TIME, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ajuster_correction(UUID, TIME, INT) TO authenticated;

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
            || coalesce(to_char(p.heure_sortie, 'HH24:MI'), '—') || ' → ' || coalesce(to_char(_sortie, 'HH24:MI'), 'inchangée')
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


-- Pause : pas de début de pause après 16:00 (sauf correction par l'administration)
CREATE OR REPLACE FUNCTION public.trg_pause_avant_16h()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    IF NEW.heure_debut_pause IS NOT NULL
       AND OLD.heure_debut_pause IS NULL
       AND NEW.heure_debut_pause >= TIME '16:00'
       AND auth.uid() IS NOT NULL
       AND NOT public.is_admin(auth.uid()) THEN
        RAISE EXCEPTION 'La pause ne peut plus être commencée après 16:00 : terminez votre journée';
    END IF;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_pointages_pause_16h ON public.pointages;
CREATE TRIGGER trg_pointages_pause_16h BEFORE UPDATE OF heure_debut_pause ON public.pointages
    FOR EACH ROW EXECUTE FUNCTION public.trg_pause_avant_16h();

-- Jours fériés 2027 (fêtes religieuses prévisionnelles, à ajuster si besoin)
INSERT INTO public.jours_feries (date, libelle, recurrent) VALUES
('2027-01-01', 'Nouvel An', true),
('2027-03-09', 'Aïd el-Fitr', false),
('2027-03-10', 'Aïd el-Fitr (2e jour)', false),
('2027-03-11', 'Aïd el-Fitr (3e jour)', false),
('2027-03-20', 'Fête de l''Indépendance', true),
('2027-04-09', 'Journée des Martyrs', true),
('2027-05-01', 'Fête du Travail', true),
('2027-05-16', 'Aïd el-Idha', false),
('2027-05-17', 'Aïd el-Idha (2e jour)', false),
('2027-06-06', 'Ras el Am el Hejri', false),
('2027-07-25', 'Fête de la République', true),
('2027-08-13', 'Fête de la Femme', true),
('2027-08-14', 'Mouled', false),
('2027-10-15', 'Fête de l''Évacuation', true),
('2027-12-17', 'Fête de la Révolution et de la Jeunesse', true)
ON CONFLICT DO NOTHING;

-- Majoration des heures sup. par année
CREATE TABLE IF NOT EXISTS public.heures_sup_majorations (
    annee INT PRIMARY KEY,
    majoration NUMERIC(4,2) NOT NULL CHECK (majoration >= 1),
    motif TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.heures_sup_majorations ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.heures_sup_majorations TO authenticated;
GRANT ALL ON public.heures_sup_majorations TO service_role;
DROP POLICY IF EXISTS "hs_majorations_lecture" ON public.heures_sup_majorations;
CREATE POLICY "hs_majorations_lecture" ON public.heures_sup_majorations FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "hs_majorations_admin" ON public.heures_sup_majorations;
CREATE POLICY "hs_majorations_admin" ON public.heures_sup_majorations FOR ALL TO authenticated
    USING (public.is_admin(auth.uid())) WITH CHECK (public.is_admin(auth.uid()));
INSERT INTO public.heures_sup_majorations (annee, majoration, motif)
VALUES (2026, 1.25, 'Heures sup. 2026 : × 1,25'),
       (2027, 1.00, 'Décision de la direction : heures sup. payées × 1 à partir de 2027')
ON CONFLICT (annee) DO NOTHING;

CREATE OR REPLACE FUNCTION public._calculer_heures_sup_annuelles(_user_id UUID, _annee INT)
RETURNS JSONB
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_today DATE := (now() AT TIME ZONE 'Africa/Tunis')::date;
    p RECORD;
    v_salaire NUMERIC; v_embauche DATE; v_override NUMERIC;
    v_debut DATE; v_fin DATE;
    v_hpj NUMERIC; v_maj NUMERIC; v_coef NUMERIC; v_jref NUMERIC;
    v_taux_j NUMERIC; v_taux_h NUMERIC; v_taux_hs NUMERIC;
    v_net INT := 0; v_repos_min INT := 0; v_jours INT := 0; v_jours_repos INT := 0;
    v_supposes INT := 0; v_verif INT := 0; v_retard INT := 0;
    v_mois JSONB := '[]'::jsonb;
    v_deja NUMERIC := 0; v_anomalies INT := 0;
    v_payees NUMERIC;
    v_report INT := 0;
    v_premiere INT;
BEGIN
    SELECT * INTO p FROM public.parametres_bureau WHERE id = 1;
    SELECT salaire_base, date_embauche, taux_heure_sup INTO v_salaire, v_embauche, v_override
    FROM public.profiles WHERE id = _user_id;
    v_salaire := COALESCE(v_salaire, 0);
    v_debut := GREATEST(make_date(_annee, 1, 1), COALESCE(p.date_debut_heures_sup, DATE '2026-08-01'),
                        COALESCE(v_embauche, DATE '1900-01-01'));
    v_fin := LEAST(make_date(_annee, 12, 31), v_today);
    v_hpj := COALESCE(NULLIF(p.heures_par_jour, 0), 8);
    -- Majoration par année (table heures_sup_majorations), sinon le réglage général
    v_maj := COALESCE(
        (SELECT m.majoration FROM public.heures_sup_majorations m WHERE m.annee = _annee),
        p.majoration_heures_sup, 1.25);
    v_coef := COALESCE(p.coefficient_jour_repos, 2);
    -- Heure sup. : salaire ÷ 22 ÷ 8 × 1,25 (jours ouvrés)
    v_jref := COALESCE(NULLIF(p.jours_reference_heures_sup, 0), 22);
    -- Journée (samedi / repos travaillé, payée double) : salaire ÷ 22
    v_taux_j := ROUND(v_salaire / v_jref, 3);
    v_taux_h := ROUND(v_salaire / v_jref / v_hpj, 3);
    v_taux_hs := COALESCE(v_override, ROUND(v_salaire / v_jref / v_hpj * v_maj, 3));

    IF v_fin >= v_debut THEN
        SELECT COALESCE(jsonb_agg(jsonb_build_object(
                   'mois', m.mois, 'jours', m.jours, 'minutes_net', m.net,
                   'minutes_calcul', m.calc, 'minutes_plancher', m.plancher, 'minutes_ajout', m.ajout,
                   'heures', ROUND(m.net / 60.0, 2), 'cumul_minutes', m.cumul,
                   'cumul', ROUND(m.cumul / 60.0, 2),
                   'minutes_repos', m.repos_min, 'jours_repos', m.jours_repos,
                   'jours_a_verifier', m.verif, 'retard_minutes', m.retard,
                   'sorties_supposees', m.supposes) ORDER BY m.mois), '[]'::jsonb),
               COALESCE(SUM(m.net), 0), COALESCE(SUM(m.repos_min), 0), COALESCE(SUM(m.jours), 0),
               COALESCE(SUM(m.jours_repos), 0), COALESCE(SUM(m.supposes), 0), COALESCE(SUM(m.verif), 0),
               COALESCE(SUM(m.retard), 0)
        INTO v_mois, v_net, v_repos_min, v_jours, v_jours_repos, v_supposes, v_verif, v_retard
        FROM (
            SELECT x.*,
                   pl.minutes_min AS plancher,
                   COALESCE(pl.ajout_minutes, 0) AS ajout,
                   (CASE WHEN pl.minutes_min IS NULL THEN x.calc ELSE GREATEST(x.calc, pl.minutes_min) END
                    + COALESCE(pl.ajout_minutes, 0)) AS net,
                   SUM(CASE WHEN pl.minutes_min IS NULL THEN x.calc ELSE GREATEST(x.calc, pl.minutes_min) END
                       + COALESCE(pl.ajout_minutes, 0)) OVER (ORDER BY x.mois)::int AS cumul
            FROM (
                SELECT mo.mois,
                       COUNT(d.jour) FILTER (WHERE NOT d.jour_repos AND NOT d.a_verifier)::int AS jours,
                       COALESCE(SUM(d.bilan_minutes), 0)::int AS calc,
                       COALESCE(SUM(d.minutes_repos), 0)::int AS repos_min,
                       COUNT(d.jour) FILTER (WHERE d.jour_repos AND d.minutes_repos IS NOT NULL)::int AS jours_repos,
                       COUNT(d.jour) FILTER (WHERE d.a_verifier)::int AS verif,
                       COALESCE(SUM(d.retard_minutes), 0)::int AS retard,
                       COUNT(d.jour) FILTER (WHERE d.sortie_supposee)::int AS supposes
                FROM generate_series(date_trunc('month', v_debut), date_trunc('month', v_fin), interval '1 month') mo(mois)
                LEFT JOIN public._heures_sup_detail(_user_id, v_debut, v_fin) d
                       ON date_trunc('month', d.jour) = mo.mois
                GROUP BY mo.mois
            ) x
            LEFT JOIN public.heures_sup_planchers pl
                   ON pl.user_id = _user_id AND pl.mois = x.mois::date
        ) m;

        SELECT COALESCE(SUM((l->>'montant')::numeric), 0) INTO v_deja
        FROM public.fiches_paie f, jsonb_array_elements(f.details) l
        WHERE f.user_id = _user_id AND f.statut = 'validee'
          AND f.mois BETWEEN date_trunc('month', v_debut)::date AND v_fin
          AND (lower(l->>'label') LIKE '%heure%sup%' OR lower(l->>'label') LIKE '%repos travaill%');

        SELECT COUNT(*) INTO v_anomalies
        FROM public._verifier_pointages(v_debut, v_fin, _user_id) a
        WHERE a.gravite IN ('erreur', 'avertissement');
    END IF;

    -- Solde négatif de l'année précédente : reporté
    v_premiere := EXTRACT(YEAR FROM COALESCE(p.date_debut_heures_sup, DATE '2026-08-01'))::int;
    IF _annee > v_premiere THEN
        v_report := LEAST(0, (public._calculer_heures_sup_annuelles(_user_id, _annee - 1) ->> 'minutes_total')::int);
    END IF;
    v_payees := GREATEST(v_net + v_report, 0) / 60.0;
    RETURN jsonb_build_object(
        'user_id', _user_id, 'annee', _annee,
        'periode_debut', v_debut, 'periode_fin', v_fin,
        'salaire_base', v_salaire, 'taux_journalier', v_taux_j, 'taux_horaire', v_taux_h,
        'taux_heure_sup', v_taux_hs, 'taux_personnalise', v_override IS NOT NULL,
        'majoration', v_maj, 'coefficient_repos', v_coef,
        'jours_comptes', v_jours, 'jours_sortie_supposee', v_supposes,
        'jours_a_verifier', v_verif, 'retard_minutes', v_retard,
        'minutes_net', v_net,
        'report_minutes', v_report,
        'minutes_total', v_net + v_report,
        'heures', ROUND((v_net + v_report) / 60.0, 2),
        'heures_payees', ROUND(v_payees, 2),
        'montant_heures_sup', ROUND(v_payees * v_taux_hs, 3),
        'jours_repos_travailles', v_jours_repos,
        'minutes_repos', v_repos_min,
        'heures_repos', ROUND(v_repos_min / 60.0, 2),
        'montant_repos', ROUND(v_jours_repos * v_taux_j * v_coef, 3),
        'montant_calcule', ROUND(v_payees * v_taux_hs + v_jours_repos * v_taux_j * v_coef, 3),
        'montant_deja_paye_fiches', ROUND(v_deja, 3),
        'nb_anomalies', v_anomalies,
        'par_mois', v_mois
    );
END;
$$;
REVOKE EXECUTE ON FUNCTION public._calculer_heures_sup_annuelles(UUID, INT) FROM PUBLIC, anon, authenticated;


