-- =====================================================================
-- 1. Taux de l'heure sup. : salaire ÷ 22 ÷ 8 × 1,25 (et non plus ÷ 30).
--    Les samedis / repos travaillés restent : 2 × salaire ÷ 30.
-- 2. Ajout manuel par mois (minutes ajoutées au solde du mois), en plus
--    du minimum garanti.
-- =====================================================================

ALTER TABLE public.parametres_bureau
    ADD COLUMN IF NOT EXISTS jours_reference_heures_sup INT NOT NULL DEFAULT 22;

ALTER TABLE public.heures_sup_planchers
    ALTER COLUMN minutes_min DROP NOT NULL,
    ADD COLUMN IF NOT EXISTS ajout_minutes INT NOT NULL DEFAULT 0;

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
    v_maj := COALESCE(p.majoration_heures_sup, 1.25);
    v_coef := COALESCE(p.coefficient_jour_repos, 2);
    v_taux_j := ROUND(v_salaire / 30, 3);
    -- Heure sup. : salaire ÷ 22 ÷ 8 × 1,25 (jours ouvrés)
    v_jref := COALESCE(NULLIF(p.jours_reference_heures_sup, 0), 22);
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

-- Bilans 2026 (brouillons) recalculés avec le nouveau taux
SELECT COUNT(*) FROM public._generer_bilans_heures_sup_annee(2026, NULL);
